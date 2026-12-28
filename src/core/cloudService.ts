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
import { db, handleFirestoreError, OperationType } from './firebase';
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
  type DeliveryDispatch,
  type DispatchAuditEvent,
  type InvitationAuditEvent,
  type InvitationPreview,
  type OperationalNotification,
  type RiderAvailability,
  type RiderAvailabilityState,
  type StaffPermissions,
  type UserProfile,
} from './types';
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

export async function assignDeliveryOwnerSelf(
  delivery: Delivery,
  owner: { uid: string; name: string }
): Promise<Delivery> {
  const now = Date.now();
  const updated: Delivery = {
    ...delivery,
    status: 'accepted',
    assignmentMode: 'owner_self',
    assignedToUid: owner.uid,
    assignedToName: owner.name,
    assignedToRole: 'owner',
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
    // Release any previous rider or open broadcast dispatch when reassigning
    if (delivery.activeDispatchId) {
      batch.update(doc(db, `businesses/${delivery.businessId}/dispatches`, delivery.activeDispatchId), {
        status: 'cancelled',
      });
    }
    if (delivery.assignedToRole === 'rider' && delivery.assignedToUid && delivery.assignedToUid !== owner.uid) {
      batch.set(
        doc(db, `businesses/${delivery.businessId}/riderAvailability`, delivery.assignedToUid),
        { activeDeliveryId: null, state: 'available', updatedAt: now },
        { merge: true }
      );
    }
    batch.set(doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id), updated, { merge: true });
    batch.set(doc(db, `businesses/${delivery.businessId}/assignmentHistory`, history.id), history);
    batch.set(doc(db, `businesses/${delivery.businessId}/auditEvents`, audit.id), audit);
    await batch.commit();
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
  isReassign = false
): Promise<Delivery> {
  const now = Date.now();
  const deliveryRef = doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id);
  const memberRef = doc(db, `businesses/${delivery.businessId}/members`, rider.uid);
  const availRef = doc(db, `businesses/${delivery.businessId}/riderAvailability`, rider.uid);

  try {
    return await runTransaction(db, async (tx) => {
      const mSnap = await tx.get(memberRef);
      if (!mSnap.exists()) throw new Error('Selected rider does not belong to this business.');
      const member = mSnap.data() as BusinessMembership;
      const canRide =
        member.role === 'rider' || (member.role === 'staff' && Boolean(member.hasRiderAccess));
      if (member.status !== 'active' || member.removedAt || !canRide) {
        throw new Error('Selected rider is inactive or lacks Rider permissions.');
      }
      const aSnap = await tx.get(availRef);
      const avail = aSnap.exists() ? (aSnap.data() as RiderAvailability) : undefined;
      if (avail?.activeDeliveryId && avail.activeDeliveryId !== delivery.id) {
        throw new Error(`${rider.name} already has an active delivery.`);
      }

      // Close any open broadcast dispatch and release previous rider if different
      if (delivery.activeDispatchId) {
        tx.update(doc(db, `businesses/${delivery.businessId}/dispatches`, delivery.activeDispatchId), {
          status: 'cancelled',
        });
      }
      if (delivery.assignedToRole === 'rider' && delivery.assignedToUid && delivery.assignedToUid !== rider.uid) {
        tx.set(
          doc(db, `businesses/${delivery.businessId}/riderAvailability`, delivery.assignedToUid),
          { activeDeliveryId: null, state: 'available', updatedAt: now },
          { merge: true }
        );
      }

      const updated: Delivery = {
        ...delivery,
        status: 'assigned',
        assignmentMode: 'specific_rider',
        assignedToUid: rider.uid,
        assignedToName: rider.name,
        assignedToRole: 'rider',
        activeDispatchId: null,
        acceptedAt: null,
        startedAt: null,
        updatedAt: now,
        version: (delivery.version || 1) + 1,
      };
      tx.set(deliveryRef, updated, { merge: true });
      tx.set(availRef, { state: 'busy', activeDeliveryId: delivery.id, updatedAt: now }, { merge: true });

      const history: DeliveryAssignmentHistory = {
        id: generateId('ah'),
        businessId: delivery.businessId,
        deliveryId: delivery.id,
        action: isReassign ? 'reassigned' : 'assigned',
        mode: 'specific_rider',
        actorUid: actor.uid,
        actorName: actor.name,
        assigneeUid: rider.uid,
        assigneeName: rider.name,
        reason: isReassign ? 'Reassigned directly to rider.' : 'Assigned directly to rider.',
        timestamp: now,
      };
      tx.set(doc(db, `businesses/${delivery.businessId}/assignmentHistory`, history.id), history);

      const notif: OperationalNotification = {
        id: generateId('ntf'),
        businessId: delivery.businessId,
        targetUid: rider.uid,
        type: isReassign ? 'delivery_reassigned' : 'delivery_assigned',
        title: `Delivery ${delivery.deliveryNumber} assigned`,
        body: `Customer: ${delivery.customerName}`,
        deliveryId: delivery.id,
        read: false,
        createdAt: now,
      };
      tx.set(doc(db, `businesses/${delivery.businessId}/notifications`, notif.id), notif);

      return updated;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${delivery.businessId}/deliveries/${delivery.id}`);
    throw error;
  }
}

export async function broadcastAutomaticDispatch(
  delivery: Delivery,
  eligibleRiders: BusinessMembership[],
  expirySeconds: number,
  actor: { uid: string; name: string }
): Promise<{ dispatch: DeliveryDispatch; delivery: Delivery }> {
  if (eligibleRiders.length === 0) {
    throw new Error('No eligible riders are currently Available with recent presence.');
  }
  const now = Date.now();
  const clampedExpiry = Math.max(
    LIMITS.DISPATCH_EXPIRY_MIN,
    Math.min(LIMITS.DISPATCH_EXPIRY_MAX, Math.round(expirySeconds))
  );
  const dispatchId = generateId('dsp');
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
    expiresAt: now + clampedExpiry * 1000,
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
    batch.set(doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id), updatedDelivery, { merge: true });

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
    return await runTransaction(db, async (tx) => {
      const [dspSnap, memSnap, availSnap] = await Promise.all([
        tx.get(dispatchRef),
        tx.get(memberRef),
        tx.get(availRef),
      ]);

      if (!dspSnap.exists()) return { outcome: 'ineligible', reason: 'Dispatch no longer exists.' };
      const dsp = dspSnap.data() as DeliveryDispatch;

      // Idempotent repeat acceptance by the winning rider
      if (dsp.status === 'accepted' && dsp.winnerUid === rider.uid) {
        return { outcome: 'already_won', deliveryNumber: dsp.deliveryNumber };
      }
      if (dsp.status === 'accepted') {
        return { outcome: 'already_assigned', winnerName: dsp.winnerName || 'another rider' };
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
        return { outcome: 'expired' };
      }
      if (dsp.status !== 'open') {
        return { outcome: 'ineligible', reason: `Dispatch is ${dsp.status}.` };
      }
      if (!memSnap.exists()) return { outcome: 'ineligible', reason: 'Membership not found.' };
      const member = memSnap.data() as BusinessMembership;
      if (member.status !== 'active' || member.role !== 'rider') {
        return { outcome: 'ineligible', reason: 'Rider account is inactive or unauthorized.' };
      }
      if (!dsp.recipientUids.includes(rider.uid)) {
        return { outcome: 'ineligible', reason: 'You are not an eligible recipient for this dispatch.' };
      }
      if (dsp.declinedUids.includes(rider.uid)) {
        return { outcome: 'ineligible', reason: 'You already declined this request.' };
      }
      const avail = availSnap.exists() ? (availSnap.data() as RiderAvailability) : undefined;
      if (avail?.activeDeliveryId && avail.activeDeliveryId !== dsp.deliveryId) {
        return { outcome: 'ineligible', reason: 'You already have an active delivery.' };
      }

      const delRef = doc(db, `businesses/${businessId}/deliveries`, dsp.deliveryId);
      const delSnap = await tx.get(delRef);
      if (!delSnap.exists()) return { outcome: 'ineligible', reason: 'Delivery not found.' };
      const delivery = delSnap.data() as Delivery;
      if (delivery.assignedToUid && delivery.assignedToUid !== rider.uid) {
        return { outcome: 'already_assigned', winnerName: delivery.assignedToName || 'another rider' };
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

      return { outcome: 'won', deliveryNumber: dsp.deliveryNumber };
    });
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
      tx.set(doc(db, `businesses/${businessId}/assignmentHistory`, history.id), history);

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
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${businessId}/dispatches/${dispatchId}`);
  }
}

export async function expireDispatchIfOpen(businessId: string, dispatchId: string): Promise<void> {
  const dispatchRef = doc(db, `businesses/${businessId}/dispatches`, dispatchId);
  try {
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
    });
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
    batch.set(doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id), updated, { merge: true });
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
    return updated;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${delivery.businessId}/deliveries/${delivery.id}`);
    throw error;
  }
}

export async function updateRiderDeliveryProgress(
  delivery: Delivery,
  nextStatus: 'accepted' | 'in_progress' | 'completed' | 'cancelled',
  actor: { uid: string; name: string },
  notes?: string,
  recipientConfirmationName?: string
): Promise<Delivery> {
  if (!navigator.onLine) {
    throw new Error('You are offline. Updating delivery status requires an active connection for server confirmation.');
  }
  const now = Date.now();
  const updated: Delivery = {
    ...delivery,
    status: nextStatus,
    acceptedAt: nextStatus === 'accepted' ? now : delivery.acceptedAt,
    startedAt: nextStatus === 'in_progress' ? now : delivery.startedAt,
    completedAt: nextStatus === 'completed' ? now : delivery.completedAt,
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
    batch.set(doc(db, `businesses/${delivery.businessId}/deliveries`, delivery.id), updated, { merge: true });
    if (nextStatus === 'completed' || nextStatus === 'cancelled') {
      if (delivery.assignedToRole === 'rider' && delivery.assignedToUid) {
        batch.set(
          doc(db, `businesses/${delivery.businessId}/riderAvailability`, delivery.assignedToUid),
          { activeDeliveryId: null, state: 'available', updatedAt: now },
          { merge: true }
        );
      }
    }
    const history: DeliveryAssignmentHistory = {
      id: generateId('ah'),
      businessId: delivery.businessId,
      deliveryId: delivery.id,
      action:
        nextStatus === 'in_progress'
          ? 'started'
          : nextStatus === 'completed'
            ? 'completed'
            : nextStatus === 'cancelled'
              ? 'cancelled'
              : 'accepted',
      mode: delivery.assignmentMode,
      actorUid: actor.uid,
      actorName: actor.name,
      assigneeUid: delivery.assignedToUid,
      assigneeName: delivery.assignedToName,
      reason: clampString(notes, 200) || `Status updated to ${nextStatus.replace('_', ' ')}.`,
      timestamp: now,
    };
    batch.set(doc(db, `businesses/${delivery.businessId}/assignmentHistory`, history.id), history);
    await batch.commit();
    return updated;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `businesses/${delivery.businessId}/deliveries/${delivery.id}`);
    throw error;
  }
}
