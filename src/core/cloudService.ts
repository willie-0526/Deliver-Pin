/**
 * Cloud Firestore operations for authentication memberships, business onboarding,
 * invitations, team management, rider availability, and atomic delivery dispatch.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions, handleFirestoreError, isOfflineOrNetworkError, OperationType } from './firebase';
import {
  DEFAULT_STAFF_PERMISSIONS,
  normalizeStaffPermissions,
  OWNER_PERMISSIONS,
  RIDER_PERMISSIONS,
  type Business,
  type BusinessInvitation,
  type BusinessMembership,
  type BusinessProfile,
  type Delivery,
  type DeliveryAssignmentHistory,
  type DeliveryCollectionOutcome,
  type DeliveryCollectionRecord,
  type DeliveryDispatch,
  type DeliveryOutcome,
  type DispatchAuditEvent,
  type ExternalDeliveryOffer,
  type ExternalRiderProfile,
  type InventoryMovement,
  type InvitationAuditEvent,
  type InvitationPreview,
  type OperationalNotification,
  type Order,
  type Product,
  type RiderAvailability,
  type RiderAvailabilityState,
  type Sale,
  type StaffPermissions,
  type UserProfile,
} from './types';
import {
  buildConvertedSaleFromOrder,
  deliveryCollectionToPaymentRecord,
  fulfilOrderBeforeSaleConversion,
  getDeterministicConversionMovementId,
  getDeterministicSaleIdForOrder,
  isSuccessfulDeliveryHandover,
  mergeDeliveryStateForReconciliation,
  mergePaymentRecordsIdempotent,
} from './orderConversion';
import {
  assertValidDeliveryTransition,
  buildAcceptedExternalDestination,
  buildExternalDeliveryOffer,
  DELIVERY_STATUS_LABELS,
  evaluateExternalDispatchGate,
  getRevokedAssigneeOnReassign,
} from './deliveryWorkflow';
import {
  buildUnrecoverableOrderErrorMessage,
  validateOrderMatchesDelivery,
} from './orderRecovery';
import {
  formatInviteRoleLabel,
  generateInviteCodePair,
  generateInviteTokenPair,
  hashInviteCode,
  hashInviteToken,
  isValidInviteTokenFormat,
  maskEmail,
} from './invitations';
import { clampString, generateId, LIMITS } from './validation';
import { normalizeKenyaE164 } from './phone';

/**
 * Recursively strips `undefined` properties from plain objects and arrays before
 * sending payloads to Firestore (`setDoc`, `updateDoc`, `WriteBatch.set/update`,
 * `Transaction.set/update`), while preserving `null`, primitives, `Date`, and
 * Firestore `FieldValue` sentinel instances (such as `serverTimestamp()`).
 */
export function sanitizeFirestoreData<T>(raw: T): T {
  if (raw === null || raw === undefined || typeof raw !== 'object') {
    return raw;
  }
  if (Array.isArray(raw)) {
    return raw
      .filter((item) => item !== undefined)
      .map((item) => sanitizeFirestoreData(item)) as unknown as T;
  }
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) {
    return raw;
  }
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value !== undefined) {
      clean[key] = sanitizeFirestoreData(value);
    }
  }
  return clean as T;
}

export async function upsertUserProfile(user: {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}): Promise<UserProfile> {
  const path = `users/${user.uid}`;
  const now = Date.now();
  const profile: UserProfile = {
    uid: user.uid,
    email: clampString(user.email, LIMITS.EMAIL_MAX).toLowerCase(),
    displayName: clampString(user.displayName || user.email || 'DeliverPin User', LIMITS.NAME_MAX),
    photoURL: user.photoURL || undefined,
    createdAt: now,
    updatedAt: now,
  };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return profile;
  }
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const existing = snap.data() as UserProfile;
      const updated = {
        ...existing,
        email: profile.email,
        displayName: profile.displayName,
        photoURL: profile.photoURL || existing.photoURL || null,
        updatedAt: now,
      };
      await updateDoc(ref, {
        email: updated.email,
        displayName: updated.displayName,
        photoURL: updated.photoURL,
        updatedAt: now,
        serverUpdatedAt: serverTimestamp(),
      });
      return { ...updated, photoURL: updated.photoURL || undefined };
    } else {
      await setDoc(ref, {
        uid: profile.uid,
        email: profile.email,
        displayName: profile.displayName,
        photoURL: profile.photoURL || null,
        createdAt: now,
        updatedAt: now,
        serverUpdatedAt: serverTimestamp(),
      });
      return profile;
    }
  } catch (error) {
    if (isOfflineOrNetworkError(error)) {
      console.warn('User profile update deferred while offline:', path);
      return profile;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
    return profile;
  }
}

export async function fetchUserMemberships(uid: string): Promise<BusinessMembership[]> {
  const path = 'memberships';
  try {
    const q = query(collection(db, path), where('uid', '==', uid), limit(25));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const raw = d.data() as BusinessMembership;
      return {
        ...raw,
        permissions: normalizeStaffPermissions(raw.permissions, raw.role),
      };
    });
  } catch (error) {
    if (isOfflineOrNetworkError(error)) {
      console.warn('Membership verification deferred while offline.');
      throw new Error('unavailable: Unable to reach DeliverPin cloud while offline.');
    }
    handleFirestoreError(error, OperationType.LIST, path, false);
    return [];
  }
}

export async function fetchPendingInvitationsForEmail(email: string): Promise<BusinessInvitation[]> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return [];
  const path = 'invitations';
  try {
    const q = query(
      collection(db, path),
      where('inviteeEmail', '==', normalized),
      where('status', '==', 'pending'),
      limit(20)
    );
    const snap = await getDocs(q);
    const now = Date.now();
    return snap.docs
      .map((d) => d.data() as BusinessInvitation)
      .filter((inv) => inv.expiresAt > now);
  } catch (error) {
    if (isOfflineOrNetworkError(error)) {
      console.warn('Invitation check deferred while offline.');
      return [];
    }
    handleFirestoreError(error, OperationType.LIST, path, false);
    return [];
  }
}

export async function fetchBusiness(businessId: string): Promise<Business | null> {
  const path = `businesses/${businessId}`;
  try {
    const snap = await getDoc(doc(db, 'businesses', businessId));
    return snap.exists() ? (snap.data() as Business) : null;
  } catch (error) {
    if (isOfflineOrNetworkError(error)) {
      console.warn('Business metadata fetch deferred while offline:', path);
      return null;
    }
    handleFirestoreError(error, OperationType.GET, path, false);
    return null;
  }
}

export async function createBusinessWithOwner(input: {
  ownerUid: string;
  ownerEmail: string;
  ownerName: string;
  name: string;
  category: string;
  phone: string;
  email: string;
  country: string;
  county: string;
  town: string;
  neighbourhood: string;
  physicalAddress: string;
  description?: string;
}): Promise<{ business: Business; membership: BusinessMembership; profile: BusinessProfile }> {
  const businessId = generateId('biz');
  const membershipId = `${businessId}_${input.ownerUid}`;
  const now = Date.now();

  const business: Business = {
    id: businessId,
    name: clampString(input.name, LIMITS.NAME_MAX),
    category: clampString(input.category || 'General Retail', LIMITS.NAME_MAX),
    ownerUid: input.ownerUid,
    currency: 'KES',
    country: clampString(input.country || 'Kenya', LIMITS.NAME_MAX),
    county: clampString(input.county, LIMITS.NAME_MAX),
    town: clampString(input.town, LIMITS.NAME_MAX),
    neighbourhood: clampString(input.neighbourhood, LIMITS.NAME_MAX),
    physicalAddress: clampString(input.physicalAddress, LIMITS.ADDRESS_MAX),
    description: clampString(input.description, LIMITS.DESCRIPTION_MAX),
    dispatchExpirySeconds: LIMITS.DISPATCH_EXPIRY_DEFAULT,
    createdAt: now,
    updatedAt: now,
  };

  const membership: BusinessMembership = {
    id: membershipId,
    businessId,
    businessName: business.name,
    uid: input.ownerUid,
    email: input.ownerEmail.toLowerCase(),
    displayName: input.ownerName,
    phone: clampString(input.phone, LIMITS.PHONE_MAX),
    role: 'owner',
    status: 'active',
    permissions: { ...OWNER_PERMISSIONS },
    onboardingCompleted: true,
    joinedAt: now,
    updatedAt: now,
  };

  const profile: BusinessProfile = {
    businessId,
    businessName: business.name,
    description: business.description || '',
    tagline: '',
    mission: '',
    vision: '',
    motto: '',
    primaryPhone: clampString(input.phone, LIMITS.PHONE_MAX),
    alternativePhone: '',
    whatsapp: clampString(input.phone, LIMITS.PHONE_MAX),
    email: clampString(input.email || input.ownerEmail, LIMITS.EMAIL_MAX),
    website: '',
    country: business.country,
    county: business.county,
    town: business.town,
    neighbourhood: business.neighbourhood,
    physicalAddress: business.physicalAddress,
    landmark: '',
    latitude: null,
    longitude: null,
    socialLinks: {},
    updatedAt: now,
    updatedBy: input.ownerUid,
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'businesses', businessId), { ...business, serverCreatedAt: serverTimestamp() });
    batch.set(doc(db, 'memberships', membershipId), { ...membership, serverUpdatedAt: serverTimestamp() });
    batch.set(doc(db, `businesses/${businessId}/members`, input.ownerUid), {
      ...membership,
      serverUpdatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `businesses/${businessId}/settings`, 'profile'), {
      ...profile,
      serverUpdatedAt: serverTimestamp(),
    });
    await batch.commit();
    return { business, membership, profile };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${businessId}`);
    throw error;
  }
}

export async function createTeamInvitation(input: {
  businessId: string;
  businessName: string;
  businessLogoUrl?: string | null;
  invitedByUid: string;
  invitedByName: string;
  inviteeName?: string;
  inviteeEmail: string;
  inviteePhone?: string;
  message?: string;
  role: 'staff' | 'rider';
  hasRiderAccess?: boolean;
  permissions?: StaffPermissions;
  operationalArea?: string;
  expiryDays?: number;
  existingInvitations?: BusinessInvitation[];
  existingMembers?: BusinessMembership[];
}): Promise<{ invitation: BusinessInvitation; rawToken: string; rawCode: string }> {
  const normalizedEmail = clampString(input.inviteeEmail, LIMITS.EMAIL_MAX).toLowerCase();
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error('Please enter a valid email address.');
  }

  let normalizedPhone = '';
  if (input.inviteePhone?.trim()) {
    const e164 = normalizeKenyaE164(input.inviteePhone);
    if (!e164) {
      throw new Error('Enter a valid Kenyan mobile number (e.g. 0712 345 678 or +254712345678).');
    }
    normalizedPhone = e164;
  }

  // Prevent duplicate active membership or duplicate unexpired pending invitation
  const alreadyMember = (input.existingMembers || []).find(
    (m) => m.email.toLowerCase() === normalizedEmail && !m.removedAt && m.status === 'active'
  );
  if (alreadyMember) {
    throw new Error(`${maskEmail(normalizedEmail)} is already an active member of this business.`);
  }
  const now = Date.now();
  const duplicatePending = (input.existingInvitations || []).find(
    (i) =>
      i.inviteeEmail.toLowerCase() === normalizedEmail &&
      i.status === 'pending' &&
      i.expiresAt > now
  );
  if (duplicatePending) {
    throw new Error(
      `A pending invitation already exists for ${maskEmail(normalizedEmail)}. Use Renew or Revoke instead.`
    );
  }

  const id = generateId('inv');
  const expiresAt = now + (input.expiryDays || 7) * 24 * 60 * 60 * 1000;
  const [{ rawToken, tokenHash }, { rawCode, codeHash }] = await Promise.all([
    generateInviteTokenPair(),
    generateInviteCodePair(),
  ]);
  const hasRiderAccess = input.role === 'staff' ? Boolean(input.hasRiderAccess) : true;
  const roleLabel = formatInviteRoleLabel(input.role, hasRiderAccess);
  const masked = maskEmail(normalizedEmail);
  const effectivePermissions: StaffPermissions =
    input.role === 'rider'
      ? { ...RIDER_PERMISSIONS }
      : {
          ...(input.permissions || DEFAULT_STAFF_PERMISSIONS),
          ...(hasRiderAccess ? { canManageDeliveries: true } : {}),
        };

  const invitation: BusinessInvitation = {
    id,
    businessId: input.businessId,
    businessName: input.businessName,
    invitedByUid: input.invitedByUid,
    invitedByName: input.invitedByName,
    inviteeName: clampString(input.inviteeName, LIMITS.NAME_MAX),
    inviteeEmail: normalizedEmail,
    inviteePhone: normalizedPhone,
    message: clampString(input.message, 400),
    role: input.role,
    hasRiderAccess,
    permissions: effectivePermissions,
    operationalArea: clampString(input.operationalArea, LIMITS.NAME_MAX),
    tokenHash,
    codeHash,
    deliveryMethod: 'invite_code',
    maskedEmail: masked,
    lastSentAt: now,
    sendCount: 1,
    status: 'pending',
    createdAt: now,
    expiresAt,
  };

  // Minimal non-PII previews keyed strictly by SHA-256 hash (no raw token/code, email, or phone!)
  const basePreview = {
    invitationId: id,
    businessId: input.businessId,
    businessName: clampString(input.businessName, LIMITS.NAME_MAX),
    businessLogoUrl:
      input.businessLogoUrl && input.businessLogoUrl.length <= 60000
        ? input.businessLogoUrl
        : null,
    invitedByName: clampString(input.invitedByName, LIMITS.NAME_MAX),
    roleLabel,
    maskedEmail: masked,
    status: 'pending' as const,
    createdAt: now,
    expiresAt,
    updatedAt: now,
  };
  const tokenPreview: InvitationPreview = { ...basePreview, tokenHash, entryType: 'token' };
  const codePreview: InvitationPreview = { ...basePreview, tokenHash: codeHash, entryType: 'code' };

  const audit: InvitationAuditEvent = {
    id: generateId('iaud'),
    businessId: input.businessId,
    invitationId: id,
    action: 'created',
    actorUid: input.invitedByUid,
    actorName: clampString(input.invitedByName, LIMITS.NAME_MAX),
    roleLabel,
    detail: `Invitation created for ${masked} as ${roleLabel}.`,
    timestamp: now,
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'invitations', id), { ...invitation, serverUpdatedAt: serverTimestamp() });
    batch.set(doc(db, `businesses/${input.businessId}/invitations`, id), {
      ...invitation,
      serverUpdatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'invitationPreviews', tokenHash), tokenPreview);
    batch.set(doc(db, 'invitationPreviews', codeHash), codePreview);
    batch.set(doc(db, `businesses/${input.businessId}/invitationAuditLogs`, audit.id), audit);
    await batch.commit();
    return { invitation, rawToken, rawCode };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `invitations/${id}`);
    throw error;
  }
}

export async function renewTeamInvitation(
  businessId: string,
  invitation: BusinessInvitation,
  actor: { uid: string; name: string },
  businessLogoUrl?: string | null,
  expiryDays = 7
): Promise<{ invitation: BusinessInvitation; rawToken: string; rawCode: string }> {
  const now = Date.now();
  const expiresAt = now + expiryDays * 24 * 60 * 60 * 1000;
  const [{ rawToken, tokenHash }, { rawCode, codeHash }] = await Promise.all([
    generateInviteTokenPair(),
    generateInviteCodePair(),
  ]);
  const nextSendCount = (invitation.sendCount || 1) + 1;
  const roleLabel = formatInviteRoleLabel(invitation.role, invitation.hasRiderAccess);
  const masked = invitation.maskedEmail || maskEmail(invitation.inviteeEmail);

  const patch = {
    tokenHash,
    codeHash,
    deliveryMethod: 'invite_code' as const,
    maskedEmail: masked,
    status: 'pending' as const,
    expiresAt,
    lastSentAt: now,
    sendCount: nextSendCount,
  };

  const basePreview = {
    invitationId: invitation.id,
    businessId,
    businessName: clampString(invitation.businessName, LIMITS.NAME_MAX),
    businessLogoUrl: businessLogoUrl && businessLogoUrl.length <= 60000 ? businessLogoUrl : null,
    invitedByName: clampString(actor.name || invitation.invitedByName, LIMITS.NAME_MAX),
    roleLabel,
    maskedEmail: masked,
    status: 'pending' as const,
    createdAt: invitation.createdAt,
    expiresAt,
    updatedAt: now,
  };
  const newTokenPreview: InvitationPreview = { ...basePreview, tokenHash, entryType: 'token' };
  const newCodePreview: InvitationPreview = { ...basePreview, tokenHash: codeHash, entryType: 'code' };

  const audit: InvitationAuditEvent = {
    id: generateId('iaud'),
    businessId,
    invitationId: invitation.id,
    action: 'renewed',
    actorUid: actor.uid,
    actorName: clampString(actor.name, LIMITS.NAME_MAX),
    roleLabel,
    detail: `Invitation renewed for ${masked}; previous code and link invalidated.`,
    timestamp: now,
  };

  try {
    const updatedInvitation = await runTransaction(db, async (tx) => {
      const invRef = doc(db, 'invitations', invitation.id);
      const bizInvRef = doc(db, `businesses/${businessId}/invitations`, invitation.id);
      const [invSnap, bizInvSnap] = await Promise.all([tx.get(invRef), tx.get(bizInvRef)]);
      if (!invSnap.exists()) {
        throw new Error('Invitation no longer exists.');
      }
      const invData = invSnap.data() as BusinessInvitation;
      if (invData.businessId !== businessId) {
        throw new Error('This invitation does not belong to the active business.');
      }

      const isHexHash = (h: unknown): h is string =>
        typeof h === 'string' && /^[a-f0-9]{64}$/.test(h);

      const oldHashes = new Set<string>();
      for (const h of [invData.tokenHash, invitation.tokenHash, invData.codeHash, invitation.codeHash]) {
        if (isHexHash(h) && h !== tokenHash && h !== codeHash) {
          oldHashes.add(h);
        }
      }
      const oldPreviewRefs = Array.from(oldHashes).map((h) => doc(db, 'invitationPreviews', h));
      const oldPreviewSnaps = await Promise.all(oldPreviewRefs.map((ref) => tx.get(ref)));

      // Invalidate previous token/code previews ONLY if they already exist for this business
      // (calling set(..., { merge: true }) on a missing preview triggers allow create and fails!)
      for (let i = 0; i < oldPreviewRefs.length; i++) {
        const prevSnap = oldPreviewSnaps[i];
        if (prevSnap.exists() && prevSnap.data()?.businessId === businessId) {
          tx.update(oldPreviewRefs[i], { status: 'revoked', updatedAt: now });
        }
      }

      tx.update(invRef, patch);
      if (bizInvSnap.exists()) {
        tx.update(bizInvRef, patch);
      } else {
        tx.set(bizInvRef, { ...invData, ...patch, serverUpdatedAt: serverTimestamp() });
      }
      tx.set(doc(db, 'invitationPreviews', tokenHash), newTokenPreview);
      tx.set(doc(db, 'invitationPreviews', codeHash), newCodePreview);
      tx.set(doc(db, `businesses/${businessId}/invitationAuditLogs`, audit.id), audit);
      return { ...invData, ...patch };
    });
    return { invitation: updatedInvitation, rawToken, rawCode };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `invitations/${invitation.id}`);
    throw error;
  }
}

export async function revokeTeamInvitation(
  businessId: string,
  invitation: Pick<BusinessInvitation, 'id' | 'tokenHash' | 'codeHash' | 'inviteeEmail' | 'maskedEmail' | 'role' | 'hasRiderAccess'>,
  actor?: { uid: string; name: string }
): Promise<void> {
  const now = Date.now();
  const patch = { status: 'revoked' as const, respondedAt: now };
  const masked = invitation.maskedEmail || maskEmail(invitation.inviteeEmail);
  const roleLabel = formatInviteRoleLabel(invitation.role, invitation.hasRiderAccess);
  try {
    await runTransaction(db, async (tx) => {
      const invRef = doc(db, 'invitations', invitation.id);
      const bizInvRef = doc(db, `businesses/${businessId}/invitations`, invitation.id);
      const [invSnap, bizInvSnap] = await Promise.all([tx.get(invRef), tx.get(bizInvRef)]);
      if (!invSnap.exists()) {
        throw new Error('Invitation no longer exists.');
      }
      const invData = invSnap.data() as BusinessInvitation;
      if (invData.businessId !== businessId) {
        throw new Error('This invitation does not belong to the active business.');
      }

      const isHexHash = (h: unknown): h is string =>
        typeof h === 'string' && /^[a-f0-9]{64}$/.test(h);

      const hashes = new Set<string>();
      for (const h of [invData.tokenHash, invitation.tokenHash, invData.codeHash, invitation.codeHash]) {
        if (isHexHash(h)) hashes.add(h);
      }
      const previewRefs = Array.from(hashes).map((h) => doc(db, 'invitationPreviews', h));
      const previewSnaps = await Promise.all(previewRefs.map((ref) => tx.get(ref)));

      tx.update(invRef, patch);
      if (bizInvSnap.exists()) {
        tx.update(bizInvRef, patch);
      }
      for (let i = 0; i < previewRefs.length; i++) {
        const snap = previewSnaps[i];
        if (snap.exists() && snap.data()?.businessId === businessId) {
          tx.update(previewRefs[i], { status: 'revoked', updatedAt: now });
        }
      }
      if (actor) {
        const audit: InvitationAuditEvent = {
          id: generateId('iaud'),
          businessId,
          invitationId: invitation.id,
          action: 'revoked',
          actorUid: actor.uid,
          actorName: clampString(actor.name, LIMITS.NAME_MAX),
          roleLabel,
          detail: `Invitation revoked for ${masked}.`,
          timestamp: now,
        };
        tx.set(doc(db, `businesses/${businessId}/invitationAuditLogs`, audit.id), audit);
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `invitations/${invitation.id}`);
    throw error;
  }
}

/**
 * Fetches the minimal non-PII invitation preview using ONLY the SHA-256 hash of the raw token.
 */
export async function fetchInvitationPreviewByToken(
  rawToken: string
): Promise<InvitationPreview | null> {
  if (!isValidInviteTokenFormat(rawToken)) return null;
  const tokenHash = await hashInviteToken(rawToken);
  try {
    const snap = await getDoc(doc(db, 'invitationPreviews', tokenHash));
    if (!snap.exists()) return null;
    return snap.data() as InvitationPreview;
  } catch {
    return null;
  }
}

/**
 * Fetches the full invitation document for an authenticated user whose email matches.
 * Firestore rules reject access with permission-denied if the signed-in email does not match.
 */
export async function fetchInvitationForAuthenticatedUser(
  invitationId: string
): Promise<{ invitation: BusinessInvitation | null; mismatch: boolean; error?: string }> {
  try {
    const snap = await getDoc(doc(db, 'invitations', invitationId));
    if (!snap.exists()) {
      return { invitation: null, mismatch: false, error: 'Invitation no longer exists.' };
    }
    return { invitation: snap.data() as BusinessInvitation, mismatch: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
      return {
        invitation: null,
        mismatch: true,
        error: 'The currently signed-in account does not match the email address this invitation was issued for.',
      };
    }
    return { invitation: null, mismatch: false, error: msg || 'Unable to verify invitation.' };
  }
}

export async function acceptInvitationAtomic(
  invitationId: string,
  user: { uid: string; email: string; displayName: string; phone?: string },
  options?: { rawToken?: string; rawCode?: string }
): Promise<BusinessMembership> {
  const invRef = doc(db, 'invitations', invitationId);
  const suppliedTokenHash = options?.rawToken
    ? await hashInviteToken(options.rawToken)
    : null;
  const suppliedCodeHash = options?.rawCode
    ? await hashInviteCode(options.rawCode)
    : null;

  try {
    return await runTransaction(db, async (tx) => {
      const invSnap = await tx.get(invRef);
      if (!invSnap.exists()) {
        throw new Error('Invitation no longer exists.');
      }
      const inv = invSnap.data() as BusinessInvitation;

      // Verify supplied token or code hash matches current active invitation (blocks renewed/old links & codes!)
      if (suppliedTokenHash && inv.tokenHash && suppliedTokenHash !== inv.tokenHash) {
        throw new Error('This invitation link has been replaced or is no longer valid. Ask the business owner for the latest link.');
      }
      if (suppliedCodeHash && (!inv.codeHash || suppliedCodeHash !== inv.codeHash)) {
        throw new Error('This invitation code has been replaced or is no longer valid. Ask the business owner for the latest code.');
      }
      if (inv.status !== 'pending') {
        throw new Error(`This invitation is already ${inv.status}.`);
      }

      const isHexHash = (h: unknown): h is string =>
        typeof h === 'string' && /^[a-f0-9]{64}$/.test(h);

      const bizInvRef = doc(db, `businesses/${inv.businessId}/invitations`, invitationId);
      const previewHashes = Array.from(
        new Set([inv.tokenHash, inv.codeHash].filter(isHexHash))
      );
      const previewRefs = previewHashes.map((h) => doc(db, 'invitationPreviews', h));

      // Perform ALL reads before any writes (Firestore transaction requirement)
      const [bizInvSnap, existingMemberSnap, ...previewSnaps] = await Promise.all([
        tx.get(bizInvRef),
        tx.get(doc(db, `businesses/${inv.businessId}/members`, user.uid)),
        ...previewRefs.map((ref) => tx.get(ref)),
      ]);

      if (inv.expiresAt < Date.now()) {
        const expNow = Date.now();
        tx.update(invRef, { status: 'expired', respondedAt: expNow });
        if (bizInvSnap.exists()) {
          tx.update(bizInvRef, { status: 'expired', respondedAt: expNow });
        }
        for (let i = 0; i < previewRefs.length; i++) {
          const snap = previewSnaps[i];
          if (
            snap.exists() &&
            snap.data()?.status === 'pending' &&
            snap.data()?.invitationId === invitationId
          ) {
            tx.update(previewRefs[i], { status: 'expired', updatedAt: expNow });
          }
        }
        throw new Error('This invitation has expired.');
      }
      if (inv.inviteeEmail.toLowerCase() !== user.email.toLowerCase()) {
        throw new Error('This invitation was issued for a different email address. Switch accounts to accept.');
      }

      const membershipId = `${inv.businessId}_${user.uid}`;
      if (existingMemberSnap.exists()) {
        const existingMember = existingMemberSnap.data() as BusinessMembership;
        if (existingMember.status === 'active' && !existingMember.removedAt) {
          throw new Error('You are already an active member of this business.');
        }
      }

      const now = Date.now();
      const roleLabel = formatInviteRoleLabel(inv.role, inv.hasRiderAccess);
      const membership: BusinessMembership = {
        id: membershipId,
        businessId: inv.businessId,
        businessName: inv.businessName,
        uid: user.uid,
        email: user.email.toLowerCase(),
        displayName: user.displayName || inv.inviteeName || user.email,
        phone: user.phone || inv.inviteePhone || '',
        role: inv.role,
        hasRiderAccess: inv.role === 'rider' ? true : Boolean(inv.hasRiderAccess),
        status: 'active',
        permissions: normalizeStaffPermissions(inv.permissions, inv.role),
        operationalArea: inv.operationalArea || '',
        invitationId,
        onboardingCompleted: inv.role === 'staff',
        joinedAt: now,
        updatedAt: now,
      };

      tx.update(invRef, {
        status: 'accepted',
        respondedAt: now,
        acceptedByUid: user.uid,
      });
      if (bizInvSnap.exists()) {
        tx.update(bizInvRef, {
          status: 'accepted',
          respondedAt: now,
          acceptedByUid: user.uid,
        });
      }
      for (let i = 0; i < previewRefs.length; i++) {
        const snap = previewSnaps[i];
        if (
          snap.exists() &&
          snap.data()?.status === 'pending' &&
          snap.data()?.invitationId === invitationId
        ) {
          tx.update(previewRefs[i], { status: 'accepted', updatedAt: now });
        }
      }
      tx.set(doc(db, 'memberships', membershipId), {
        ...membership,
        serverUpdatedAt: serverTimestamp(),
      });
      tx.set(doc(db, `businesses/${inv.businessId}/members`, user.uid), {
        ...membership,
        serverUpdatedAt: serverTimestamp(),
      });

      const audit: InvitationAuditEvent = {
        id: generateId('iaud'),
        businessId: inv.businessId,
        invitationId,
        action: 'accepted',
        actorUid: user.uid,
        actorName: clampString(membership.displayName, LIMITS.NAME_MAX),
        roleLabel,
        detail: `${maskEmail(user.email)} accepted invitation as ${roleLabel}.`,
        timestamp: now,
      };
      tx.set(doc(db, `businesses/${inv.businessId}/invitationAuditLogs`, audit.id), audit);

      if (inv.role === 'rider' || inv.hasRiderAccess) {
        const avail: RiderAvailability = {
          uid: user.uid,
          businessId: inv.businessId,
          displayName: membership.displayName,
          email: user.email.toLowerCase(),
          phone: membership.phone || '',
          state: inv.role === 'rider' ? 'unavailable' : 'available',
          activeDeliveryId: null,
          lastHeartbeatAt: now,
          updatedAt: now,
        };
        tx.set(doc(db, `businesses/${inv.businessId}/riderAvailability`, user.uid), avail);
      }

      return membership;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `invitations/${invitationId}`);
    throw error;
  }
}

export async function rejectInvitation(
  invitationId: string,
  businessId: string,
  options?: { tokenHash?: string; codeHash?: string; actorUid?: string; actorName?: string; roleLabel?: string }
): Promise<void> {
  try {
    const now = Date.now();
    await runTransaction(db, async (tx) => {
      const invRef = doc(db, 'invitations', invitationId);
      const bizInvRef = doc(db, `businesses/${businessId}/invitations`, invitationId);
      const [invSnap, bizInvSnap] = await Promise.all([tx.get(invRef), tx.get(bizInvRef)]);
      if (!invSnap.exists()) {
        throw new Error('Invitation no longer exists.');
      }
      const invData = invSnap.data() as BusinessInvitation;
      if (invData.businessId !== businessId) {
        throw new Error('This invitation does not belong to the specified business.');
      }
      if (invData.status === 'rejected') {
        return; // Idempotent retry
      }
      if (invData.status !== 'pending') {
        throw new Error(`This invitation is already ${invData.status}.`);
      }

      const isHexHash = (h: unknown): h is string =>
        typeof h === 'string' && /^[a-f0-9]{64}$/.test(h);

      const hashes = new Set<string>();
      for (const h of [invData.tokenHash, options?.tokenHash, invData.codeHash, options?.codeHash]) {
        if (isHexHash(h)) hashes.add(h);
      }
      const previewRefs = Array.from(hashes).map((h) => doc(db, 'invitationPreviews', h));
      const previewSnaps = await Promise.all(previewRefs.map((ref) => tx.get(ref)));

      tx.update(invRef, { status: 'rejected', respondedAt: now });
      if (bizInvSnap.exists()) {
        tx.update(bizInvRef, { status: 'rejected', respondedAt: now });
      }
      for (let i = 0; i < previewRefs.length; i++) {
        const snap = previewSnaps[i];
        if (
          snap.exists() &&
          snap.data()?.status === 'pending' &&
          snap.data()?.invitationId === invitationId
        ) {
          tx.update(previewRefs[i], { status: 'rejected', updatedAt: now });
        }
      }
      if (options?.actorUid) {
        const audit: InvitationAuditEvent = {
          id: generateId('iaud'),
          businessId,
          invitationId,
          action: 'declined',
          actorUid: options.actorUid,
          actorName: clampString(options.actorName || 'Invitee', LIMITS.NAME_MAX),
          roleLabel: options.roleLabel,
          detail: 'Invitation declined by recipient.',
          timestamp: now,
        };
        tx.set(doc(db, `businesses/${businessId}/invitationAuditLogs`, audit.id), audit);
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `invitations/${invitationId}`);
    throw error;
  }
}

export async function completeRiderOnboarding(
  businessId: string,
  uid: string,
  displayName: string,
  email: string,
  phone: string,
  initialState: RiderAvailabilityState
): Promise<void> {
  const now = Date.now();
  const membershipId = `${businessId}_${uid}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'memberships', membershipId), {
      onboardingCompleted: true,
      updatedAt: now,
    });
    batch.update(doc(db, `businesses/${businessId}/members`, uid), {
      onboardingCompleted: true,
      updatedAt: now,
    });
    const avail: RiderAvailability = {
      uid,
      businessId,
      displayName,
      email: email.toLowerCase(),
      phone,
      state: initialState,
      activeDeliveryId: null,
      lastHeartbeatAt: now,
      updatedAt: now,
    };
    batch.set(doc(db, `businesses/${businessId}/riderAvailability`, uid), avail, { merge: true });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${businessId}/riderAvailability/${uid}`);
  }
}

export async function updateRiderAvailabilityState(
  businessId: string,
  uid: string,
  state: RiderAvailabilityState,
  extra?: Partial<Pick<RiderAvailability, 'displayName' | 'email' | 'phone'>>
): Promise<void> {
  const now = Date.now();
  const path = `businesses/${businessId}/riderAvailability/${uid}`;
  try {
    await setDoc(
      doc(db, path),
      {
        uid,
        businessId,
        state,
        lastHeartbeatAt: now,
        updatedAt: now,
        ...(extra || {}),
      },
      { merge: true }
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path, false);
  }
}

export async function sendRiderHeartbeat(businessId: string, uid: string): Promise<void> {
  if (!navigator.onLine) return;
  try {
    await updateDoc(doc(db, `businesses/${businessId}/riderAvailability`, uid), {
      lastHeartbeatAt: Date.now(),
    });
  } catch {
    // Non-fatal heartbeat failure
  }
}

export async function updateTeamMemberStatus(
  businessId: string,
  targetUid: string,
  status: 'active' | 'deactivated'
): Promise<void> {
  const now = Date.now();
  const membershipId = `${businessId}_${targetUid}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'memberships', membershipId), { status, updatedAt: now });
    batch.update(doc(db, `businesses/${businessId}/members`, targetUid), { status, updatedAt: now });
    if (status === 'deactivated') {
      batch.set(
        doc(db, `businesses/${businessId}/riderAvailability`, targetUid),
        { state: 'offline', updatedAt: now },
        { merge: true }
      );
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `businesses/${businessId}/members/${targetUid}`);
  }
}

export async function updateTeamMemberPermissions(
  businessId: string,
  targetUid: string,
  permissions: StaffPermissions,
  hasRiderAccess?: boolean
): Promise<void> {
  const now = Date.now();
  const membershipId = `${businessId}_${targetUid}`;
  const patch: Record<string, unknown> = { permissions, updatedAt: now };
  if (typeof hasRiderAccess === 'boolean') patch.hasRiderAccess = hasRiderAccess;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'memberships', membershipId), patch);
    batch.update(doc(db, `businesses/${businessId}/members`, targetUid), patch);
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `businesses/${businessId}/members/${targetUid}`);
  }
}

export async function updateTeamMemberContact(
  businessId: string,
  targetUid: string,
  updates: { displayName: string; phone: string; operationalArea?: string }
): Promise<void> {
  let normalizedPhone = '';
  if (updates.phone.trim()) {
    const e164 = normalizeKenyaE164(updates.phone);
    if (!e164) {
      throw new Error('Enter a valid Kenyan mobile number (e.g. 0712 345 678 or +254712345678).');
    }
    normalizedPhone = e164;
  }
  const now = Date.now();
  const membershipId = `${businessId}_${targetUid}`;
  const patch = {
    displayName: clampString(updates.displayName, LIMITS.NAME_MAX),
    phone: normalizedPhone,
    operationalArea: clampString(updates.operationalArea, LIMITS.NAME_MAX),
    updatedAt: now,
  };
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'memberships', membershipId), patch);
    batch.update(doc(db, `businesses/${businessId}/members`, targetUid), patch);
    batch.set(
      doc(db, `businesses/${businessId}/riderAvailability`, targetUid),
      { displayName: patch.displayName, phone: normalizedPhone, updatedAt: now },
      { merge: true }
    );
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `businesses/${businessId}/members/${targetUid}`);
    throw error;
  }
}

export async function removeTeamMember(businessId: string, targetUid: string): Promise<void> {
  const now = Date.now();
  const membershipId = `${businessId}_${targetUid}`;
  const patch = { status: 'deactivated' as const, removedAt: now, updatedAt: now };
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'memberships', membershipId), patch);
    batch.update(doc(db, `businesses/${businessId}/members`, targetUid), patch);
    batch.set(
      doc(db, `businesses/${businessId}/riderAvailability`, targetUid),
      { state: 'offline', activeDeliveryId: null, updatedAt: now },
      { merge: true }
    );
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `businesses/${businessId}/members/${targetUid}`);
    throw error;
  }
}

export async function updateBusinessDispatchExpiry(businessId: string, seconds: number): Promise<void> {
  const clamped = Math.max(LIMITS.DISPATCH_EXPIRY_MIN, Math.min(LIMITS.DISPATCH_EXPIRY_MAX, Math.round(seconds)));
  try {
    await updateDoc(doc(db, 'businesses', businessId), {
      dispatchExpirySeconds: clamped,
      updatedAt: Date.now(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `businesses/${businessId}`);
  }
}

export function isRiderEligible(
  member: BusinessMembership,
  availability: RiderAvailability | undefined,
  now = Date.now()
): { eligible: boolean; reason?: string } {
  const canRide = member.role === 'rider' || (member.role === 'staff' && Boolean(member.hasRiderAccess));
  if (!canRide) return { eligible: false, reason: 'Not a rider' };
  if (member.status !== 'active' || member.removedAt) return { eligible: false, reason: 'Account deactivated' };
  if (!availability) return { eligible: false, reason: 'No availability status' };
  if (availability.state !== 'available') return { eligible: false, reason: `Status is ${availability.state}` };
  if (availability.activeDeliveryId) return { eligible: false, reason: 'Has an active delivery' };
  if (now - availability.lastHeartbeatAt > LIMITS.STALE_RIDER_MS) {
    return { eligible: false, reason: 'Presence is stale (offline)' };
  }
  return { eligible: true };
}

/**
 * Central linked-order integrity guard executed before writing or transitioning a linked
 * delivery in Firestore. Never fabricates a replacement order; if the order is missing
 * remotely, restores only a strictly validated local Order belonging to the same business,
 * customer, order ID, and delivery ID.
 */
export async function ensureLinkedOrderExistsInFirestore(
  delivery: Delivery,
  localOrderCandidate?: Order | null
): Promise<{ ok: true; recovered: boolean }> {
  if (!delivery.orderId) {
    return { ok: true, recovered: false };
  }
  if (!navigator.onLine) {
    return { ok: true, recovered: false };
  }
  const orderRef = doc(db, `businesses/${delivery.businessId}/orders`, delivery.orderId);
  const snap = await getDoc(orderRef);
  if (snap.exists()) {
    return { ok: true, recovered: false };
  }
  if (localOrderCandidate) {
    const validation = validateOrderMatchesDelivery({
      order: localOrderCandidate,
      delivery,
      businessId: delivery.businessId,
    });
    if (!validation.ok) {
      throw new Error(validation.message);
    }
    const restoredOrder: Order = {
      ...localOrderCandidate,
      deliveryRequired: true,
      deliveryId: localOrderCandidate.deliveryId || delivery.id,
      updatedAt: localOrderCandidate.updatedAt || Date.now(),
      version: Math.max(1, localOrderCandidate.version || 1),
    };
    await setDoc(
      orderRef,
      {
        ...(sanitizeFirestoreData(restoredOrder) as unknown as Record<string, unknown>),
        serverSyncedAt: serverTimestamp(),
      },
      { merge: true }
    );
    return { ok: true, recovered: true };
  }
  throw new Error(buildUnrecoverableOrderErrorMessage(delivery.orderId, delivery.deliveryNumber));
}

export async function assignDeliveryOwnerSelf(
  delivery: Delivery,
  owner: { uid: string; name: string },
  localOrderCandidate?: Order | null
): Promise<Delivery> {
  assertValidDeliveryTransition(delivery, 'accepted');
  if (navigator.onLine && delivery.orderId) {
    await ensureLinkedOrderExistsInFirestore(delivery, localOrderCandidate);
  }
  const now = Date.now();
  const prevAssignee = getRevokedAssigneeOnReassign(delivery, owner.uid);
  const updated: Delivery = {
    ...delivery,
    status: 'accepted',
    assignmentMode: 'owner_self',
    riderRelation: 'owner_self',
    assignedToUid: owner.uid,
    assignedToName: owner.name,
    assignedToRole: 'owner',
    externalRiderUid: null,
    externalOfferId: null,
    acceptanceDeadlineAt: null,
    acceptanceDeadlineSeconds: null,
    requiresAdvancePayment: false,
    dispatchBlockedReason: null,
    activeDispatchId: null,
    acceptedAt: now,
    updatedAt: now,
    version: (delivery.version || 1) + 1,
  };
  const history: DeliveryAssignmentHistory = {
    id: generateId('ah'),
    businessId: delivery.businessId,
    deliveryId: delivery.id,
    action: 'owner_self',
    mode: 'owner_self',
    actorUid: owner.uid,
    actorName: owner.name,
    assigneeUid: owner.uid,
    assigneeName: owner.name,
    reason: 'Owner chose to deliver personally.',
    timestamp: now,
  };
  const audit: DispatchAuditEvent = {
    id: generateId('aud'),
    businessId: delivery.businessId,
    deliveryId: delivery.id,
    dispatchId: null,
    eventType: 'OWNER_SELF_DELIVERY',
    actorUid: owner.uid,
    actorName: owner.name,
    detail: `Delivery ${delivery.deliveryNumber} assigned to owner ${owner.name}.`,
    timestamp: now,
  };
  try {
    const batch = writeBatch(db);
    // Release any previous rider, open broadcast dispatch, or external offer when reassigning
    if (delivery.activeDispatchId) {
      batch.update(doc(db, `businesses/${delivery.businessId}/dispatches`, delivery.activeDispatchId), {
        status: 'cancelled',
      });
    }
    if (delivery.externalOfferId) {
      batch.set(
        doc(db, 'deliveryOffers', delivery.externalOfferId),
        { status: 'cancelled', updatedAt: now, acceptedDestination: null },
        { merge: true }
      );
    }
    if (delivery.assignedToRole === 'rider' && delivery.assignedToUid && delivery.assignedToUid !== owner.uid) {
      batch.set(
        doc(db, `businesses/${delivery.businessId}/riderAvailability`, delivery.assignedToUid),
        { activeDeliveryId: null, state: 'available', updatedAt: now },
        { merge: true }
      );
    }
    batch.set(
      doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id),
      sanitizeFirestoreData(updated),
      { merge: true }
    );
    batch.set(doc(db, `businesses/${delivery.businessId}/assignmentHistory`, history.id), history);
    batch.set(doc(db, `businesses/${delivery.businessId}/auditEvents`, audit.id), audit);
    await batch.commit();
    if (prevAssignee) {
      void emitBusinessNotificationEvent({
        businessId: delivery.businessId,
        actorUid: owner.uid,
        type: 'delivery_reassigned',
        title: `Delivery ${delivery.deliveryNumber} reassigned`,
        body: 'This delivery has been reassigned.',
        previousAssignedToUid: prevAssignee,
        assignedToUid: owner.uid,
        deliveryId: delivery.id,
        entityRef: delivery.deliveryNumber,
      });
    }
    return updated;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${delivery.businessId}/deliveries/${delivery.id}`);
    throw error;
  }
}

export async function assignDeliverySpecificRider(
  delivery: Delivery,
  rider: { uid: string; name: string },
  actor: { uid: string; name: string },
  isReassign = false,
  options?: { expirySeconds?: number; localOrderCandidate?: Order | null }
): Promise<Delivery> {
  assertValidDeliveryTransition(delivery, 'assigned');
  if (navigator.onLine && delivery.orderId) {
    await ensureLinkedOrderExistsInFirestore(delivery, options?.localOrderCandidate);
  }
  const now = Date.now();
  const expirySeconds = options?.expirySeconds
    ? Math.max(
        LIMITS.DISPATCH_EXPIRY_MIN,
        Math.min(LIMITS.DISPATCH_EXPIRY_MAX, Math.round(options.expirySeconds))
      )
    : 120;
  const acceptanceDeadlineAt = now + expirySeconds * 1000;
  const prevAssignee = getRevokedAssigneeOnReassign(delivery, rider.uid);
  const deliveryRef = doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id);
  const memberRef = doc(db, `businesses/${delivery.businessId}/members`, rider.uid);
  const availRef = doc(db, `businesses/${delivery.businessId}/riderAvailability`, rider.uid);

  try {
    const updated = await runTransaction(db, async (tx) => {
      const mSnap = await tx.get(memberRef);
      if (!mSnap.exists()) throw new Error('Selected member does not belong to this business.');
      const member = mSnap.data() as BusinessMembership;
      const eligible =
        member.status === 'active' &&
        !member.removedAt &&
        (member.role === 'rider' || member.role === 'staff');
      if (!eligible) {
        throw new Error('Selected team member is inactive or unauthorized.');
      }
      const aSnap = await tx.get(availRef);
      const avail = aSnap.exists() ? (aSnap.data() as RiderAvailability) : undefined;
      if (avail?.activeDeliveryId && avail.activeDeliveryId !== delivery.id) {
        throw new Error(`${rider.name} already has an active delivery.`);
      }

      // Close any open broadcast dispatch, revoke previous external offer, and release previous rider
      if (delivery.activeDispatchId) {
        tx.update(doc(db, `businesses/${delivery.businessId}/dispatches`, delivery.activeDispatchId), {
          status: 'cancelled',
        });
      }
      if (delivery.externalOfferId) {
        tx.set(
          doc(db, 'deliveryOffers', delivery.externalOfferId),
          { status: 'cancelled', updatedAt: now, acceptedDestination: null },
          { merge: true }
        );
      }
      if (delivery.assignedToRole === 'rider' && delivery.assignedToUid && delivery.assignedToUid !== rider.uid) {
        tx.set(
          doc(db, `businesses/${delivery.businessId}/riderAvailability`, delivery.assignedToUid),
          { activeDeliveryId: null, state: 'available', updatedAt: now },
          { merge: true }
        );
      }

      const next: Delivery = {
        ...delivery,
        status: 'assigned',
        assignmentMode: 'specific_rider',
        riderRelation: 'internal_member',
        assignedToUid: rider.uid,
        assignedToName: rider.name,
        assignedToRole: member.role,
        externalRiderUid: null,
        externalOfferId: null,
        requiresAdvancePayment: false,
        dispatchBlockedReason: null,
        activeDispatchId: null,
        acceptanceDeadlineSeconds: expirySeconds,
        acceptanceDeadlineAt,
        acceptedAt: null,
        startedAt: null,
        updatedAt: now,
        version: (delivery.version || 1) + 1,
      };
      tx.set(deliveryRef, sanitizeFirestoreData(next), { merge: true });
      if (member.role === 'rider' || member.hasRiderAccess) {
        tx.set(availRef, { state: 'busy', activeDeliveryId: delivery.id, updatedAt: now }, { merge: true });
      }

      const history: DeliveryAssignmentHistory = {
        id: generateId('ah'),
        businessId: delivery.businessId,
        deliveryId: delivery.id,
        action: isReassign || Boolean(prevAssignee) ? 'reassigned' : 'assigned',
        mode: 'specific_rider',
        actorUid: actor.uid,
        actorName: actor.name,
        assigneeUid: rider.uid,
        assigneeName: rider.name,
        deadlineAt: acceptanceDeadlineAt,
        reason: isReassign || Boolean(prevAssignee)
          ? `Reassigned to ${rider.name}. Respond within ${expirySeconds}s. Previous assignee access revoked.`
          : `Assigned to ${rider.name}. Acceptance required within ${expirySeconds}s.`,
        timestamp: now,
      };
      tx.set(
        doc(db, `businesses/${delivery.businessId}/assignmentHistory`, history.id),
        sanitizeFirestoreData(history)
      );

      const notif: OperationalNotification = {
        id: generateId('ntf'),
        businessId: delivery.businessId,
        targetUid: rider.uid,
        type: isReassign || Boolean(prevAssignee) ? 'delivery_reassigned' : 'delivery_assigned',
        title: `Delivery ${delivery.deliveryNumber} assigned`,
        body: `Accept within ${expirySeconds}s to start delivery ${delivery.deliveryNumber}.`,
        deliveryId: delivery.id,
        read: false,
        createdAt: now,
      };
      tx.set(doc(db, `businesses/${delivery.businessId}/notifications`, notif.id), notif);

      return next;
    });

    void emitBusinessNotificationEvent({
      businessId: delivery.businessId,
      actorUid: actor.uid,
      type: isReassign || Boolean(prevAssignee) ? 'delivery_reassigned' : 'delivery_assigned',
      title: `Delivery ${delivery.deliveryNumber} assigned`,
      body: `Please review and accept ${delivery.deliveryNumber} within ${expirySeconds}s.`,
      assignedToUid: rider.uid,
      previousAssignedToUid: prevAssignee,
      targetUids: [rider.uid],
      deliveryId: delivery.id,
      entityRef: delivery.deliveryNumber,
    });
    return updated;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${delivery.businessId}/deliveries/${delivery.id}`);
    throw error;
  }
}

export async function broadcastAutomaticDispatch(
  delivery: Delivery,
  eligibleRiders: BusinessMembership[],
  expirySeconds: number,
  actor: { uid: string; name: string },
  localOrderCandidate?: Order | null
): Promise<{ dispatch: DeliveryDispatch; delivery: Delivery }> {
  if (eligibleRiders.length === 0) {
    throw new Error('No eligible riders are currently Available with recent presence.');
  }
  if (navigator.onLine && delivery.orderId) {
    await ensureLinkedOrderExistsInFirestore(delivery, localOrderCandidate);
  }
  const now = Date.now();
  const clampedExpiry = Math.max(
    LIMITS.DISPATCH_EXPIRY_MIN,
    Math.min(LIMITS.DISPATCH_EXPIRY_MAX, Math.round(expirySeconds))
  );
  const dispatchId = generateId('dsp');
  const expiresAt = now + clampedExpiry * 1000;
  const destinationLabel =
    delivery.destinationSnapshot?.neighbourhood ||
    delivery.destinationSnapshot?.address ||
    delivery.customerName;

  const dispatch: DeliveryDispatch = {
    id: dispatchId,
    businessId: delivery.businessId,
    deliveryId: delivery.id,
    deliveryNumber: delivery.deliveryNumber,
    customerName: delivery.customerName,
    destinationLabel,
    instructions: delivery.instructions,
    createdByUid: actor.uid,
    createdByName: actor.name,
    expirySeconds: clampedExpiry,
    createdAt: now,
    expiresAt,
    status: 'open',
    winnerUid: null,
    winnerName: null,
    acceptedAt: null,
    recipientUids: eligibleRiders.map((r) => r.uid),
    declinedUids: [],
  };

  const updatedDelivery: Delivery = {
    ...delivery,
    status: 'pending_acceptance',
    assignmentMode: 'auto_broadcast',
    assignedToUid: null,
    assignedToName: null,
    assignedToRole: null,
    activeDispatchId: dispatchId,
    acceptanceDeadlineSeconds: clampedExpiry,
    acceptanceDeadlineAt: expiresAt,
    updatedAt: now,
    version: (delivery.version || 1) + 1,
  };

  try {
    const batch = writeBatch(db);
    // Cancel any previous open dispatch & release previous rider when redispatching
    if (delivery.activeDispatchId) {
      batch.update(doc(db, `businesses/${delivery.businessId}/dispatches`, delivery.activeDispatchId), {
        status: 'cancelled',
      });
    }
    if (delivery.assignedToRole === 'rider' && delivery.assignedToUid) {
      batch.set(
        doc(db, `businesses/${delivery.businessId}/riderAvailability`, delivery.assignedToUid),
        { activeDeliveryId: null, state: 'available', updatedAt: now },
        { merge: true }
      );
    }
    batch.set(doc(db, `businesses/${delivery.businessId}/dispatches`, dispatchId), dispatch);
    batch.set(
      doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id),
      sanitizeFirestoreData(updatedDelivery),
      { merge: true }
    );

    const history: DeliveryAssignmentHistory = {
      id: generateId('ah'),
      businessId: delivery.businessId,
      deliveryId: delivery.id,
      action: 'offered',
      mode: 'auto_broadcast',
      actorUid: actor.uid,
      actorName: actor.name,
      assigneeUid: null,
      assigneeName: `${eligibleRiders.length} rider(s)`,
      deadlineAt: expiresAt,
      reason: `Broadcast offer sent to ${eligibleRiders.length} eligible rider(s). Expires in ${clampedExpiry}s.`,
      timestamp: now,
    };
    batch.set(
      doc(db, `businesses/${delivery.businessId}/assignmentHistory`, history.id),
      sanitizeFirestoreData(history)
    );

    const audit: DispatchAuditEvent = {
      id: generateId('aud'),
      businessId: delivery.businessId,
      deliveryId: delivery.id,
      dispatchId,
      eventType: 'DISPATCH_BROADCAST',
      actorUid: actor.uid,
      actorName: actor.name,
      detail: `Simultaneous broadcast sent to ${eligibleRiders.length} rider(s). Expires in ${clampedExpiry}s.`,
      timestamp: now,
    };
    batch.set(doc(db, `businesses/${delivery.businessId}/auditEvents`, audit.id), audit);

    for (const rider of eligibleRiders) {
      const notif: OperationalNotification = {
        id: generateId('ntf'),
        businessId: delivery.businessId,
        targetUid: rider.uid,
        type: 'delivery_request',
        title: `New delivery request (${delivery.deliveryNumber})`,
        body: `${delivery.customerName} · ${destinationLabel}`,
        deliveryId: delivery.id,
        dispatchId,
        read: false,
        createdAt: now,
      };
      batch.set(doc(db, `businesses/${delivery.businessId}/notifications`, notif.id), notif);
    }
    await batch.commit();

    void emitBusinessNotificationEvent({
      businessId: delivery.businessId,
      actorUid: actor.uid,
      type: 'delivery_request',
      title: `New delivery request (${delivery.deliveryNumber})`,
      body: `Tap to accept before the deadline expires.`,
      targetUids: eligibleRiders.map((r) => r.uid),
      deliveryId: delivery.id,
      dispatchId,
      entityRef: delivery.deliveryNumber,
    });

    return { dispatch, delivery: updatedDelivery };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${delivery.businessId}/dispatches/${dispatchId}`);
    throw error;
  }
}

export type AtomicAcceptResult =
  | { outcome: 'won'; deliveryNumber: string }
  | { outcome: 'already_won'; deliveryNumber: string }
  | { outcome: 'already_assigned'; winnerName: string }
  | { outcome: 'expired' }
  | { outcome: 'ineligible'; reason: string };

/**
 * Critical concurrency-safe atomic rider acceptance using Firestore runTransaction.
 * Guarantees exactly one winning rider even under simultaneous taps.
 */
export async function acceptDispatchAtomic(
  businessId: string,
  dispatchId: string,
  rider: { uid: string; name: string }
): Promise<AtomicAcceptResult> {
  if (!navigator.onLine) {
    return {
      outcome: 'ineligible',
      reason: 'You are offline. Accepting a dispatch request requires server confirmation.',
    };
  }
  const dispatchRef = doc(db, `businesses/${businessId}/dispatches`, dispatchId);
  const memberRef = doc(db, `businesses/${businessId}/members`, rider.uid);
  const availRef = doc(db, `businesses/${businessId}/riderAvailability`, rider.uid);

  try {
    const result = await runTransaction(db, async (tx) => {
      const [dspSnap, memSnap, availSnap] = await Promise.all([
        tx.get(dispatchRef),
        tx.get(memberRef),
        tx.get(availRef),
      ]);

      if (!dspSnap.exists()) return { outcome: 'ineligible' as const, reason: 'Dispatch no longer exists.' };
      const dsp = dspSnap.data() as DeliveryDispatch;

      // Idempotent repeat acceptance by the winning rider
      if (dsp.status === 'accepted' && dsp.winnerUid === rider.uid) {
        return { outcome: 'already_won' as const, deliveryNumber: dsp.deliveryNumber };
      }
      if (dsp.status === 'accepted') {
        return { outcome: 'already_assigned' as const, winnerName: dsp.winnerName || 'another rider' };
      }
      if (dsp.status === 'expired' || Date.now() > dsp.expiresAt) {
        if (dsp.status === 'open') {
          tx.update(dispatchRef, { status: 'expired' });
          tx.update(doc(db, `businesses/${businessId}/deliveries`, dsp.deliveryId), {
            status: 'unassigned',
            activeDispatchId: null,
            updatedAt: Date.now(),
          });
        }
        return { outcome: 'expired' as const };
      }
      if (dsp.status !== 'open') {
        return { outcome: 'ineligible' as const, reason: `Dispatch is ${dsp.status}.` };
      }
      if (!memSnap.exists()) return { outcome: 'ineligible' as const, reason: 'Membership not found.' };
      const member = memSnap.data() as BusinessMembership;
      if (member.status !== 'active' || member.role !== 'rider') {
        return { outcome: 'ineligible' as const, reason: 'Rider account is inactive or unauthorized.' };
      }
      if (!dsp.recipientUids.includes(rider.uid)) {
        return { outcome: 'ineligible' as const, reason: 'You are not an eligible recipient for this dispatch.' };
      }
      if (dsp.declinedUids.includes(rider.uid)) {
        return { outcome: 'ineligible' as const, reason: 'You already declined this request.' };
      }
      const avail = availSnap.exists() ? (availSnap.data() as RiderAvailability) : undefined;
      if (avail?.activeDeliveryId && avail.activeDeliveryId !== dsp.deliveryId) {
        return { outcome: 'ineligible' as const, reason: 'You already have an active delivery.' };
      }

      const delRef = doc(db, `businesses/${businessId}/deliveries`, dsp.deliveryId);
      const delSnap = await tx.get(delRef);
      if (!delSnap.exists()) return { outcome: 'ineligible' as const, reason: 'Delivery not found.' };
      const delivery = delSnap.data() as Delivery;
      if (delivery.assignedToUid && delivery.assignedToUid !== rider.uid) {
        return { outcome: 'already_assigned' as const, winnerName: delivery.assignedToName || 'another rider' };
      }

      const now = Date.now();
      tx.update(dispatchRef, {
        status: 'accepted',
        winnerUid: rider.uid,
        winnerName: rider.name,
        acceptedAt: now,
      });
      tx.update(delRef, {
        status: 'accepted',
        assignedToUid: rider.uid,
        assignedToName: rider.name,
        assignedToRole: 'rider',
        acceptedAt: now,
        updatedAt: now,
        version: (delivery.version || 1) + 1,
      });
      tx.set(
        availRef,
        { state: 'busy', activeDeliveryId: dsp.deliveryId, lastHeartbeatAt: now, updatedAt: now },
        { merge: true }
      );

      const history: DeliveryAssignmentHistory = {
        id: generateId('ah'),
        businessId,
        deliveryId: dsp.deliveryId,
        action: 'accepted',
        mode: 'auto_broadcast',
        actorUid: rider.uid,
        actorName: rider.name,
        assigneeUid: rider.uid,
        assigneeName: rider.name,
        reason: 'Won simultaneous broadcast dispatch.',
        timestamp: now,
      };
      tx.set(doc(db, `businesses/${businessId}/assignmentHistory`, history.id), history);

      const audit: DispatchAuditEvent = {
        id: generateId('aud'),
        businessId,
        deliveryId: dsp.deliveryId,
        dispatchId,
        eventType: 'DISPATCH_ACCEPTED',
        actorUid: rider.uid,
        actorName: rider.name,
        detail: `${rider.name} accepted ${dsp.deliveryNumber} first (atomic transaction).`,
        timestamp: now,
      };
      tx.set(doc(db, `businesses/${businessId}/auditEvents`, audit.id), audit);

      const notif: OperationalNotification = {
        id: generateId('ntf'),
        businessId,
        targetUid: 'owners',
        type: 'delivery_accepted',
        title: `${rider.name} accepted ${dsp.deliveryNumber}`,
        body: `Customer: ${dsp.customerName}`,
        deliveryId: dsp.deliveryId,
        dispatchId,
        read: false,
        createdAt: now,
      };
      tx.set(doc(db, `businesses/${businessId}/notifications`, notif.id), notif);

      return { outcome: 'won' as const, deliveryNumber: dsp.deliveryNumber, deliveryId: dsp.deliveryId };
    });

    if (result.outcome === 'won') {
      void emitBusinessNotificationEvent({
        businessId,
        actorUid: rider.uid,
        type: 'delivery_accepted',
        dedupeKey: `accept_${dispatchId}_${rider.uid}`,
        title: `${rider.name} accepted ${result.deliveryNumber}`,
        body: `Ready to start delivery ${result.deliveryNumber}.`,
        deliveryId: result.deliveryId,
        dispatchId,
        assignedToUid: rider.uid,
        entityRef: result.deliveryNumber,
      });
      return { outcome: 'won', deliveryNumber: result.deliveryNumber };
    }
    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${businessId}/dispatches/${dispatchId}`);
    throw error;
  }
}

export async function declineDispatchAtomic(
  businessId: string,
  dispatchId: string,
  rider: { uid: string; name: string }
): Promise<void> {
  const dispatchRef = doc(db, `businesses/${businessId}/dispatches`, dispatchId);
  try {
    let allDeclinedInfo: { deliveryId: string; deliveryNumber: string } | null = null;
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(dispatchRef);
      if (!snap.exists()) return;
      const dsp = snap.data() as DeliveryDispatch;
      if (dsp.status !== 'open') return;
      if (dsp.declinedUids.includes(rider.uid)) return;

      const nextDeclined = [...dsp.declinedUids, rider.uid];
      const allDeclined = dsp.recipientUids.every((uid) => nextDeclined.includes(uid));
      const now = Date.now();

      tx.update(dispatchRef, {
        declinedUids: nextDeclined,
        status: allDeclined ? 'all_declined' : 'open',
      });

      const history: DeliveryAssignmentHistory = {
        id: generateId('ah'),
        businessId,
        deliveryId: dsp.deliveryId,
        action: 'declined',
        mode: 'auto_broadcast',
        actorUid: rider.uid,
        actorName: rider.name,
        assigneeUid: null,
        assigneeName: null,
        reason: 'Rider declined broadcast request.',
        timestamp: now,
      };
      tx.set(doc(db, `businesses/${businessId}/assignmentHistory`, history.id), sanitizeFirestoreData(history));

      if (allDeclined) {
        tx.update(doc(db, `businesses/${businessId}/deliveries`, dsp.deliveryId), {
          status: 'unassigned',
          activeDispatchId: null,
          updatedAt: now,
        });
        const notif: OperationalNotification = {
          id: generateId('ntf'),
          businessId,
          targetUid: 'owners',
          type: 'all_declined',
          title: `All riders declined ${dsp.deliveryNumber}`,
          body: `Redispatch, assign a specific rider, or deliver personally.`,
          deliveryId: dsp.deliveryId,
          dispatchId,
          read: false,
          createdAt: now,
        };
        tx.set(doc(db, `businesses/${businessId}/notifications`, notif.id), notif);
        allDeclinedInfo = { deliveryId: dsp.deliveryId, deliveryNumber: dsp.deliveryNumber };
      }
    });
    if (allDeclinedInfo) {
      const info = allDeclinedInfo as { deliveryId: string; deliveryNumber: string };
      void emitBusinessNotificationEvent({
        businessId,
        actorUid: rider.uid,
        type: 'all_declined',
        title: `All riders declined ${info.deliveryNumber}`,
        body: `Open DeliverPin to reassign ${info.deliveryNumber}.`,
        deliveryId: info.deliveryId,
        dispatchId,
        entityRef: info.deliveryNumber,
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${businessId}/dispatches/${dispatchId}`);
  }
}

export async function expireDispatchIfOpen(businessId: string, dispatchId: string): Promise<void> {
  const dispatchRef = doc(db, `businesses/${businessId}/dispatches`, dispatchId);
  try {
    let expiredInfo: { deliveryId: string; deliveryNumber: string; createdByUid: string } | null = null;
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(dispatchRef);
      if (!snap.exists()) return;
      const dsp = snap.data() as DeliveryDispatch;
      if (dsp.status !== 'open' || Date.now() < dsp.expiresAt) return;
      const now = Date.now();
      tx.update(dispatchRef, { status: 'expired' });
      tx.update(doc(db, `businesses/${businessId}/deliveries`, dsp.deliveryId), {
        status: 'expired',
        activeDispatchId: null,
        updatedAt: now,
      });
      const history: DeliveryAssignmentHistory = {
        id: generateId('ah'),
        businessId,
        deliveryId: dsp.deliveryId,
        action: 'expired',
        mode: 'auto_broadcast',
        actorUid: dsp.createdByUid,
        actorName: dsp.createdByName || 'System',
        assigneeUid: null,
        assigneeName: null,
        deadlineAt: dsp.expiresAt,
        reason: `Broadcast dispatch expired after ${dsp.expirySeconds}s with no rider acceptance.`,
        timestamp: now,
      };
      tx.set(
        doc(db, `businesses/${businessId}/assignmentHistory`, history.id),
        sanitizeFirestoreData(history)
      );
      const notif: OperationalNotification = {
        id: generateId('ntf'),
        businessId,
        targetUid: 'owners',
        type: 'dispatch_expired',
        title: `Dispatch expired for ${dsp.deliveryNumber}`,
        body: `No rider accepted within ${dsp.expirySeconds}s. You can redispatch or assign manually.`,
        deliveryId: dsp.deliveryId,
        dispatchId,
        read: false,
        createdAt: now,
      };
      tx.set(doc(db, `businesses/${businessId}/notifications`, notif.id), notif);
      expiredInfo = {
        deliveryId: dsp.deliveryId,
        deliveryNumber: dsp.deliveryNumber,
        createdByUid: dsp.createdByUid,
      };
    });
    if (expiredInfo) {
      const info = expiredInfo as { deliveryId: string; deliveryNumber: string; createdByUid: string };
      void emitBusinessNotificationEvent({
        businessId,
        actorUid: info.createdByUid,
        type: 'dispatch_expired',
        title: `Dispatch expired for ${info.deliveryNumber}`,
        body: `No rider accepted in time. Open DeliverPin to reassign.`,
        deliveryId: info.deliveryId,
        dispatchId,
        entityRef: info.deliveryNumber,
      });
    }
  } catch {
    // Non-fatal; may race with another client expiring/accepting
  }
}

export async function cancelDelivery(
  delivery: Delivery,
  actor: { uid: string; name: string },
  reason?: string
): Promise<Delivery> {
  if (!navigator.onLine) {
    throw new Error('You are offline. Cancelling a delivery requires server confirmation.');
  }
  const now = Date.now();
  const updated: Delivery = {
    ...delivery,
    status: 'cancelled',
    activeDispatchId: null,
    updatedAt: now,
    version: (delivery.version || 1) + 1,
  };
  try {
    const batch = writeBatch(db);
    if (delivery.activeDispatchId) {
      batch.update(doc(db, `businesses/${delivery.businessId}/dispatches`, delivery.activeDispatchId), {
        status: 'cancelled',
      });
    }
    batch.set(
      doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id),
      sanitizeFirestoreData(updated),
      { merge: true }
    );
    if (delivery.assignedToRole === 'rider' && delivery.assignedToUid) {
      batch.set(
        doc(db, `businesses/${delivery.businessId}/riderAvailability`, delivery.assignedToUid),
        { activeDeliveryId: null, state: 'available', updatedAt: now },
        { merge: true }
      );
    }
    const history: DeliveryAssignmentHistory = {
      id: generateId('ah'),
      businessId: delivery.businessId,
      deliveryId: delivery.id,
      action: 'cancelled',
      mode: delivery.assignmentMode,
      actorUid: actor.uid,
      actorName: actor.name,
      assigneeUid: delivery.assignedToUid,
      assigneeName: delivery.assignedToName,
      reason: clampString(reason, 200) || 'Cancelled by business.',
      timestamp: now,
    };
    batch.set(doc(db, `businesses/${delivery.businessId}/assignmentHistory`, history.id), history);
    await batch.commit();
    const cancelTargetUids = [
      delivery.assignedToUid,
      delivery.externalRiderUid,
    ].filter((uid): uid is string => Boolean(uid && uid !== actor.uid));
    void emitBusinessNotificationEvent({
      businessId: delivery.businessId,
      actorUid: actor.uid,
      type: 'delivery_cancelled',
      dedupeKey: `del_cancel_${delivery.id}_${updated.version}`,
      title: `Delivery ${delivery.deliveryNumber} cancelled`,
      body: 'This delivery was cancelled. Open DeliverPin for details.',
      deliveryId: delivery.id,
      assignedToUid: delivery.assignedToUid,
      targetUids: cancelTargetUids.length > 0 ? Array.from(new Set(cancelTargetUids)) : undefined,
      entityRef: delivery.deliveryNumber,
    });
    return updated;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${delivery.businessId}/deliveries/${delivery.id}`);
    throw error;
  }
}

export async function updateRiderDeliveryProgress(
  delivery: Delivery,
  nextStatus:
    | 'accepted'
    | 'in_progress'
    | 'arrived'
    | 'handover_confirmed'
    | 'payment_pending_verification'
    | 'completed'
    | 'failed'
    | 'cancelled',
  actor: { uid: string; name: string },
  notes?: string,
  recipientConfirmationName?: string,
  extra?: { deliveryOutcome?: DeliveryOutcome }
): Promise<Delivery> {
  if (!navigator.onLine) {
    throw new Error('You are offline. Updating delivery status requires an active connection for server confirmation.');
  }
  const now = Date.now();
  // Enforce assignment authorization for rider/execution transitions
  if (
    delivery.assignedToUid &&
    delivery.assignedToUid !== actor.uid &&
    nextStatus !== 'cancelled'
  ) {
    throw new Error(`Only the assigned delivery person can update ${delivery.deliveryNumber} to ${DELIVERY_STATUS_LABELS[nextStatus]}.`);
  }
  if (!delivery.assignedToUid && nextStatus !== 'cancelled') {
    throw new Error(`Delivery ${delivery.deliveryNumber} must be assigned before updating status.`);
  }
  if (nextStatus !== 'cancelled' && delivery.orderId) {
    await ensureLinkedOrderExistsInFirestore(delivery);
  }
  // Authoritative acceptance deadline check against server-persisted delivery record
  if (nextStatus === 'accepted') {
    const delRef = doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id);
    const liveSnap = await getDoc(delRef);
    const live = liveSnap.exists() ? (liveSnap.data() as Delivery) : delivery;
    if (live.assignedToUid && live.assignedToUid !== actor.uid) {
      throw new Error(`Delivery ${delivery.deliveryNumber} has already been reassigned.`);
    }
    if (live.acceptanceDeadlineAt && Date.now() > live.acceptanceDeadlineAt) {
      // Mark expired/unassigned cleanly so owner is returned to reassignment
      await updateDoc(delRef, {
        status: 'expired',
        assignedToUid: null,
        assignedToName: null,
        assignedToRole: null,
        updatedAt: Date.now(),
      });
      if (live.assignedToRole === 'rider' && live.assignedToUid) {
        await setDoc(
          doc(db, `businesses/${delivery.businessId}/riderAvailability`, live.assignedToUid),
          { activeDeliveryId: null, state: 'available', updatedAt: Date.now() },
          { merge: true }
        );
      }
      throw new Error('Acceptance deadline expired. Returned to owner for reassignment.');
    }
  }
  // Prevent duplicate start events if delivery is already in_progress
  if (nextStatus === 'in_progress' && delivery.status === 'in_progress' && delivery.startedAt) {
    return delivery;
  }
  assertValidDeliveryTransition(delivery, nextStatus, {
    allowUnacceptedStartForOwnerSelf: true,
  });
  if (nextStatus === 'in_progress') {
    const gate = evaluateExternalDispatchGate(delivery);
    if (!gate.allowed) {
      throw new Error(gate.reason || 'Advance payment must be verified before external rider dispatch.');
    }
  }
  const updated: Delivery = {
    ...delivery,
    status: nextStatus,
    ...(nextStatus === 'accepted'
      ? { acceptedAt: delivery.acceptedAt || now }
      : delivery.acceptedAt !== undefined
        ? { acceptedAt: delivery.acceptedAt }
        : {}),
    ...(nextStatus === 'in_progress'
      ? { startedAt: delivery.startedAt || now }
      : delivery.startedAt !== undefined
        ? { startedAt: delivery.startedAt }
        : {}),
    ...(nextStatus === 'arrived'
      ? { gpsArrivalAt: delivery.gpsArrivalAt || now }
      : delivery.gpsArrivalAt !== undefined
        ? { gpsArrivalAt: delivery.gpsArrivalAt }
        : {}),
    ...(nextStatus === 'handover_confirmed'
      ? { handoverConfirmedAt: delivery.handoverConfirmedAt || now }
      : delivery.handoverConfirmedAt !== undefined
        ? { handoverConfirmedAt: delivery.handoverConfirmedAt }
        : {}),
    ...(nextStatus === 'completed'
      ? { completedAt: delivery.completedAt || now }
      : delivery.completedAt !== undefined
        ? { completedAt: delivery.completedAt }
        : {}),
    ...(extra?.deliveryOutcome ? { deliveryOutcome: extra.deliveryOutcome } : {}),
    completionNotes: notes !== undefined ? clampString(notes, LIMITS.NOTES_MAX) : delivery.completionNotes,
    recipientConfirmationName:
      recipientConfirmationName !== undefined
        ? clampString(recipientConfirmationName, LIMITS.NAME_MAX)
        : delivery.recipientConfirmationName,
    updatedAt: now,
    version: (delivery.version || 1) + 1,
  };

  try {
    const batch = writeBatch(db);
    batch.set(
      doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id),
      sanitizeFirestoreData(updated),
      { merge: true }
    );
    // Only clear riderAvailability on statuses allowed by currently deployed Firestore rules
    if (nextStatus === 'completed' || nextStatus === 'cancelled') {
      if (delivery.assignedToRole === 'rider' && delivery.assignedToUid) {
        batch.set(
          doc(db, `businesses/${delivery.businessId}/riderAvailability`, delivery.assignedToUid),
          { activeDeliveryId: null, state: 'available', updatedAt: now },
          { merge: true }
        );
      }
    }
    const historyAction: DeliveryAssignmentHistory['action'] =
      nextStatus === 'in_progress'
        ? 'started'
        : nextStatus === 'arrived'
          ? 'arrived'
          : nextStatus === 'handover_confirmed'
            ? 'handover_confirmed'
            : nextStatus === 'payment_pending_verification'
              ? 'payment_submitted'
              : nextStatus === 'completed'
                ? 'completed'
                : nextStatus === 'failed'
                  ? 'failed'
                  : nextStatus === 'cancelled'
                    ? 'cancelled'
                    : 'accepted';
    const history: DeliveryAssignmentHistory = {
      id: generateId('ah'),
      businessId: delivery.businessId,
      deliveryId: delivery.id,
      action: historyAction,
      mode: delivery.assignmentMode,
      actorUid: actor.uid,
      actorName: actor.name,
      assigneeUid: delivery.assignedToUid,
      assigneeName: delivery.assignedToName,
      reason: clampString(notes, 200) || `Status updated to ${DELIVERY_STATUS_LABELS[nextStatus]}.`,
      timestamp: now,
    };
    batch.set(
      doc(db, `businesses/${delivery.businessId}/assignmentHistory`, history.id),
      sanitizeFirestoreData(history)
    );
    await batch.commit();

    if (nextStatus === 'accepted') {
      void emitBusinessNotificationEvent({
        businessId: delivery.businessId,
        actorUid: actor.uid,
        type: 'delivery_accepted',
        title: `${actor.name} accepted ${delivery.deliveryNumber}`,
        body: `Ready to start delivery ${delivery.deliveryNumber}.`,
        deliveryId: delivery.id,
        assignedToUid: actor.uid,
        entityRef: delivery.deliveryNumber,
      });
    } else if (nextStatus === 'in_progress') {
      void emitBusinessNotificationEvent({
        businessId: delivery.businessId,
        actorUid: actor.uid,
        type: 'delivery_started',
        title: `Delivery ${delivery.deliveryNumber} started`,
        body: `${actor.name} is now in transit.`,
        deliveryId: delivery.id,
        assignedToUid: actor.uid,
        entityRef: delivery.deliveryNumber,
      });
    } else if (nextStatus === 'failed') {
      void emitBusinessNotificationEvent({
        businessId: delivery.businessId,
        actorUid: actor.uid,
        type: 'handover_failed',
        title: `Delivery ${delivery.deliveryNumber} failed`,
        body: clampString(notes, 120) || 'Delivery could not be completed.',
        deliveryId: delivery.id,
        assignedToUid: actor.uid,
        entityRef: delivery.deliveryNumber,
      });
    }
    return updated;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${delivery.businessId}/deliveries/${delivery.id}`);
    throw error;
  }
}

export async function declineAssignedDelivery(
  delivery: Delivery,
  actor: { uid: string; name: string },
  reason?: string
): Promise<Delivery> {
  if (!navigator.onLine) {
    throw new Error('You are offline. Declining an assigned delivery requires an active connection.');
  }
  if (delivery.assignedToUid !== actor.uid) {
    throw new Error('Only the assigned delivery person can decline this delivery.');
  }
  if (!['assigned', 'accepted', 'offered', 'pending_acceptance'].includes(delivery.status)) {
    throw new Error(`Delivery ${delivery.deliveryNumber} cannot be declined in status ${DELIVERY_STATUS_LABELS[delivery.status]}.`);
  }
  const now = Date.now();
  const updated: Delivery = {
    ...delivery,
    status: 'unassigned',
    assignedToUid: null,
    assignedToName: null,
    assignedToRole: null,
    acceptedAt: null,
    startedAt: null,
    updatedAt: now,
    version: (delivery.version || 1) + 1,
  };
  try {
    const batch = writeBatch(db);
    batch.set(
      doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id),
      sanitizeFirestoreData(updated),
      { merge: true }
    );
    // Do not clear riderAvailability on 'unassigned' in rider batch — live rules only allow clearing
    // when delivery status is terminal ('completed'/'cancelled'); owner reassignment resets availability.
    const history: DeliveryAssignmentHistory = {
      id: generateId('ah'),
      businessId: delivery.businessId,
      deliveryId: delivery.id,
      action: 'declined',
      mode: delivery.assignmentMode,
      actorUid: actor.uid,
      actorName: actor.name,
      assigneeUid: null,
      assigneeName: null,
      reason: clampString(reason, 200) || `${actor.name} declined assignment. Returned for reassignment.`,
      timestamp: now,
    };
    batch.set(
      doc(db, `businesses/${delivery.businessId}/assignmentHistory`, history.id),
      sanitizeFirestoreData(history)
    );
    await batch.commit();

    void emitBusinessNotificationEvent({
      businessId: delivery.businessId,
      actorUid: actor.uid,
      type: 'delivery_declined',
      title: `${actor.name} declined ${delivery.deliveryNumber}`,
      body: 'Returned to Pending Assignment for reassignment.',
      deliveryId: delivery.id,
      entityRef: delivery.deliveryNumber,
    });
    return updated;
  } catch (error) {
    const code = (error as { code?: string })?.code;
    const message = error instanceof Error ? error.message : String(error);
    if (code === 'permission-denied' || /permission[-_ ]denied|missing or insufficient permissions/i.test(message)) {
      throw new Error(
        'Cannot decline this delivery until updated Firestore security rules are deployed. Ask the business owner to reassign it.'
      );
    }
    handleFirestoreError(error, OperationType.WRITE, `businesses/${delivery.businessId}/deliveries/${delivery.id}`);
    throw error;
  }
}

export async function saveDeliveryGpsArrival(
  delivery: Delivery,
  arrival: {
    arrivedAt: number;
    latitude: number;
    longitude: number;
    accuracyMeters: number | null;
    distanceMeters: number;
    radiusMeters: number;
  }
): Promise<Delivery> {
  // Idempotent: never overwrite first detected arrival timestamp
  if (delivery.gpsArrivalAt) return delivery;
  if (delivery.status === 'completed' || delivery.status === 'cancelled' || delivery.status === 'failed') {
    return delivery;
  }

  const now = Date.now();
  // Do NOT auto-confirm arrival from GPS alone — keep status as-is (`in_progress`) so the
  // non-dismissible Arrival Confirmation screen persists until explicitly confirmed.
  const updated: Delivery = {
    ...delivery,
    arrivalRadiusMeters: arrival.radiusMeters,
    gpsArrivalAt: arrival.arrivedAt,
    gpsArrivalLat: arrival.latitude,
    gpsArrivalLng: arrival.longitude,
    gpsArrivalAccuracyMeters: arrival.accuracyMeters,
    gpsArrivalDistanceMeters: arrival.distanceMeters,
    updatedAt: now,
    version: (delivery.version || 1) + 1,
  };

  if (!navigator.onLine) {
    return updated;
  }

  try {
    await updateDoc(
      doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id),
      sanitizeFirestoreData({
        arrivalRadiusMeters: arrival.radiusMeters,
        gpsArrivalAt: arrival.arrivedAt,
        gpsArrivalLat: arrival.latitude,
        gpsArrivalLng: arrival.longitude,
        gpsArrivalAccuracyMeters: arrival.accuracyMeters,
        gpsArrivalDistanceMeters: arrival.distanceMeters,
        updatedAt: now,
        version: updated.version,
      })
    );
    void emitBusinessNotificationEvent({
      businessId: delivery.businessId,
      actorUid: delivery.assignedToUid || delivery.createdBy,
      type: 'delivery_arrived',
      title: `Arriving at ${delivery.deliveryNumber}`,
      body: 'You have arrived. Tap to confirm arrival.',
      deliveryId: delivery.id,
      assignedToUid: delivery.assignedToUid,
      entityRef: delivery.deliveryNumber,
      dedupeKey: `arr_${delivery.id}`,
      targetScreen: 'delivery_arrival',
    });
  } catch {
    // Non-fatal; arrival state remains preserved locally on device
  }
  return updated;
}

/**
 * Submits a rider's handover confirmation & append-only delivery collection records.
 * STRICT SECURITY BOUNDARY:
 *  - Never writes to /orders, /sales, or /customers!
 *  - External riders cannot record cash collection custody of business money.
 *  - Sets collectionPendingReconciliation = true so Owner/Staff reconciles & verifies.
 */
export async function submitRiderDeliveryCompletionWithCollection(input: {
  delivery: Delivery;
  actor: { uid: string; name: string };
  deliveryOutcome: DeliveryOutcome;
  collectionOutcome: DeliveryCollectionOutcome;
  collections: DeliveryCollectionRecord[];
  recipientConfirmationName: string;
  completionNotes: string;
  handoverConfirmedAt: number;
}): Promise<{ updatedDelivery: Delivery; synced: boolean }> {
  const { delivery, actor, deliveryOutcome, collectionOutcome, collections } = input;
  if (delivery.assignedToUid !== actor.uid && delivery.externalRiderUid !== actor.uid) {
    throw new Error('You can only complete or record collections for deliveries assigned to you.');
  }
  if (delivery.status === 'completed' || delivery.status === 'cancelled') {
    throw new Error(`Delivery ${delivery.deliveryNumber} is already ${delivery.status}.`);
  }
  const isExternalRider =
    delivery.riderRelation === 'external_rider' || delivery.assignmentMode === 'external_rider';
  if (isExternalRider) {
    const hasCashCollection = collections.some((c) => c.method === 'cash' && c.amountMinor > 0);
    if (hasCashCollection) {
      throw new Error('Independent riders cannot collect or hold cash for business orders.');
    }
  }

  const now = Date.now();
  const isCompleted = deliveryOutcome === 'completed';
  const collectedTotalMinor = collections.reduce(
    (sum, c) => sum + (Number.isFinite(c.amountMinor) && c.amountMinor > 0 ? Math.round(c.amountMinor) : 0),
    0
  );
  const isOwnerSelf =
    delivery.riderRelation === 'owner_self' || delivery.assignmentMode === 'owner_self';
  const hasAwaitingVerification =
    collectionOutcome === 'awaiting_verification' ||
    collections.some(
      (c) =>
        c.verificationStatus === 'awaiting_verification' ||
        (c.method === 'mpesa' && c.amountMinor > 0 && c.verificationType !== 'trusted_api')
    );
  const nextStatus: Delivery['status'] = !isCompleted
    ? 'failed'
    : hasAwaitingVerification ||
        (!isOwnerSelf && collectedTotalMinor > 0 && collectionOutcome !== 'already_paid')
      ? 'payment_pending_verification'
      : 'completed';

  const updatedDelivery: Delivery = {
    ...delivery,
    status: nextStatus,
    ...(nextStatus === 'completed'
      ? { completedAt: now }
      : delivery.completedAt !== undefined
        ? { completedAt: delivery.completedAt }
        : {}),
    handoverConfirmedAt: input.handoverConfirmedAt,
    deliveryOutcome,
    collectionOutcome,
    collectedTotalMinor,
    ...(hasAwaitingVerification
      ? { paymentVerificationStatus: 'awaiting_verification' as const }
      : delivery.paymentVerificationStatus !== undefined
        ? { paymentVerificationStatus: delivery.paymentVerificationStatus }
        : {}),
    collectionPendingReconciliation: Boolean(delivery.orderId) && (isCompleted || collectedTotalMinor > 0),
    recipientConfirmationName: clampString(input.recipientConfirmationName, LIMITS.NAME_MAX),
    completionNotes: clampString(input.completionNotes, LIMITS.NOTES_MAX),
    updatedAt: now,
    version: (delivery.version || 1) + 1,
  };

  if (!navigator.onLine) {
    return { updatedDelivery, synced: false };
  }

  try {
    const batch = writeBatch(db);
    batch.update(
      doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id),
      sanitizeFirestoreData({
        status: updatedDelivery.status,
        ...(updatedDelivery.completedAt !== undefined ? { completedAt: updatedDelivery.completedAt } : {}),
        handoverConfirmedAt: updatedDelivery.handoverConfirmedAt,
        deliveryOutcome: updatedDelivery.deliveryOutcome,
        collectionOutcome: updatedDelivery.collectionOutcome,
        collectedTotalMinor: updatedDelivery.collectedTotalMinor,
        // Omit paymentVerificationStatus from rider batch.update so live Firestore rules accept handover;
        // owner/staff UI also treats status === 'payment_pending_verification' as awaiting verification.
        collectionPendingReconciliation: updatedDelivery.collectionPendingReconciliation,
        recipientConfirmationName: updatedDelivery.recipientConfirmationName,
        completionNotes: updatedDelivery.completionNotes,
        updatedAt: now,
        version: updatedDelivery.version,
      })
    );

    for (const col of collections) {
      batch.set(
        doc(db, `businesses/${delivery.businessId}/deliveryCollections`, col.id),
        sanitizeFirestoreData({
          ...col,
          businessId: delivery.businessId,
          deliveryId: delivery.id,
          orderId: delivery.orderId,
          customerId: delivery.customerId,
          recordedBy: actor.uid,
          recordedByName: actor.name,
          verificationType: 'manual',
          verificationStatus: col.verificationStatus || 'awaiting_verification',
        })
      );
    }

    // Only clear riderAvailability on statuses allowed by currently deployed Firestore rules
    if (
      nextStatus === 'completed' &&
      delivery.assignedToRole === 'rider' &&
      delivery.assignedToUid
    ) {
      batch.set(
        doc(db, `businesses/${delivery.businessId}/riderAvailability`, delivery.assignedToUid),
        { activeDeliveryId: null, state: 'available', updatedAt: now },
        { merge: true }
      );
    }

    const history: DeliveryAssignmentHistory = {
      id: generateId('ah'),
      businessId: delivery.businessId,
      deliveryId: delivery.id,
      action: isCompleted ? 'handover_confirmed' : 'failed',
      mode: delivery.assignmentMode,
      actorUid: actor.uid,
      actorName: actor.name,
      assigneeUid: delivery.assignedToUid,
      assigneeName: delivery.assignedToName,
      reason:
        clampString(
          `${deliveryOutcome.replace(/_/g, ' ')} · ${collectionOutcome.replace(/_/g, ' ')}${input.completionNotes ? ` — ${input.completionNotes}` : ''}`,
          200
        ) || 'Delivery handover recorded.',
      timestamp: now,
    };
    batch.set(
      doc(db, `businesses/${delivery.businessId}/assignmentHistory`, history.id),
      sanitizeFirestoreData(history)
    );
    await batch.commit();

    void emitBusinessNotificationEvent({
      businessId: delivery.businessId,
      actorUid: actor.uid,
      type: isCompleted
        ? updatedDelivery.collectionPendingReconciliation
          ? 'reconciliation_required'
          : 'handover_completed'
        : 'handover_failed',
      dedupeKey: isCompleted
        ? updatedDelivery.collectionPendingReconciliation
          ? `reconcile_req_${delivery.id}_${updatedDelivery.version}`
          : `handover_ok_${delivery.id}_${updatedDelivery.version}`
        : `handover_fail_${delivery.id}_${updatedDelivery.version}`,
      title: isCompleted
        ? `Handover recorded (${delivery.deliveryNumber})`
        : `Delivery failed (${delivery.deliveryNumber})`,
      body: isCompleted
        ? hasAwaitingVerification
          ? 'Payment is awaiting business verification and reconciliation.'
          : 'Handover confirmed. Ready to review and convert to a sale.'
        : 'Delivery could not be completed. Review details in Deliveries.',
      deliveryId: delivery.id,
      orderId: delivery.orderId || undefined,
      assignedToUid: delivery.assignedToUid,
      entityRef: delivery.deliveryNumber,
      targetScreen: 'delivery_detail',
    });
    return { updatedDelivery, synced: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) {
      handleFirestoreError(error, OperationType.WRITE, `businesses/${delivery.businessId}/deliveries/${delivery.id}`);
      throw error;
    }
    return { updatedDelivery, synced: false };
  }
}

// --- External (Independent) Rider Registry & Privacy-Safe Offer Helpers ---

export async function fetchAvailableExternalRiders(): Promise<ExternalRiderProfile[]> {
  try {
    const q = query(
      collection(db, 'externalRiders'),
      where('verified', '==', true),
      where('availabilityState', '==', 'available'),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as ExternalRiderProfile);
  } catch {
    return [];
  }
}

export async function saveMyExternalRiderProfile(profile: ExternalRiderProfile): Promise<void> {
  if (!profile.uid) throw new Error('Signed-in user required.');
  await setDoc(
    doc(db, 'externalRiders', profile.uid),
    {
      uid: profile.uid,
      displayName: clampString(profile.displayName, LIMITS.NAME_MAX),
      vehicleType: profile.vehicleType,
      serviceAreas: profile.serviceAreas.map((s) => clampString(s, 60)).filter(Boolean).slice(0, 10),
      baseDeliveryFeeMinor: Math.max(0, Math.round(profile.baseDeliveryFeeMinor || 0)),
      availabilityState: profile.availabilityState,
      updatedAt: Date.now(),
    },
    { merge: true }
  );
}

export async function createExternalDeliveryOffer(input: {
  delivery: Delivery;
  businessName: string;
  rider: ExternalRiderProfile;
  deliveryFeeMinor: number;
  advancePaymentVerified: boolean;
  expirySeconds?: number;
  actor: { uid: string; name: string };
}): Promise<{ delivery: Delivery; offer: ExternalDeliveryOffer }> {
  if (!input.rider.verified) {
    throw new Error('Only verified independent riders can receive external delivery offers.');
  }
  assertValidDeliveryTransition(input.delivery, 'offered');
  if (navigator.onLine && input.delivery.orderId) {
    await ensureLinkedOrderExistsInFirestore(input.delivery);
  }
  const now = Date.now();
  const prevAssignee = getRevokedAssigneeOnReassign(input.delivery, input.rider.uid);
  const offer = buildExternalDeliveryOffer({
    delivery: { ...input.delivery, advancePaymentVerified: input.advancePaymentVerified },
    businessName: input.businessName,
    rider: input.rider,
    deliveryFeeMinor: input.deliveryFeeMinor,
    expirySeconds: input.expirySeconds,
    actor: input.actor,
    nowMs: now,
  });

  const updatedDelivery: Delivery = {
    ...input.delivery,
    status: 'offered',
    assignmentMode: 'external_rider',
    riderRelation: 'external_rider',
    assignedToUid: null,
    assignedToName: input.rider.displayName,
    assignedToRole: null,
    externalRiderUid: input.rider.uid,
    externalOfferId: offer.id,
    deliveryFeeMinor: offer.deliveryFeeMinor,
    requiresAdvancePayment: true,
    advancePaymentVerified: input.advancePaymentVerified,
    dispatchBlockedReason: input.advancePaymentVerified
      ? null
      : 'Advance payment directly to the business M-Pesa Till/Paybill must be verified before dispatch.',
    activeDispatchId: null,
    acceptedAt: null,
    startedAt: null,
    updatedAt: now,
    version: (input.delivery.version || 1) + 1,
  };

  if (navigator.onLine) {
    const batch = writeBatch(db);
    if (input.delivery.activeDispatchId) {
      batch.update(doc(db, `businesses/${input.delivery.businessId}/dispatches`, input.delivery.activeDispatchId), {
        status: 'cancelled',
      });
    }
    if (input.delivery.externalOfferId && input.delivery.externalOfferId !== offer.id) {
      batch.set(
        doc(db, 'deliveryOffers', input.delivery.externalOfferId),
        { status: 'cancelled', updatedAt: now, acceptedDestination: null },
        { merge: true }
      );
    }
    batch.set(doc(db, 'deliveryOffers', offer.id), sanitizeFirestoreData(offer));
    batch.set(
      doc(db, `businesses/${input.delivery.businessId}/deliveries`, input.delivery.id),
      sanitizeFirestoreData(updatedDelivery),
      { merge: true }
    );
    const history: DeliveryAssignmentHistory = {
      id: generateId('ah'),
      businessId: input.delivery.businessId,
      deliveryId: input.delivery.id,
      action: 'offered',
      mode: 'external_rider',
      actorUid: input.actor.uid,
      actorName: input.actor.name,
      assigneeUid: input.rider.uid,
      assigneeName: input.rider.displayName,
      reason: `Sent external delivery offer to ${input.rider.displayName}. Fee: ${(offer.deliveryFeeMinor / 100).toFixed(2)}.`,
      timestamp: now,
    };
    batch.set(
      doc(db, `businesses/${input.delivery.businessId}/assignmentHistory`, history.id),
      sanitizeFirestoreData(history)
    );
    await batch.commit();

    void emitBusinessNotificationEvent({
      businessId: input.delivery.businessId,
      actorUid: input.actor.uid,
      type: 'delivery_offered',
      title: `Delivery offer sent (${input.delivery.deliveryNumber})`,
      body: `Offer sent to independent rider ${input.rider.displayName}.`,
      deliveryId: input.delivery.id,
      previousAssignedToUid: prevAssignee,
      targetUids: [input.rider.uid],
      entityRef: input.delivery.deliveryNumber,
    });
  }

  return { delivery: updatedDelivery, offer };
}

export async function respondToExternalOfferAtomic(input: {
  offerId: string;
  rider: { uid: string; name: string };
  decision: 'accept' | 'decline';
}): Promise<{ status: ExternalDeliveryOffer['status']; offer: ExternalDeliveryOffer | null }> {
  if (!navigator.onLine) {
    throw new Error('Responding to a delivery offer requires an active connection.');
  }
  const offerRef = doc(db, 'deliveryOffers', input.offerId);
  const outcome = await runTransaction(db, async (tx) => {
    const snap = await tx.get(offerRef);
    if (!snap.exists()) return { status: 'cancelled' as const, offer: null, emit: null };
    const offer = snap.data() as ExternalDeliveryOffer;
    if (offer.externalRiderUid !== input.rider.uid) {
      throw new Error('This offer is not addressed to your account.');
    }
    const now = Date.now();
    if (offer.status === 'offered' && now > offer.expiresAt) {
      tx.update(offerRef, { status: 'expired', respondedAt: now, updatedAt: now });
      return {
        status: 'expired' as const,
        offer: { ...offer, status: 'expired' as const, respondedAt: now, updatedAt: now },
        emit: null,
      };
    }
    if (offer.status !== 'offered') {
      return { status: offer.status, offer, emit: null };
    }

    const delRef = doc(db, `businesses/${offer.businessId}/deliveries`, offer.deliveryId);
    if (input.decision === 'decline') {
      const updatedOffer: ExternalDeliveryOffer = {
        ...offer,
        status: 'declined',
        respondedAt: now,
        updatedAt: now,
        acceptedDestination: null,
      };
      tx.update(offerRef, { status: 'declined', respondedAt: now, updatedAt: now });
      tx.update(delRef, {
        status: 'unassigned',
        externalRiderUid: null,
        externalOfferId: null,
        updatedAt: now,
      });
      return {
        status: 'declined' as const,
        offer: updatedOffer,
        emit: 'declined' as const,
      };
    }

    const delSnap = await tx.get(delRef);
    const delData = delSnap.exists() ? (delSnap.data() as Delivery) : null;
    const acceptedDestination = delData ? buildAcceptedExternalDestination(delData) : null;
    const updatedOffer: ExternalDeliveryOffer = {
      ...offer,
      status: 'accepted',
      respondedAt: now,
      updatedAt: now,
      acceptedDestination,
    };
    tx.update(offerRef, {
      status: 'accepted',
      respondedAt: now,
      updatedAt: now,
      acceptedDestination,
    });
    if (delData && delData.externalOfferId === offer.id) {
      tx.update(delRef, {
        status: 'accepted',
        assignedToUid: input.rider.uid,
        assignedToName: input.rider.name,
        acceptedAt: now,
        updatedAt: now,
        version: (delData.version || 1) + 1,
      });
    }
    return {
      status: 'accepted' as const,
      offer: updatedOffer,
      emit: 'accepted' as const,
    };
  });

  // Emit push event strictly AFTER transaction commits so rollbacks/retries never emit phantoms
  if (outcome.offer && outcome.emit === 'declined') {
    void emitBusinessNotificationEvent({
      businessId: outcome.offer.businessId,
      actorUid: input.rider.uid,
      type: 'delivery_declined',
      dedupeKey: `ext_decline_${outcome.offer.id}`,
      title: `External offer declined (${outcome.offer.deliveryNumber})`,
      body: `${input.rider.name} declined. Choose another delivery person.`,
      deliveryId: outcome.offer.deliveryId,
      entityRef: outcome.offer.deliveryNumber,
    });
  } else if (outcome.offer && outcome.emit === 'accepted') {
    void emitBusinessNotificationEvent({
      businessId: outcome.offer.businessId,
      actorUid: input.rider.uid,
      type: 'delivery_accepted',
      dedupeKey: `ext_accept_${outcome.offer.id}`,
      title: `External rider accepted ${outcome.offer.deliveryNumber}`,
      body: `${input.rider.name} accepted your delivery offer.`,
      deliveryId: outcome.offer.deliveryId,
      assignedToUid: input.rider.uid,
      entityRef: outcome.offer.deliveryNumber,
    });
  }

  return { status: outcome.status, offer: outcome.offer };
}

export async function fetchDeliveryCollectionsForBusiness(
  businessId: string
): Promise<DeliveryCollectionRecord[]> {
  const snap = await getDocs(collection(db, `businesses/${businessId}/deliveryCollections`));
  return snap.docs.map((d) => d.data() as DeliveryCollectionRecord);
}

export async function fetchDeliveryAssignmentHistory(
  businessId: string,
  deliveryId: string
): Promise<DeliveryAssignmentHistory[]> {
  const q = query(
    collection(db, `businesses/${businessId}/assignmentHistory`),
    where('deliveryId', '==', deliveryId)
  );
  const snap = await getDocs(q);
  return snap.docs
    .map((d) => d.data() as DeliveryAssignmentHistory)
    .sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Atomic Owner/Staff transaction that synchronizes a completed delivery + its append-only
 * deliveryCollections into its linked Order, converts the fulfilled Order into a SINGLE Sale,
 * adjusts Customer balance ONLY for newly applied payments (never for conversion!),
 * and optionally deducts inventory idempotently.
 */
export async function reconcileDeliveryToOrderAndSaleAtomic(input: {
  businessId: string;
  delivery: Delivery;
  collections: DeliveryCollectionRecord[];
  actor: { uid: string; name: string };
  localOrderCandidate?: Order | null;
  deductInventory?: boolean;
  products?: Product[];
  existingMovements?: InventoryMovement[];
}): Promise<{
  order: Order;
  sale: Sale;
  delivery: Delivery;
  customerBalanceDeltaMinor: number;
  serverCustomerBalanceDeltaMinor: number;
  serverCustomerVersion: number | null;
  inventoryMovements: InventoryMovement[];
  updatedProducts: Product[];
  alreadyConverted: boolean;
  orderRecoveredFromLocal: boolean;
}> {
  if (!input.delivery.orderId) {
    throw new Error('This delivery is not linked to an order.');
  }
  const orderId = input.delivery.orderId;
  const { businessId, delivery, actor } = input;
  const orderRef = doc(db, `businesses/${businessId}/orders`, orderId);
  const delRef = doc(db, `businesses/${businessId}/deliveries`, delivery.id);
  const saleId = getDeterministicSaleIdForOrder(orderId);
  const saleRef = doc(db, `businesses/${businessId}/sales`, saleId);
  const custRef = doc(db, `businesses/${businessId}/customers`, delivery.customerId);

  const sanitizeForWrite = (raw: unknown): Record<string, unknown> =>
    sanitizeFirestoreData(raw) as Record<string, unknown>;

  // Strictly validate localOrderCandidate before we ever restore or merge payments from it.
  const validLocalOrder =
    input.localOrderCandidate &&
    validateOrderMatchesDelivery({
      order: input.localOrderCandidate,
      delivery,
      businessId,
    }).ok
      ? input.localOrderCandidate
      : null;

  // Pre-check whether the linked order exists in Firestore; if missing, safely recover
  // the strictly verified local IndexedDB order before running fulfilment & conversion.
  let orderRecoveredFromLocal = false;
  const preOrderSnap = await getDoc(orderRef);
  if (!preOrderSnap.exists()) {
    if (!input.localOrderCandidate) {
      throw new Error(buildUnrecoverableOrderErrorMessage(orderId, delivery.deliveryNumber));
    }
    const validation = validateOrderMatchesDelivery({
      order: input.localOrderCandidate,
      delivery,
      businessId,
    });
    if (!validation.ok) {
      throw new Error(validation.message);
    }
    const restoredOrder: Order = {
      ...input.localOrderCandidate,
      deliveryRequired: true,
      deliveryId: input.localOrderCandidate.deliveryId || delivery.id,
      updatedAt: input.localOrderCandidate.updatedAt || Date.now(),
      version: Math.max(1, input.localOrderCandidate.version || 1),
    };
    try {
      await setDoc(
        orderRef,
        {
          ...sanitizeForWrite(restoredOrder),
          serverSyncedAt: serverTimestamp(),
        },
        { merge: true }
      );
      orderRecoveredFromLocal = true;
    } catch (restoreErr) {
      const code =
        restoreErr && typeof restoreErr === 'object' && 'code' in restoreErr
          ? String((restoreErr as { code?: unknown }).code || '')
          : '';
      if (code.includes('permission')) {
        throw new Error(
          `Linked order ${orderId} is on this device, but you need Owner or Orders permission to restore it to the cloud before reconciling. Your delivery record is preserved.`
        );
      }
      throw new Error(
        `Linked order ${orderId} was found locally but could not be restored to the cloud (${
          restoreErr instanceof Error ? restoreErr.message : 'network error'
        }). Your delivery record is preserved — please retry when online.`
      );
    }
  }

  // Track cumulative server customer balance delta across Phase 1 & Phase 2, and separate
  // local customer balance delta (only collection records NOT already in localOrderCandidate).
  let totalServerCustomerDelta = 0;
  let totalLocalCustomerDelta = 0;
  let latestServerCustomerVersion: number | null = null;
  const localKnownPaymentIds = new Set(
    (validLocalOrder?.paymentHistory || []).map((p) => p.id).filter(Boolean)
  );
  const localCollectionsDelta = (
    orderTotalMinor: number,
    baseLocalPayments: Order['paymentHistory'],
    baseLocalPaid: number
  ) =>
    mergePaymentRecordsIdempotent({
      totalMinor: orderTotalMinor,
      basePayments: baseLocalPayments || [],
      baseAmountPaidMinor: baseLocalPaid || 0,
      candidatePayments: input.collections
        .filter((c) => c.amountMinor > 0 && !localKnownPaymentIds.has(c.id))
        .map((c) => deliveryCollectionToPaymentRecord(c, saleId)),
    }).customerBalanceDeltaMinor;

  // Phase 1: Validate successful handover, merge any unapplied payments idempotently,
  // and explicitly persist + commit the order's `fulfilled` state BEFORE converting to a sale.
  const preCheckResult = await runTransaction(db, async (tx) => {
    const [orderSnap, delSnap, saleSnap, custSnap] = await Promise.all([
      tx.get(orderRef),
      tx.get(delRef),
      tx.get(saleRef),
      tx.get(custRef),
    ]);

    if (!orderSnap.exists()) {
      throw new Error(buildUnrecoverableOrderErrorMessage(orderId, delivery.deliveryNumber));
    }
    const serverOrder = orderSnap.data() as Order;
    const rawServerDel = delSnap.exists() ? (delSnap.data() as Delivery) : null;
    const effectiveDelivery = mergeDeliveryStateForReconciliation(rawServerDel, delivery) || delivery;
    const serverValidation = validateOrderMatchesDelivery({
      order: serverOrder,
      delivery: effectiveDelivery,
      businessId,
    });
    if (!serverValidation.ok) {
      throw new Error(serverValidation.message);
    }

    const rawExistingSale = saleSnap.exists() ? (saleSnap.data() as Sale) : null;
    const existingSale =
      rawExistingSale &&
      rawExistingSale.businessId === businessId &&
      rawExistingSale.orderId === serverOrder.id
        ? rawExistingSale
        : null;

    // If a deterministic Sale already exists, skip Phase 1 and let Phase 2 finalize idempotently.
    if (existingSale) {
      return { phase1Committed: false, serverCustomerDelta: 0, serverCustomerVersion: null };
    }

    if (!isSuccessfulDeliveryHandover(effectiveDelivery)) {
      const outcomeNote =
        effectiveDelivery.deliveryOutcome && effectiveDelivery.deliveryOutcome !== 'completed'
          ? ` (outcome: ${effectiveDelivery.deliveryOutcome.replace(/_/g, ' ')})`
          : ` (delivery status: ${effectiveDelivery.status.replace(/_/g, ' ')})`;
      throw new Error(
        `Order ${serverOrder.orderNumber} cannot be fulfilled because delivery ${effectiveDelivery.deliveryNumber} has not been successfully handed over${outcomeNote}.`
      );
    }

    const needsFulfilWrite = serverOrder.status !== 'fulfilled';
    const candidatePayments = [
      ...(validLocalOrder?.paymentHistory || []),
      ...input.collections
        .filter((c) => c.amountMinor > 0)
        .map((c) => deliveryCollectionToPaymentRecord(c, saleId)),
    ];
    const mergedPay = mergePaymentRecordsIdempotent({
      totalMinor: serverOrder.totalMinor,
      basePayments: serverOrder.paymentHistory || [],
      baseAmountPaidMinor: serverOrder.amountPaidMinor || 0,
      candidatePayments,
    });

    if (!needsFulfilWrite && mergedPay.appliedCount === 0 && rawServerDel?.status === effectiveDelivery.status) {
      return { phase1Committed: false, serverCustomerDelta: 0, serverCustomerVersion: null };
    }

    const now = Date.now();
    const orderWithPayments: Order = {
      ...serverOrder,
      deliveryRequired: true,
      deliveryId: serverOrder.deliveryId || effectiveDelivery.id,
      paymentHistory: mergedPay.paymentHistory,
      amountPaidMinor: mergedPay.amountPaidMinor,
      paymentStatus: mergedPay.paymentStatus,
      updatedAt: now,
      version: (serverOrder.version || 1) + 1,
    };
    const { order: fulfilledOrder } = fulfilOrderBeforeSaleConversion({
      order: orderWithPayments,
      delivery: effectiveDelivery,
      actorUid: actor.uid,
      actorName: actor.name,
      nowMs: now,
    });

    tx.set(orderRef, sanitizeForWrite(fulfilledOrder), { merge: true });
    tx.set(
      delRef,
      sanitizeForWrite({
        ...effectiveDelivery,
        orderNumber: fulfilledOrder.orderNumber,
        orderTotalMinor: fulfilledOrder.totalMinor,
        orderAmountPaidMinor: mergedPay.amountPaidMinor,
        amountToCollectMinor: Math.max(0, fulfilledOrder.totalMinor - mergedPay.amountPaidMinor),
        updatedAt: now,
        version: (rawServerDel?.version || effectiveDelivery.version || 1) + 1,
      }),
      { merge: true }
    );

    let nextCustVersion: number | null = null;
    if (mergedPay.customerBalanceDeltaMinor !== 0 && custSnap.exists()) {
      const cust = custSnap.data() as { outstandingBalanceMinor: number; version?: number };
      nextCustVersion = (cust.version || 1) + 1;
      tx.update(custRef, {
        outstandingBalanceMinor: Math.max(
          0,
          (cust.outstandingBalanceMinor || 0) + mergedPay.customerBalanceDeltaMinor
        ),
        updatedAt: now,
        version: nextCustVersion,
      });
    }

    return {
      phase1Committed: true,
      serverCustomerDelta: mergedPay.customerBalanceDeltaMinor,
      serverCustomerVersion: nextCustVersion,
    };
  });

  totalServerCustomerDelta += preCheckResult.serverCustomerDelta;
  if (preCheckResult.serverCustomerVersion !== null) {
    latestServerCustomerVersion = preCheckResult.serverCustomerVersion;
  }

  // Phase 2: Confirm fulfilled state is committed in Firestore, then atomically convert
  // the fulfilled order into a single deterministic Sale with idempotent inventory deduction.
  const txResult = await runTransaction(db, async (tx) => {
    const [orderSnap, delSnap, saleSnap, custSnap] = await Promise.all([
      tx.get(orderRef),
      tx.get(delRef),
      tx.get(saleRef),
      tx.get(custRef),
    ]);

    if (!orderSnap.exists()) {
      throw new Error(buildUnrecoverableOrderErrorMessage(orderId, delivery.deliveryNumber));
    }
    const serverOrder = orderSnap.data() as Order;
    const rawServerDel = delSnap.exists() ? (delSnap.data() as Delivery) : null;
    const effectiveDelivery = mergeDeliveryStateForReconciliation(rawServerDel, delivery) || delivery;
    const serverValidation = validateOrderMatchesDelivery({
      order: serverOrder,
      delivery: effectiveDelivery,
      businessId,
    });
    if (!serverValidation.ok) {
      throw new Error(serverValidation.message);
    }

    const rawExistingSale = saleSnap.exists() ? (saleSnap.data() as Sale) : null;
    const existingSale =
      rawExistingSale &&
      rawExistingSale.businessId === businessId &&
      rawExistingSale.orderId === serverOrder.id
        ? rawExistingSale
        : null;
    const now = Date.now();

    // Check deterministic inventory movement docs inside the transaction so concurrent devices
    // can never deduct stock twice even if local `existingMovements` is stale.
    const existingMovementDocs: InventoryMovement[] = [...(input.existingMovements || [])];
    if (!existingSale && input.deductInventory && !serverOrder.inventoryDeducted) {
      const mvRefs = serverOrder.items
        .filter((item) => Boolean(item.productId) && item.quantity > 0)
        .map((item) =>
          doc(
            db,
            `businesses/${businessId}/inventoryMovements`,
            getDeterministicConversionMovementId(serverOrder.id, item.id)
          )
        );
      if (mvRefs.length > 0) {
        const mvSnaps = await Promise.all(mvRefs.map((ref) => tx.get(ref)));
        for (const snap of mvSnaps) {
          if (snap.exists()) {
            existingMovementDocs.push(snap.data() as InventoryMovement);
          }
        }
      }
    }

    // 1. Merge any remaining unapplied payments idempotently (collections + verified local order)
    const candidatePayments = [
      ...(validLocalOrder?.paymentHistory || []),
      ...input.collections
        .filter((c) => c.amountMinor > 0)
        .map((c) => deliveryCollectionToPaymentRecord(c, existingSale?.id || saleId)),
    ];
    const basePayments = existingSale?.paymentHistory || serverOrder.paymentHistory || [];
    const basePaid = existingSale?.amountPaidMinor ?? serverOrder.amountPaidMinor ?? 0;
    const mergedPay = mergePaymentRecordsIdempotent({
      totalMinor: serverOrder.totalMinor,
      basePayments,
      baseAmountPaidMinor: basePaid,
      candidatePayments,
    });

    const localDelta = localCollectionsDelta(
      serverOrder.totalMinor,
      validLocalOrder?.paymentHistory || basePayments,
      validLocalOrder?.amountPaidMinor ?? basePaid
    );

    const orderWithPayments: Order = {
      ...serverOrder,
      deliveryRequired: true,
      deliveryId: serverOrder.deliveryId || effectiveDelivery.id,
      // If a deterministic Sale already exists from an interrupted prior attempt, attach its link
      // so buildConvertedSaleFromOrder returns alreadyConverted: true without creating a duplicate.
      saleId: serverOrder.saleId || existingSale?.id || null,
      saleNumber: serverOrder.saleNumber || existingSale?.saleNumber || null,
      paymentHistory: mergedPay.paymentHistory,
      amountPaidMinor: mergedPay.amountPaidMinor,
      paymentStatus: mergedPay.paymentStatus,
      deliveryCompletedAt: effectiveDelivery.completedAt || effectiveDelivery.handoverConfirmedAt || now,
    };

    // 2. Convert strictly fulfilled order -> single Sale (markFulfilledNow is FALSE so fulfilment
    //    check is genuinely enforced — Phase 1 must have committed `status: 'fulfilled'`).
    const conversion = buildConvertedSaleFromOrder({
      order: orderWithPayments,
      existingSale,
      delivery: effectiveDelivery,
      actorUid: actor.uid,
      actorName: actor.name,
      products: input.products,
      existingMovements: existingMovementDocs,
      deductInventory: input.deductInventory,
      markFulfilledNow: false,
      nowMs: now,
    });

    // If sale already existed, make sure any newly applied delivery collection payments are synced onto it
    const finalSale: Sale = conversion.alreadyConverted
      ? {
          ...conversion.sale,
          paymentHistory: mergedPay.paymentHistory,
          amountPaidMinor: mergedPay.amountPaidMinor,
          paymentStatus: mergedPay.paymentStatus || conversion.sale.paymentStatus,
          deliveryId: conversion.sale.deliveryId || effectiveDelivery.id,
          updatedAt: mergedPay.customerBalanceDeltaMinor !== 0 ? now : conversion.sale.updatedAt,
          version:
            mergedPay.customerBalanceDeltaMinor !== 0
              ? (conversion.sale.version || 1) + 1
              : conversion.sale.version,
        }
      : conversion.sale;

    const finalOrder: Order = {
      ...conversion.order,
      deliveryRequired: true,
      deliveryId: conversion.order.deliveryId || effectiveDelivery.id,
      saleId: finalSale.id,
      saleNumber: finalSale.saleNumber,
      paymentHistory: mergedPay.paymentHistory,
      amountPaidMinor: mergedPay.amountPaidMinor,
      paymentStatus: mergedPay.paymentStatus,
      updatedAt: now,
    };

    const finalDelivery: Delivery = {
      ...effectiveDelivery,
      orderNumber: finalOrder.orderNumber,
      orderTotalMinor: finalOrder.totalMinor,
      orderAmountPaidMinor: mergedPay.amountPaidMinor,
      amountToCollectMinor: Math.max(0, finalOrder.totalMinor - mergedPay.amountPaidMinor),
      collectionPendingReconciliation: false,
      reconciledAt: now,
      reconciledSaleId: finalSale.id,
      reconciliationError: null,
      updatedAt: now,
      version: (rawServerDel?.version || effectiveDelivery.version || 1) + 1,
    };

    // 3. Persist writes atomically
    tx.set(orderRef, sanitizeForWrite(finalOrder), { merge: true });
    tx.set(saleRef, sanitizeForWrite(finalSale), { merge: true });
    tx.set(delRef, sanitizeForWrite(finalDelivery), { merge: true });

    let nextCustVersion: number | null = null;
    if (mergedPay.customerBalanceDeltaMinor !== 0 && custSnap.exists()) {
      const cust = custSnap.data() as { outstandingBalanceMinor: number; version?: number };
      nextCustVersion = (cust.version || 1) + 1;
      tx.update(custRef, {
        outstandingBalanceMinor: Math.max(
          0,
          (cust.outstandingBalanceMinor || 0) + mergedPay.customerBalanceDeltaMinor
        ),
        updatedAt: now,
        version: nextCustVersion,
      });
    }

    for (const mv of conversion.inventoryMovements) {
      tx.set(doc(db, `businesses/${businessId}/inventoryMovements`, mv.id), sanitizeForWrite(mv));
    }
    for (const prod of conversion.updatedProducts) {
      tx.set(doc(db, `businesses/${businessId}/products`, prod.id), sanitizeForWrite(prod), { merge: true });
    }

    return {
      order: finalOrder,
      sale: finalSale,
      delivery: finalDelivery,
      serverCustomerBalanceDeltaMinor: mergedPay.customerBalanceDeltaMinor,
      localCustomerBalanceDeltaMinor: localDelta,
      serverCustomerVersion: nextCustVersion,
      inventoryMovements: conversion.inventoryMovements,
      updatedProducts: conversion.updatedProducts,
      alreadyConverted: conversion.alreadyConverted,
    };
  });

  totalServerCustomerDelta += txResult.serverCustomerBalanceDeltaMinor;
  totalLocalCustomerDelta += txResult.localCustomerBalanceDeltaMinor;
  if (txResult.serverCustomerVersion !== null) {
    latestServerCustomerVersion = txResult.serverCustomerVersion;
  }

  return {
    order: txResult.order,
    sale: txResult.sale,
    delivery: txResult.delivery,
    customerBalanceDeltaMinor: totalLocalCustomerDelta,
    serverCustomerBalanceDeltaMinor: totalServerCustomerDelta,
    serverCustomerVersion: latestServerCustomerVersion,
    inventoryMovements: txResult.inventoryMovements,
    updatedProducts: txResult.updatedProducts,
    alreadyConverted: txResult.alreadyConverted,
    orderRecoveredFromLocal,
  };
}

// --- Push Notification Device Tokens, Preferences & Event Emission ---

export async function registerDevicePushToken(
  uid: string,
  input: {
    deviceId: string;
    token: string;
    platform: 'android' | 'web';
    businessIds: string[];
    appVersion?: string;
  }
): Promise<{ ok: boolean; registeredAt?: number; error?: string }> {
  if (!uid || !input.deviceId || !input.token || input.token.trim().length < 10) {
    return { ok: false, error: 'invalid_token_or_user' };
  }
  const now = Date.now();
  const ref = doc(db, `users/${uid}/devices`, input.deviceId);
  const safeBizIds = Array.from(new Set(input.businessIds.filter(Boolean))).slice(0, 50);
  try {
    await setDoc(
      ref,
      {
        deviceId: input.deviceId,
        uid,
        token: input.token.trim().slice(0, 4096),
        platform: input.platform,
        businessIds: safeBizIds,
        appVersion: (input.appVersion || '3.0.0').slice(0, 32),
        active: true,
        createdAt: now,
        updatedAt: now,
        lastRefreshedAt: now,
      },
      { merge: true }
    );
    return { ok: true, registeredAt: now };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Non-fatal: push registration must never break core offline/cloud workflow
    console.warn('Push token registration skipped:', msg);
    return { ok: false, error: msg.slice(0, 140) };
  }
}

export async function deactivateDevicePushToken(
  uid: string,
  deviceId: string
): Promise<boolean> {
  if (!uid || !deviceId) return false;
  const ref = doc(db, `users/${uid}/devices`, deviceId);
  try {
    await updateDoc(ref, {
      active: false,
      updatedAt: Date.now(),
    });
    return true;
  } catch {
    // Non-fatal if document does not exist or device is offline
    return false;
  }
}

export interface ServerNotificationStatusSummary {
  lastEventType?: string;
  lastEventAt?: number;
  lastDispatchAttemptAt?: number;
  lastDispatchStatus?: string;
  lastFcmAcceptedCount?: number;
  lastFailureCode?: string | null;
  lastFailureMessage?: string | null;
  updatedAt?: number;
}

export async function fetchUserNotificationStatus(
  uid: string
): Promise<ServerNotificationStatusSummary | null> {
  if (!uid) return null;
  try {
    const snap = await getDoc(doc(db, `users/${uid}/notificationStatus`, 'current'));
    return snap.exists() ? (snap.data() as ServerNotificationStatusSummary) : null;
  } catch {
    return null;
  }
}

export async function fetchUserDeviceRegistrationState(
  uid: string,
  deviceId: string
): Promise<{ active: boolean; updatedAt: number; platform: 'android' | 'web' | null } | null> {
  if (!uid || !deviceId) return null;
  try {
    const snap = await getDoc(doc(db, `users/${uid}/devices`, deviceId));
    if (!snap.exists()) return null;
    const d = snap.data() as { active?: boolean; updatedAt?: number; platform?: 'android' | 'web' };
    return {
      active: d.active === true,
      updatedAt: typeof d.updatedAt === 'number' ? d.updatedAt : 0,
      platform: d.platform === 'android' || d.platform === 'web' ? d.platform : null,
    };
  } catch {
    return null;
  }
}

export interface ServerTestPushResult {
  ok: boolean;
  status: 'accepted_by_fcm' | 'rejected' | 'no_active_tokens' | 'unavailable';
  acceptedCount: number;
  rejectedCount: number;
  errorCode: string | null;
  message: string;
  attemptedAt: number;
}

/**
 * Calls the real backend Cloud Function `sendTestPushNotification` which validates
 * the authenticated user and active Android device token, then dispatches through FCM.
 * Never falls back to or simulates a local notification.
 */
export async function requestServerTestPushNotification(input: {
  deviceId?: string;
  businessId?: string;
}): Promise<ServerTestPushResult> {
  try {
    const callable = httpsCallable<
      { deviceId?: string; businessId?: string },
      ServerTestPushResult
    >(functions, 'sendTestPushNotification');
    const res = await callable(input);
    return res.data;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code || 'functions_error')
        : 'functions_error';
    return {
      ok: false,
      status: 'unavailable',
      acceptedCount: 0,
      rejectedCount: 0,
      errorCode: code,
      message:
        code.includes('not-found') || code.includes('internal') || code.includes('unavailable')
          ? `Server test endpoint is not reachable or not deployed yet (${code}). Deploy the Cloud Functions backend for your Firebase project and ensure firebase.json + google-services.json are configured.`
          : msg.slice(0, 200),
      attemptedAt: Date.now(),
    };
  }
}

export async function saveUserNotificationPreferences(
  uid: string,
  prefs: {
    new_orders: boolean;
    delivery_assignments: boolean;
    delivery_progress: boolean;
    arrival_alerts: boolean;
    payment_updates: boolean;
    reconciliation_updates: boolean;
    business_activity: boolean;
    low_stock_alerts: boolean;
    soundEnabled: boolean;
    vibrationEnabled: boolean;
    updatedAt: number;
  }
): Promise<void> {
  if (!uid) return;
  const ref = doc(db, `users/${uid}/preferences`, 'notifications');
  try {
    await setDoc(
      ref,
      {
        new_orders: prefs.new_orders !== false,
        delivery_assignments: prefs.delivery_assignments !== false,
        delivery_progress: prefs.delivery_progress !== false,
        arrival_alerts: prefs.arrival_alerts !== false,
        payment_updates: prefs.payment_updates !== false,
        reconciliation_updates: prefs.reconciliation_updates !== false,
        business_activity: prefs.business_activity !== false,
        low_stock_alerts: prefs.low_stock_alerts !== false,
        soundEnabled: prefs.soundEnabled !== false,
        vibrationEnabled: prefs.vibrationEnabled !== false,
        updatedAt: prefs.updatedAt || Date.now(),
      },
      { merge: true }
    );
  } catch {
    // Non-fatal: local preferences stay authoritative when offline
  }
}

export async function emitBusinessNotificationEvent(input: {
  businessId: string;
  actorUid: string;
  type: OperationalNotification['type'];
  title: string;
  body: string;
  dedupeKey?: string;
  targetUids?: string[];
  assignedToUid?: string | null;
  previousAssignedToUid?: string | null;
  deliveryId?: string;
  dispatchId?: string;
  orderId?: string;
  saleId?: string;
  productId?: string;
  entityRef?: string;
  targetScreen?: OperationalNotification['targetScreen'];
}): Promise<void> {
  if (!input.businessId || !input.actorUid) return;
  const now = Date.now();
  const safeEventId = (input.dedupeKey || generateId('nev'))
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 120);
  const ref = doc(db, `businesses/${input.businessId}/notificationEvents`, safeEventId);
  try {
    await setDoc(ref, {
      id: safeEventId,
      businessId: input.businessId,
      actorUid: input.actorUid,
      type: input.type,
      dedupeKey: input.dedupeKey || safeEventId,
      title: clampString(input.title, 120),
      body: clampString(input.body, 300),
      ...(input.targetUids && input.targetUids.length > 0
        ? { targetUids: input.targetUids.slice(0, 100) }
        : {}),
      ...(input.assignedToUid !== undefined ? { assignedToUid: input.assignedToUid } : {}),
      ...(input.previousAssignedToUid !== undefined
        ? { previousAssignedToUid: input.previousAssignedToUid }
        : {}),
      ...(input.deliveryId ? { deliveryId: input.deliveryId } : {}),
      ...(input.dispatchId ? { dispatchId: input.dispatchId } : {}),
      ...(input.orderId ? { orderId: input.orderId } : {}),
      ...(input.saleId ? { saleId: input.saleId } : {}),
      ...(input.productId ? { productId: input.productId } : {}),
      ...(input.entityRef ? { entityRef: clampString(input.entityRef, 40) } : {}),
      ...(input.targetScreen ? { targetScreen: input.targetScreen } : {}),
      createdAt: now,
    });
  } catch {
    // Non-fatal: operational records must succeed even when push event emission is deferred/offline
  }
}


