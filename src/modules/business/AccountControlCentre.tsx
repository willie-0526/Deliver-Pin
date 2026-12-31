import React, { useEffect, useState } from 'react';
import {
  Building2,
  ChevronRight,
  Compass,
  Copy,
  Crosshair,
  Info,
  Link2,
  Loader2,
  LogOut,
  Mail,
  Pencil,
  RefreshCw,
  Settings as SettingsIcon,
  SlidersHorizontal,
  Upload,
  UserCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { DeliverPinIcon } from '../../components/BrandMark';
import { GlassSelect } from '../../components/GlassSelect';
import { MapView } from '../../components/MapView';
import { ModalSheet } from '../../components/ModalSheet';
import { PageLayoutShell } from '../../components/PageLayoutShell';
import { SupportReportModal } from '../../components/SupportReportModal';
import { WhatsAppBusinessConnectionCard } from '../../components/WhatsAppBusinessConnectionCard';
import { useApp } from '../../core/AppContext';
import { appNavigationManager } from '../../core/navigation/hierarchicalNavigation';
import { BRAND } from '../../core/branding';
import {
  createTeamInvitation,
  removeTeamMember,
  renewTeamInvitation,
  revokeTeamInvitation,
  updateTeamMemberContact,
  updateTeamMemberPermissions,
  updateTeamMemberStatus,
} from '../../core/cloudService';
import { captureFreshGpsFix } from '../../core/gps';
import {
  fetchIntegrationHealth,
  type IntegrationHealthResponse,
} from '../../core/integrationClient';
import {
  buildInvitationEmailDraft,
  copyTextToClipboard,
  formatInviteRoleLabel,
  maskEmail,
  openNativeEmailComposer,
  type InvitationEmailDraft,
} from '../../core/invitations';
import { formatCoords } from '../../core/phone';
import { searchPlaces, type GeocodingResult } from '../../core/routing';
import type {
  BusinessCommunicationSettings,
  BusinessMembership,
  BusinessProfile,
  DepotLocation,
  StaffPermissions,
} from '../../core/types';
import { clampString, LIMITS } from '../../core/validation';
import { SettingsView } from '../settings/SettingsView';

interface AccountControlCentreProps {
  depotModalOpen: boolean;
  onSetDepotModalOpen: (open: boolean) => void;
}

type SectionKey =
  | 'profile'
  | 'team'
  | 'about';

export const AccountControlCentre: React.FC<AccountControlCentreProps> = ({
  depotModalOpen,
  onSetDepotModalOpen,
}) => {
  const {
    navSnapshot,
    user,
    activeBusiness,
    activeMembership,
    memberships,
    isOwner,
    isRider,
    businessProfile,
    depotLocation,
    teamMembers,
    teamInvitations,
    riderAvailabilities,
    conflicts,
    isOfflineSessionRestored,
    cachedUserDisplay,
    isOnline,
    authLoading,
    authError,
    signInWithGoogle,
    signOutUser,
    selectBusiness,
    saveBusinessProfile,
    saveDepotLocation,
  } = useApp();

  const accountStack = navSnapshot.sectionStacks.account;
  const settingsViewOpen = accountStack.some(
    (e) => e.routeId === 'account:settings' || e.routeId.startsWith('account:settings:')
  );
  const topAccountRoute = accountStack[accountStack.length - 1]?.routeId;
  const activeSection: SectionKey | null = settingsViewOpen
    ? null
    : topAccountRoute === 'account:profile'
      ? 'profile'
      : topAccountRoute === 'account:team'
        ? 'team'
        : topAccountRoute === 'account:about'
          ? 'about'
          : null;
  const openAccountSection = (section: SectionKey | null) => {
    if (section === null) {
      appNavigationManager.resolveBack();
      return;
    }
    appNavigationManager.pushRoute(`account:${section}`, { replaceSameLevel: true });
  };
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [permTarget, setPermTarget] = useState<BusinessMembership | null>(null);
  const [editContactTarget, setEditContactTarget] = useState<BusinessMembership | null>(null);
  const [removeTarget, setRemoveTarget] = useState<BusinessMembership | null>(null);
  const [deactivateWarningTarget, setDeactivateWarningTarget] = useState<BusinessMembership | null>(null);
  const [teamMsg, setTeamMsg] = useState<string | null>(null);
  const [aboutTab, setAboutTab] = useState<'info' | 'terms' | 'privacy' | 'help'>('info');
  const [supportModalOpen, setSupportModalOpen] = useState(false);

  // Team invite state (native email composition + secure SHA-256 link sharing)
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePhone, setInvitePhone] = useState('');
  const [inviteRole, setInviteRole] = useState<'staff' | 'rider' | 'both'>('rider');
  const [inviteMessage, setInviteMessage] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteMsg, setInviteMsg] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [sessionInviteDrafts, setSessionInviteDrafts] = useState<Record<string, InvitationEmailDraft>>({});
  const [activeDraftModal, setActiveDraftModal] = useState<{
    invitationId: string;
    recipientName: string;
    maskedEmail: string;
    roleLabel: string;
    draft: InvitationEmailDraft;
    expiresAt: number;
    composerTriggered: boolean;
  } | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<'code' | 'link' | 'email' | null>(null);
  // Server platform health strictly for per-business WhatsApp setup inside Business Profile modal
  const [integrationHealth, setIntegrationHealth] = useState<IntegrationHealthResponse | null>(null);

  const effectiveUser = user || cachedUserDisplay;

  useEffect(() => {
    if (profileModalOpen) {
      void fetchIntegrationHealth().then(setIntegrationHealth);
    }
  }, [profileModalOpen]);

  const openDraftAndModal = (input: {
    invitationId: string;
    recipientName: string;
    recipientEmail: string;
    roleLabel: string;
    message?: string;
    rawToken: string;
    rawCode?: string;
    expiresAt: number;
  }) => {
    if (!activeBusiness || !effectiveUser) return;
    const draft = buildInvitationEmailDraft({
      recipientEmail: input.recipientEmail,
      recipientName: input.recipientName,
      businessName: activeBusiness.name,
      ownerName: effectiveUser.displayName || effectiveUser.email || 'Business Owner',
      roleLabel: input.roleLabel,
      message: input.message,
      rawToken: input.rawToken,
      rawCode: input.rawCode,
      expiresAt: input.expiresAt,
    });
    setSessionInviteDrafts((prev) => ({ ...prev, [input.invitationId]: draft }));
    const composerTriggered = openNativeEmailComposer(draft.mailtoUrl);
    setCopyFeedback(null);
    setActiveDraftModal({
      invitationId: input.invitationId,
      recipientName: input.recipientName || input.recipientEmail,
      maskedEmail: maskEmail(input.recipientEmail),
      roleLabel: input.roleLabel,
      draft,
      expiresAt: input.expiresAt,
      composerTriggered,
    });
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusiness || !effectiveUser || !inviteEmail.trim()) return;
    if (!isOnline) {
      setInviteError('An internet connection is required to create or renew team invitations.');
      return;
    }
    setInviteMsg(null);
    setInviteError(null);
    setInviteBusy(true);
    try {
      const role: 'staff' | 'rider' = inviteRole === 'rider' ? 'rider' : 'staff';
      const hasRiderAccess = inviteRole === 'both' || inviteRole === 'rider';
      const { invitation: created, rawToken, rawCode } = await createTeamInvitation({
        businessId: activeBusiness.id,
        businessName: activeBusiness.name,
        businessLogoUrl: businessProfile?.logoDataUrl || null,
        invitedByUid: effectiveUser.uid,
        invitedByName: effectiveUser.displayName || effectiveUser.email || 'Owner',
        inviteeName: inviteName,
        inviteeEmail: inviteEmail,
        inviteePhone: invitePhone,
        message: inviteMessage,
        role,
        hasRiderAccess,
        existingInvitations: teamInvitations,
        existingMembers: teamMembers,
      });
      const roleLabel = formatInviteRoleLabel(role, hasRiderAccess);
      openDraftAndModal({
        invitationId: created.id,
        recipientName: created.inviteeName || inviteName,
        recipientEmail: created.inviteeEmail,
        roleLabel,
        message: inviteMessage,
        rawToken,
        rawCode,
        expiresAt: created.expiresAt,
      });
      setInviteMsg(
        `Invitation created for ${maskEmail(created.inviteeEmail)} as ${roleLabel}. Share the invitation code or review and send the prepared email draft in your email app.`
      );
      setInviteName('');
      setInviteEmail('');
      setInvitePhone('');
      setInviteMessage('');
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'Unable to create invitation.');
    } finally {
      setInviteBusy(false);
    }
  };

  return (
    <>
      {settingsViewOpen ? (
        <SettingsView
          onBack={() => {
            appNavigationManager.resolveBack();
          }}
          onOpenDepotModal={() => onSetDepotModalOpen(true)}
        />
      ) : activeSection === 'profile' ? (
        <PageLayoutShell
          title="Business Profile"
          subtitle={businessProfile?.businessName || activeBusiness?.name || 'Company details & depot location'}
          onBack={() => openAccountSection(null)}
          backLabel="Back to Account"
          maxWidthClass="max-w-3xl"
        >
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-4 text-xs text-slate-700 dark:text-slate-200">
            {businessProfile ? (
              <div className="flex items-start gap-3">
                {businessProfile.logoDataUrl && (
                  <img
                    src={businessProfile.logoDataUrl}
                    alt={`${businessProfile.businessName} logo`}
                    className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0"
                  />
                )}
                <div className="space-y-1 min-w-0">
                  <p className="font-bold text-[#0A1C3F] dark:text-slate-100 text-base">{businessProfile.businessName}</p>
                  {businessProfile.tagline && <p className="text-slate-500 dark:text-slate-400">{businessProfile.tagline}</p>}
                  <p>
                    {[businessProfile.primaryPhone, businessProfile.email, businessProfile.town, businessProfile.county]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-slate-500 dark:text-slate-400">Add your business identity, phone, WhatsApp, and address details.</p>
            )}

            <div className="p-3.5 rounded-[18px] border border-slate-200/70 dark:border-white/10 bg-white/40 dark:bg-white/5 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-[#0A1C3F] dark:text-slate-100 flex items-center gap-1.5">
                  <Compass className="w-3.5 h-3.5 text-[#FF6B00]" />
                  Business Depot Location
                </span>
                {(isOwner || !user) && (
                  <button
                    type="button"
                    onClick={() => onSetDepotModalOpen(true)}
                    className="px-3.5 py-1.5 rounded-full dp-glass-navy-cta text-[0.6875rem] font-semibold"
                  >
                    {depotLocation ? 'Update Depot' : 'Set Depot Location'}
                  </button>
                )}
              </div>
              <p className="font-mono text-[0.6875rem] text-slate-600 dark:text-slate-300 tabular-nums">
                {depotLocation
                  ? `${depotLocation.label} · ${formatCoords(depotLocation.latitude, depotLocation.longitude)}`
                  : 'Not set yet. Required for route planning.'}
              </p>
            </div>

            {(isOwner || !user) && !isRider && (
              <button
                type="button"
                onClick={() => setProfileModalOpen(true)}
                className="px-5 py-2.5 rounded-full dp-glass-orange-cta text-xs font-bold"
              >
                Edit Business Profile
              </button>
            )}
          </section>
        </PageLayoutShell>
      ) : activeSection === 'team' ? (
        <PageLayoutShell
          title="Team and Business"
          subtitle={
            activeBusiness
              ? `${teamMembers.length} member(s) · ${memberships.length} business(es)`
              : 'Sign in to invite staff and riders'
          }
          onBack={() => openAccountSection(null)}
          backLabel="Back to Account"
          maxWidthClass="max-w-3xl"
        >
          <section className="rounded-[24px] dp-glass-regular p-5">
              {!effectiveUser || !activeBusiness ? (
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Sign in with Google and create a business to invite staff and riders securely.
                </p>
              ) : (
                <div className="space-y-4 text-xs">
                  {memberships.length > 1 && (
                    <div>
                      <label className="block font-semibold text-[#0A1C3F] dark:text-slate-100 mb-1">Active business</label>
                      <GlassSelect
                        value={activeBusiness.id}
                        onChange={(val) => void selectBusiness(val)}
                        ariaLabel="Active business"
                        size="sm"
                        options={memberships.map((m) => ({
                          value: m.businessId,
                          label: `${m.businessName} (${m.role})`,
                        }))}
                      />
                    </div>
                  )}

                  {!isOnline && (
                    <div className="p-3 rounded-[18px] dp-glass-amber text-[0.6875rem] text-amber-900">
                      Showing saved team records offline. Internet is required to create, renew, revoke invitations, or update member permissions.
                    </div>
                  )}

                  <div className="space-y-2">
                    <p className="font-bold text-[#0A1C3F]">Members ({teamMembers.length})</p>
                    {teamMsg && (
                      <p className="text-[0.6875rem] font-medium text-[#0F766E] dp-glass-verified rounded-2xl px-3 py-2">
                        {teamMsg}
                      </p>
                    )}
                    <div className="divide-y divide-slate-200/50 rounded-[18px] dp-glass-regular overflow-hidden">
                      {teamMembers.map((m) => {
                        const isRiderCapable = m.role === 'rider' || (m.role === 'staff' && Boolean(m.hasRiderAccess));
                        const riderAvail = isRiderCapable
                          ? riderAvailabilities.find((a) => a.uid === m.uid)
                          : undefined;
                        const hasActiveDelivery = Boolean(riderAvail?.activeDeliveryId);
                        return (
                          <div key={m.uid} className="px-3.5 py-3 space-y-2">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="font-semibold text-[#0A1C3F] truncate">{m.displayName}</p>
                                <p className="text-[0.6875rem] text-slate-500 truncate">
                                  {m.email}
                                  {m.phone ? ` · ${m.phone}` : ''}
                                </p>
                                <p className="text-[0.6875rem] text-slate-500 mt-0.5">
                                  <span className="capitalize font-medium text-[#0A1C3F]">
                                    {m.role === 'staff' && m.hasRiderAccess ? 'Staff & Rider' : m.role}
                                  </span>{' '}
                                  · {m.status}
                                  {hasActiveDelivery ? ' · On active delivery' : ''}
                                </p>
                              </div>
                            </div>
                            {isOwner && m.uid !== effectiveUser.uid && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={!isOnline}
                                  onClick={() => setEditContactTarget(m)}
                                  className="inline-flex items-center gap-1 px-3 py-1 rounded-full dp-glass-control text-[0.6875rem] font-semibold disabled:opacity-40"
                                >
                                  <Pencil className="w-3 h-3" />
                                  Edit Contact
                                </button>
                                {m.role === 'staff' && m.status === 'active' && (
                                  <button
                                    type="button"
                                    disabled={!isOnline}
                                    onClick={() => setPermTarget(m)}
                                    className="inline-flex items-center gap-1 px-3 py-1 rounded-full dp-glass-control text-[0.6875rem] font-semibold disabled:opacity-40"
                                  >
                                    <SlidersHorizontal className="w-3 h-3" />
                                    Permissions
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={!isOnline}
                                  onClick={() => {
                                    if (m.status === 'active' && hasActiveDelivery) {
                                      setDeactivateWarningTarget(m);
                                    } else {
                                      setTeamMsg(null);
                                      void updateTeamMemberStatus(
                                        activeBusiness.id,
                                        m.uid,
                                        m.status === 'active' ? 'deactivated' : 'active'
                                      );
                                    }
                                  }}
                                  className="px-3 py-1 rounded-full dp-glass-control text-[0.6875rem] font-semibold disabled:opacity-40"
                                >
                                  {m.status === 'active' ? 'Deactivate' : 'Reactivate'}
                                </button>
                                <button
                                  type="button"
                                  disabled={!isOnline}
                                  onClick={() => setRemoveTarget(m)}
                                  className="px-3 py-1 rounded-full border border-red-200/80 bg-red-50/75 text-red-700 text-[0.6875rem] font-semibold hover:bg-red-100/80 disabled:opacity-40"
                                >
                                  Remove
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {isOwner && (
                    <form onSubmit={handleInviteSubmit} className="space-y-2.5 pt-3 border-t border-slate-200/60">
                      <p className="font-bold text-[#0A1C3F]">Invite staff or rider</p>
                      <div className="p-3 rounded-[18px] dp-glass-regular text-[0.6875rem] text-slate-700 leading-relaxed">
                        Creates a secure single-use invitation code (<span className="font-mono font-semibold">DPIN-XXXX-XXXX</span>) and link, and opens your device&apos;s email app with a pre-filled draft. DeliverPin never auto-sends emails — you review and tap Send yourself, or share the code manually.
                      </div>
                      <input
                        type="text"
                        required
                        value={inviteName}
                        onChange={(e) => setInviteName(e.target.value)}
                        placeholder="Full name"
                        className="w-full h-10 px-4 rounded-full dp-glass-input"
                      />
                      <input
                        type="email"
                        required
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        placeholder="Google email address"
                        className="w-full h-10 px-4 rounded-full dp-glass-input"
                      />
                      <div className="flex gap-2">
                        <input
                          type="tel"
                          value={invitePhone}
                          onChange={(e) => setInvitePhone(e.target.value)}
                          placeholder="Phone e.g. 0712 345 678"
                          className="flex-1 h-10 px-4 rounded-full dp-glass-input"
                        />
                        <GlassSelect
                          value={inviteRole}
                          onChange={(val) => setInviteRole(val as 'staff' | 'rider' | 'both')}
                          ariaLabel="Invitation role"
                          size="sm"
                          className="w-44 shrink-0"
                          options={[
                            { value: 'rider', label: 'Rider' },
                            { value: 'staff', label: 'Staff' },
                            { value: 'both', label: 'Staff and Rider' },
                          ]}
                        />
                      </div>
                      <textarea
                        rows={2}
                        value={inviteMessage}
                        onChange={(e) => setInviteMessage(e.target.value)}
                        placeholder="Optional message for the team member"
                        className="w-full p-3 rounded-2xl dp-glass-input"
                      />
                      <button
                        type="submit"
                        disabled={inviteBusy || !isOnline}
                        className="w-full h-11 rounded-full dp-glass-navy-cta font-semibold disabled:opacity-50"
                      >
                        {inviteBusy ? 'Creating Invitation…' : 'Create Team Invitation'}
                      </button>
                      {inviteError && (
                        <p className="text-[0.6875rem] text-red-700 bg-red-50/90 border border-red-200 rounded-2xl px-3 py-2 font-medium">
                          {inviteError}
                        </p>
                      )}
                      {inviteMsg && (
                        <p className="text-[0.6875rem] text-[#0F766E] dp-glass-verified rounded-2xl px-3 py-2 font-medium">
                          {inviteMsg}
                        </p>
                      )}
                    </form>
                  )}

                  {isOwner && teamInvitations.length > 0 && (
                    <div className="space-y-2 pt-3 border-t border-slate-200">
                      <p className="font-bold text-[#0A1C3F]">Invitations ({teamInvitations.length})</p>
                      <div className="space-y-2">
                        {teamInvitations.slice(0, 15).map((inv) => {
                          const isExpired = inv.status === 'pending' && inv.expiresAt < Date.now();
                          const displayStatus = isExpired
                            ? 'expired'
                            : inv.status === 'rejected'
                              ? 'declined'
                              : inv.status;
                          const roleLabel = formatInviteRoleLabel(inv.role, inv.hasRiderAccess);
                          const masked = inv.maskedEmail || maskEmail(inv.inviteeEmail);
                          const draft = sessionInviteDrafts[inv.id];
                          return (
                            <div
                              key={inv.id}
                              className="p-3.5 rounded-[18px] dp-glass-regular space-y-2 text-[0.6875rem]"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 space-y-0.5">
                                  <p className="font-semibold text-[#0A1C3F] truncate">
                                    {inv.inviteeName || 'Team Member'}
                                  </p>
                                  <p className="font-mono text-slate-600 truncate">{masked}</p>
                                  <p className="text-slate-600">
                                    <span className="font-semibold text-[#0A1C3F]">{roleLabel}</span>
                                    {inv.createdAt ? ` · Created ${new Date(inv.createdAt).toLocaleDateString()}` : ''}
                                    {inv.expiresAt ? ` · Expires ${new Date(inv.expiresAt).toLocaleDateString()}` : ''}
                                  </p>
                                </div>
                                <span
                                  className={`px-2 py-0.5 rounded font-semibold capitalize shrink-0 ${
                                    displayStatus === 'accepted'
                                      ? 'bg-teal-50 text-[#0F766E] border border-teal-200'
                                      : displayStatus === 'pending'
                                        ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                        : 'bg-slate-200 text-slate-700'
                                  }`}
                                >
                                  {displayStatus}
                                </span>
                              </div>
                              {(inv.status === 'pending' || isExpired) && (
                                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                  <button
                                    type="button"
                                    disabled={!isOnline}
                                    onClick={async () => {
                                      setTeamMsg(null);
                                      try {
                                        const { invitation: renewed, rawToken, rawCode } = await renewTeamInvitation(
                                          activeBusiness.id,
                                          inv,
                                          {
                                            uid: effectiveUser.uid,
                                            name: effectiveUser.displayName || effectiveUser.email || 'Owner',
                                          },
                                          businessProfile?.logoDataUrl || null
                                        );
                                        openDraftAndModal({
                                          invitationId: renewed.id,
                                          recipientName: renewed.inviteeName || '',
                                          recipientEmail: renewed.inviteeEmail,
                                          roleLabel,
                                          message: renewed.message,
                                          rawToken,
                                          rawCode,
                                          expiresAt: renewed.expiresAt,
                                        });
                                        setTeamMsg(
                                          `Renewed invitation for ${masked}. Previous code and link were invalidated and a fresh draft is ready.`
                                        );
                                      } catch (err) {
                                        setTeamMsg(
                                          err instanceof Error ? err.message : 'Unable to renew invitation.'
                                        );
                                      }
                                    }}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control font-semibold text-[#0A1C3F] disabled:opacity-40"
                                  >
                                    <RefreshCw className="w-3 h-3" />
                                    Renew Invitation
                                  </button>
                                  {draft?.inviteCode && (
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        if (!draft.inviteCode) return;
                                        const ok = await copyTextToClipboard(draft.inviteCode);
                                        setTeamMsg(
                                          ok
                                            ? `Invitation code ${draft.inviteCode} copied for ${masked}.`
                                            : 'Could not copy automatically. Open the invitation draft to copy manually.'
                                        );
                                      }}
                                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control font-semibold text-[#0A1C3F]"
                                    >
                                      <Copy className="w-3 h-3" />
                                      Copy Code
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      if (!draft) {
                                        setTeamMsg(
                                          `For security, DeliverPin only stores a cryptographic hash of invitation links and codes. Tap "Renew Invitation" for ${masked} to generate a fresh code and link.`
                                        );
                                        return;
                                      }
                                      const ok = await copyTextToClipboard(draft.inviteUrl);
                                      setTeamMsg(
                                        ok
                                          ? `Invitation link copied for ${masked}.`
                                          : 'Could not copy automatically. Open the invitation draft to copy manually.'
                                      );
                                    }}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control font-semibold text-[#0A1C3F]"
                                  >
                                    <Link2 className="w-3 h-3" />
                                    Copy Link
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      if (!draft) {
                                        setTeamMsg(
                                          `For security, DeliverPin only stores a hash after creation. Tap "Renew Invitation" for ${masked} to prepare a new email draft.`
                                        );
                                        return;
                                      }
                                      const content = `To: ${draft.to}\nSubject: ${draft.subject}\n\n${draft.body}`;
                                      const ok = await copyTextToClipboard(content);
                                      setTeamMsg(
                                        ok
                                          ? `Email content copied for ${masked}.`
                                          : 'Could not copy automatically.'
                                      );
                                    }}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control font-semibold text-[#0A1C3F]"
                                  >
                                    <Copy className="w-3 h-3" />
                                    Copy Email
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!isOnline}
                                    onClick={async () => {
                                      setTeamMsg(null);
                                      try {
                                        await revokeTeamInvitation(activeBusiness.id, inv, {
                                          uid: effectiveUser.uid,
                                          name: effectiveUser.displayName || effectiveUser.email || 'Owner',
                                        });
                                        setSessionInviteDrafts((prev) => {
                                          const next = { ...prev };
                                          delete next[inv.id];
                                          return next;
                                        });
                                        setTeamMsg(`Revoked invitation for ${masked}.`);
                                      } catch (err) {
                                        setTeamMsg(
                                          err instanceof Error ? err.message : 'Unable to revoke invitation.'
                                        );
                                      }
                                    }}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-red-200/80 bg-red-50/75 font-semibold text-red-700 hover:bg-red-100/80 disabled:opacity-40"
                                  >
                                    <XCircle className="w-3 h-3" />
                                    Revoke
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Native Email Draft & Fallback Sharing Modal */}
                  <ModalSheet
                    open={Boolean(activeDraftModal)}
                    onClose={() => setActiveDraftModal(null)}
                    title="Invitation Draft Ready"
                    subtitle={
                      activeDraftModal
                        ? `${activeDraftModal.recipientName} (${activeDraftModal.maskedEmail}) · ${activeDraftModal.roleLabel}`
                        : undefined
                    }
                    size="md"
                  >
                    {activeDraftModal && (
                      <div className="space-y-4 text-xs text-slate-700">
                        <div className="p-3.5 rounded-[18px] dp-glass-amber text-amber-900 leading-relaxed">
                          {activeDraftModal.composerTriggered
                            ? 'Your device email app was opened with a pre-filled draft. Review the message and tap Send in your email app. If it did not open, use the copy buttons below.'
                            : 'Could not open your email app automatically. Your invitation is saved safely — copy the email content or invitation link below to share manually.'}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <button
                            type="button"
                            onClick={() => openNativeEmailComposer(activeDraftModal.draft.mailtoUrl)}
                            className="min-h-[42px] px-3 rounded-full dp-glass-orange-cta font-bold inline-flex items-center justify-center gap-1.5"
                          >
                            <Mail className="w-4 h-4" />
                            Open Email App
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const ok = await copyTextToClipboard(activeDraftModal.draft.inviteUrl);
                              if (ok) setCopyFeedback('link');
                            }}
                            className="min-h-[42px] px-3 rounded-full dp-glass-navy-cta font-semibold inline-flex items-center justify-center gap-1.5"
                          >
                            <Link2 className="w-4 h-4" />
                            {copyFeedback === 'link' ? 'Link Copied' : 'Copy Invitation Link'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const fullText = `To: ${activeDraftModal.draft.to}\nSubject: ${activeDraftModal.draft.subject}\n\n${activeDraftModal.draft.body}`;
                              const ok = await copyTextToClipboard(fullText);
                              if (ok) setCopyFeedback('email');
                            }}
                            className="min-h-[42px] px-3 rounded-full dp-glass-control text-[#0A1C3F] font-semibold inline-flex items-center justify-center gap-1.5"
                          >
                            <Copy className="w-4 h-4" />
                            {copyFeedback === 'email' ? 'Email Copied' : 'Copy Email Content'}
                          </button>
                        </div>

                        {activeDraftModal.draft.inviteCode && (
                          <div className="p-3.5 rounded-[18px] dp-glass-regular space-y-2">
                            <p className="font-bold text-[#0A1C3F]">Invitation Code (single-use)</p>
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                readOnly
                                aria-label="Invitation code"
                                value={activeDraftModal.draft.inviteCode}
                                className="flex-1 h-11 px-4 rounded-full dp-glass-input font-mono text-base font-bold tracking-widest text-[#0A1C3F] text-center"
                              />
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!activeDraftModal.draft.inviteCode) return;
                                  const ok = await copyTextToClipboard(activeDraftModal.draft.inviteCode);
                                  if (ok) setCopyFeedback('code');
                                }}
                                className="h-11 px-4 rounded-full dp-glass-navy-cta font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                              >
                                <Copy className="w-4 h-4" />
                                {copyFeedback === 'code' ? 'Code Copied' : 'Copy Code'}
                              </button>
                            </div>
                            <p className="text-[0.6875rem] text-slate-600">
                              Your teammate can sign in with <strong>{activeDraftModal.maskedEmail}</strong> and enter this code on the onboarding screen — no custom domain or email delivery required.
                            </p>
                          </div>
                        )}

                        <div className="space-y-1.5">
                          <p className="font-bold text-[#0A1C3F]">Invitation Link (single-use)</p>
                          <input
                            type="text"
                            readOnly
                            value={activeDraftModal.draft.inviteUrl}
                            className="w-full h-10 px-4 rounded-full dp-glass-input font-mono text-[0.6875rem] text-[#0A1C3F]"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <p className="font-bold text-[#0A1C3F]">Prepared Email Draft</p>
                          <div className="p-3.5 rounded-[18px] dp-glass-regular space-y-2">
                            <p>
                              <span className="font-semibold text-[#0A1C3F]">To:</span> {activeDraftModal.draft.to}
                            </p>
                            <p>
                              <span className="font-semibold text-[#0A1C3F]">Subject:</span>{' '}
                              {activeDraftModal.draft.subject}
                            </p>
                            <pre className="whitespace-pre-wrap font-sans text-[0.6875rem] text-slate-700 leading-relaxed border-t border-slate-200/60 pt-2 max-h-52 overflow-y-auto">
                              {activeDraftModal.draft.body}
                            </pre>
                          </div>
                        </div>

                        <p className="text-[0.6875rem] text-slate-500">
                          For security, DeliverPin only stores a one-way cryptographic hash of this link in the database. Expires{' '}
                          {new Date(activeDraftModal.expiresAt).toLocaleString('en-KE', {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                          .
                        </p>
                      </div>
                    )}
                  </ModalSheet>
                </div>
              )}
          </section>
        </PageLayoutShell>
      ) : activeSection === 'about' ? (
        <PageLayoutShell
          title="About DeliverPin"
          subtitle="Find. Pin. Deliver. · Terms, privacy & support"
          onBack={() => openAccountSection(null)}
          backLabel="Back to Account"
          maxWidthClass="max-w-3xl"
        >
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-4 text-xs">
            <div className="flex flex-wrap gap-1.5">
              {(['info', 'terms', 'privacy', 'help'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setAboutTab(t)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-semibold capitalize transition-all ${
                    aboutTab === t ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
            {aboutTab === 'info' && (
              <div className="flex items-start gap-3 text-slate-600 dark:text-slate-300 pt-1">
                <DeliverPinIcon size={44} rounded alt={BRAND.name} />
                <div className="space-y-1 min-w-0">
                  <p className="font-bold text-[#0A1C3F] dark:text-slate-100">{BRAND.name} · {BRAND.slogan}</p>
                  <p>
                    Built for delivery teams across Kenya to capture exact customer entrances once, plan real road routes from the business depot, operate reliably offline, and dispatch riders fairly.
                  </p>
                </div>
              </div>
            )}
            {aboutTab === 'terms' && (
              <p className="text-slate-600 dark:text-slate-300">
                Businesses remain responsible for customer contact consent, lawful delivery operations, and maintaining accurate depot and pricing records.
              </p>
            )}
            {aboutTab === 'privacy' && (
              <p className="text-slate-600 dark:text-slate-300">
                DeliverPin never stores Google passwords and never shares one business&apos;s customer pins with another business.
              </p>
            )}
            {aboutTab === 'help' && (
              <div className="space-y-2.5 text-slate-600 dark:text-slate-300">
                <p>
                  If GPS is unavailable indoors, tap Enter coordinates or Maps URL in Pin Here or drag the pin directly on the map.
                </p>
                <button
                  type="button"
                  onClick={() => setSupportModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                >
                  Report a Problem
                </button>
              </div>
            )}
          </section>
          <SupportReportModal
            open={supportModalOpen}
            onClose={() => setSupportModalOpen(false)}
            initialScreen="account_help"
            businessId={activeBusiness?.id || 'local'}
            userUid={effectiveUser?.uid || null}
            userName={effectiveUser?.displayName || undefined}
            role={activeMembership?.role || null}
            isOnline={isOnline}
          />
        </PageLayoutShell>
      ) : (
        <PageLayoutShell
          title="Account"
          subtitle="Business profile, settings, team & app info"
          maxWidthClass="max-w-3xl"
        >
          <div className="space-y-5">
            <div className="relative rounded-[26px] dp-glass-navy text-white p-5 space-y-4 overflow-hidden">
              <div className="dp-refract-layer-soft" aria-hidden="true" />
              <div className="relative z-10 space-y-4">
                {effectiveUser ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3.5 min-w-0">
                      {effectiveUser.photoURL ? (
                        <img
                          src={effectiveUser.photoURL}
                          alt={effectiveUser.displayName || 'Account'}
                          referrerPolicy="no-referrer"
                          className="w-12 h-12 rounded-full object-cover border-2 border-white/30 shadow-md shrink-0"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-full bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
                          <UserCheck className="w-5 h-5 text-[#FF8A33]" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-base font-bold truncate">{effectiveUser.displayName || 'DeliverPin Account'}</p>
                        <p className="text-xs text-slate-200/90 truncate">{effectiveUser.email}</p>
                        {activeMembership && (
                          <p className="text-[0.6875rem] text-[#FF8A33] font-semibold mt-0.5 capitalize">
                            {activeBusiness?.name} · {activeMembership.role}
                            {activeMembership.role === 'staff' && activeMembership.hasRiderAccess ? ' & Rider' : ''}
                            {isOfflineSessionRestored ? ' · Offline workspace' : ''}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex items-start gap-3.5">
                      <DeliverPinIcon size={44} alt={BRAND.name} elevated />
                      <div className="min-w-0">
                        <p className="text-base font-bold">Connect your Google account</p>
                        <p className="text-xs text-slate-200/90 mt-1">
                          Sign in to back up records across devices, invite staff, and dispatch riders.
                        </p>
                      </div>
                    </div>
                    {authError && (
                      <p className="text-xs text-red-100 bg-red-900/45 border border-red-400/30 rounded-2xl px-3.5 py-2">{authError}</p>
                    )}
                    <button
                      type="button"
                      disabled={authLoading}
                      onClick={() => void signInWithGoogle()}
                      className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-60"
                    >
                      {authLoading ? 'Connecting Google...' : 'Sign in with Google'}
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="rounded-[26px] dp-glass-accordion divide-y divide-slate-200/50 dark:divide-white/10 overflow-hidden">
              <AccountNavRow
                icon={<Building2 className="w-4 h-4" />}
                title="Business Profile"
                subtitle={businessProfile?.businessName || activeBusiness?.name || 'Company details & depot location'}
                onClick={() => openAccountSection('profile')}
              />
              <AccountNavRow
                icon={<SettingsIcon className="w-4 h-4" />}
                title="Settings"
                subtitle={
                  conflicts.length > 0
                    ? `${conflicts.length} upload conflict(s) need review`
                    : 'General, maps, WhatsApp, POS & backup'
                }
                onClick={() => appNavigationManager.pushRoute('account:settings')}
              />
              {!isRider && (
                <AccountNavRow
                  icon={<Users className="w-4 h-4" />}
                  title="Team and Business"
                  subtitle={
                    activeBusiness
                      ? `${teamMembers.length} member(s) · ${memberships.length} business(es)`
                      : 'Sign in to invite staff and riders'
                  }
                  onClick={() => openAccountSection('team')}
                />
              )}
              <AccountNavRow
                icon={<Info className="w-4 h-4" />}
                title="About DeliverPin"
                subtitle="Find. Pin. Deliver. · Terms, privacy & support"
                onClick={() => openAccountSection('about')}
              />
            </div>

            {effectiveUser && (
              <button
                type="button"
                onClick={() => void signOutUser()}
                className="w-full min-h-[48px] rounded-full dp-glass-control text-[#0A1C3F] text-sm font-semibold inline-flex items-center justify-center gap-2"
              >
                <LogOut className="w-4 h-4" />
                Sign Out
              </button>
            )}
          </div>
        </PageLayoutShell>
      )}

      {/* Business Profile Editor Modal */}
      <BusinessProfileModal
        open={profileModalOpen}
        existing={businessProfile}
        fallbackName={activeBusiness?.name || ''}
        businessId={activeBusiness?.id || null}
        isOwner={isOwner}
        isOnline={isOnline}
        integrationHealth={integrationHealth}
        onClose={() => setProfileModalOpen(false)}
        onSave={async (profile) => {
          await saveBusinessProfile(profile);
          setProfileModalOpen(false);
        }}
      />

      {/* Owner-only Set Depot Location Modal */}
      <SetDepotLocationModal
        open={depotModalOpen}
        existing={depotLocation}
        onClose={() => onSetDepotModalOpen(false)}
        onSave={async (depot) => {
          await saveDepotLocation(depot);
          onSetDepotModalOpen(false);
        }}
      />

      {/* Owner-only Staff Permissions Editor Modal */}
      {permTarget && activeBusiness && (
        <StaffPermissionsModal
          member={permTarget}
          onClose={() => setPermTarget(null)}
          onSave={async (perms, hasRiderAccess) => {
            await updateTeamMemberPermissions(activeBusiness.id, permTarget.uid, perms, hasRiderAccess);
            setTeamMsg(`Updated permissions for ${permTarget.displayName}.`);
            setPermTarget(null);
          }}
        />
      )}

      {/* Owner-only Edit Member Contact Info Modal */}
      {editContactTarget && activeBusiness && (
        <EditMemberContactModal
          member={editContactTarget}
          onClose={() => setEditContactTarget(null)}
          onSave={async (updates) => {
            await updateTeamMemberContact(activeBusiness.id, editContactTarget.uid, updates);
            setTeamMsg(`Updated contact details for ${updates.displayName}.`);
            setEditContactTarget(null);
          }}
        />
      )}

      {/* Owner-only Remove Team Member Confirmation */}
      <ModalSheet
        open={Boolean(removeTarget)}
        onClose={() => setRemoveTarget(null)}
        title="Remove team member"
        subtitle={removeTarget?.displayName}
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRemoveTarget(null)}
              className="min-h-[42px] px-5 rounded-full dp-glass-control text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!activeBusiness || !removeTarget) return;
                await removeTeamMember(activeBusiness.id, removeTarget.uid);
                setTeamMsg(`Removed ${removeTarget.displayName} from active team access. Past delivery history is preserved.`);
                setRemoveTarget(null);
              }}
              className="min-h-[42px] px-5 rounded-full bg-gradient-to-b from-red-500 to-red-600 text-white text-xs font-bold shadow-sm hover:brightness-105"
            >
              Remove Member
            </button>
          </div>
        }
      >
        <p className="text-xs text-slate-600 leading-relaxed">
          Removing <strong>{removeTarget?.displayName}</strong> immediately revokes access to this business while preserving all past delivery, sales, and assignment history.
        </p>
      </ModalSheet>

      {/* Deactivate Rider with Active Delivery Warning */}
      <ModalSheet
        open={Boolean(deactivateWarningTarget)}
        onClose={() => setDeactivateWarningTarget(null)}
        title="Rider has an active delivery"
        subtitle={deactivateWarningTarget?.displayName}
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setDeactivateWarningTarget(null)}
              className="min-h-[42px] px-5 rounded-full dp-glass-control text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!deactivateWarningTarget || !activeBusiness) return;
                await updateTeamMemberStatus(activeBusiness.id, deactivateWarningTarget.uid, 'deactivated');
                setTeamMsg(`${deactivateWarningTarget.displayName} deactivated. Reassign their active delivery in Deliveries.`);
                setDeactivateWarningTarget(null);
              }}
              className="min-h-[42px] px-5 rounded-full bg-gradient-to-b from-red-500 to-red-600 text-white text-xs font-bold shadow-sm hover:brightness-105"
            >
              Deactivate Anyway
            </button>
          </div>
        }
      >
        <p className="text-xs text-slate-600">
          This rider is currently assigned to an active delivery. We recommend reassigning the delivery under Deliveries &amp; Route before deactivating them.
        </p>
      </ModalSheet>
    </>
  );
};

const AccountNavRow: React.FC<{
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  onClick: () => void;
}> = ({ icon, title, subtitle, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="w-full px-4 py-4 flex items-center justify-between gap-3 text-left hover:bg-white/40 dark:hover:bg-white/5 transition-colors"
  >
    <div className="flex items-center gap-3.5 min-w-0">
      <div className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 bg-white/75 dark:bg-white/10 border border-white/90 dark:border-white/15 text-[#0A1C3F] dark:text-slate-100 shadow-sm">
        {icon}
      </div>
      <div className="min-w-0">
        <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 truncate">{title}</p>
        <p className="text-xs text-slate-600 dark:text-slate-300 truncate">{subtitle}</p>
      </div>
    </div>
    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
  </button>
);

const BusinessProfileModal: React.FC<{
  open: boolean;
  existing: BusinessProfile | null;
  fallbackName: string;
  businessId: string | null;
  isOwner: boolean;
  isOnline: boolean;
  integrationHealth: IntegrationHealthResponse | null;
  onClose: () => void;
  onSave: (p: BusinessProfile) => Promise<void>;
}> = ({ open, existing, fallbackName, businessId, isOwner, isOnline, integrationHealth, onClose, onSave }) => {
  const { workspaceId, user } = useApp();
  const [businessName, setBusinessName] = useState(existing?.businessName || fallbackName);
  const [tagline, setTagline] = useState(existing?.tagline || '');
  const [description, setDescription] = useState(existing?.description || '');
  const [motto, setMotto] = useState(existing?.motto || '');
  const [mission, setMission] = useState(existing?.mission || '');
  const [vision, setVision] = useState(existing?.vision || '');
  const [primaryPhone, setPrimaryPhone] = useState(existing?.primaryPhone || '');
  const [alternativePhone, setAlternativePhone] = useState(existing?.alternativePhone || '');
  const [whatsapp, setWhatsapp] = useState(existing?.whatsapp || '');
  const [email, setEmail] = useState(existing?.email || '');
  const [website, setWebsite] = useState(existing?.website || '');
  const [country, setCountry] = useState(existing?.country || 'Kenya');
  const [county, setCounty] = useState(existing?.county || '');
  const [town, setTown] = useState(existing?.town || '');
  const [neighbourhood, setNeighbourhood] = useState(existing?.neighbourhood || '');
  const [physicalAddress, setPhysicalAddress] = useState(existing?.physicalAddress || '');
  const [landmark, setLandmark] = useState(existing?.landmark || '');
  const [logoDataUrl, setLogoDataUrl] = useState<string | undefined>(existing?.logoDataUrl);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [preferredChannel, setPreferredChannel] = useState<'whatsapp' | 'sms' | 'email'>(
    existing?.communicationSettings?.preferredChannel || 'whatsapp'
  );
  const [whatsappMode, setWhatsappMode] = useState<'app_share' | 'cloud_api'>(
    existing?.communicationSettings?.whatsappMode || 'app_share'
  );
  const [requireConsent, setRequireConsent] = useState(
    existing?.communicationSettings?.requireConsentConfirmation ?? true
  );
  const [mpesaMode, setMpesaMode] = useState<'none' | 'till' | 'paybill' | 'both'>(
    existing?.mpesaSettings?.mode || 'none'
  );
  const [tillNumber, setTillNumber] = useState(existing?.mpesaSettings?.tillNumber || '');
  const [paybillNumber, setPaybillNumber] = useState(existing?.mpesaSettings?.paybillNumber || '');
  const [paybillAccountPrefix, setPaybillAccountPrefix] = useState(
    existing?.mpesaSettings?.paybillAccountPrefix || ''
  );
  const [mpesaAccountName, setMpesaAccountName] = useState(
    existing?.mpesaSettings?.accountDisplayName || ''
  );
  const [externalRiderAdvanceRequired, setExternalRiderAdvanceRequired] = useState(
    existing?.mpesaSettings?.externalRiderAdvanceRequired !== false
  );

  useEffect(() => {
    if (!open) return;
    setBusinessName(existing?.businessName || fallbackName);
    setTagline(existing?.tagline || '');
    setDescription(existing?.description || '');
    setMotto(existing?.motto || '');
    setMission(existing?.mission || '');
    setVision(existing?.vision || '');
    setPrimaryPhone(existing?.primaryPhone || '');
    setAlternativePhone(existing?.alternativePhone || '');
    setWhatsapp(existing?.whatsapp || '');
    setEmail(existing?.email || '');
    setWebsite(existing?.website || '');
    setCountry(existing?.country || 'Kenya');
    setCounty(existing?.county || '');
    setTown(existing?.town || '');
    setNeighbourhood(existing?.neighbourhood || '');
    setPhysicalAddress(existing?.physicalAddress || '');
    setLandmark(existing?.landmark || '');
    setLogoDataUrl(existing?.logoDataUrl);
    setLogoError(null);
    setPreferredChannel(existing?.communicationSettings?.preferredChannel || 'whatsapp');
    setWhatsappMode(existing?.communicationSettings?.whatsappMode || 'app_share');
    setRequireConsent(existing?.communicationSettings?.requireConsentConfirmation ?? true);
    setMpesaMode(existing?.mpesaSettings?.mode || 'none');
    setTillNumber(existing?.mpesaSettings?.tillNumber || '');
    setPaybillNumber(existing?.mpesaSettings?.paybillNumber || '');
    setPaybillAccountPrefix(existing?.mpesaSettings?.paybillAccountPrefix || '');
    setMpesaAccountName(existing?.mpesaSettings?.accountDisplayName || '');
    setExternalRiderAdvanceRequired(
      existing?.mpesaSettings?.externalRiderAdvanceRequired !== false
    );
  }, [open, existing, fallbackName]);

  const handleLogoFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    setLogoError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setLogoError('Please select a PNG, JPG, or WebP image.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 160;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          setLogoError('Could not process image in this browser.');
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const compressed = canvas.toDataURL('image/jpeg', 0.72);
        if (compressed.length > 85_000) {
          setLogoError('Logo is still too large after compression. Choose a simpler image.');
          return;
        }
        setLogoDataUrl(compressed);
      };
      img.onerror = () => setLogoError('Unable to read the selected image.');
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!businessName.trim()) return;
    await onSave({
      businessId: workspaceId,
      businessName: clampString(businessName, LIMITS.NAME_MAX),
      ...(logoDataUrl ? { logoDataUrl } : {}),
      tagline: clampString(tagline, LIMITS.NAME_MAX),
      description: clampString(description, LIMITS.DESCRIPTION_MAX),
      motto: clampString(motto, LIMITS.NAME_MAX),
      mission: clampString(mission, LIMITS.DESCRIPTION_MAX),
      vision: clampString(vision, LIMITS.DESCRIPTION_MAX),
      primaryPhone: clampString(primaryPhone, LIMITS.PHONE_MAX),
      alternativePhone: clampString(alternativePhone, LIMITS.PHONE_MAX),
      whatsapp: clampString(whatsapp, LIMITS.PHONE_MAX),
      email: clampString(email, LIMITS.EMAIL_MAX),
      website: clampString(website, LIMITS.URL_MAX),
      country: clampString(country, LIMITS.NAME_MAX) || 'Kenya',
      county: clampString(county, LIMITS.NAME_MAX),
      town: clampString(town, LIMITS.NAME_MAX),
      neighbourhood: clampString(neighbourhood, LIMITS.NAME_MAX),
      physicalAddress: clampString(physicalAddress, LIMITS.ADDRESS_MAX),
      landmark: clampString(landmark, LIMITS.ADDRESS_MAX),
      latitude: existing?.latitude ?? null,
      longitude: existing?.longitude ?? null,
      socialLinks: existing?.socialLinks || {},
      communicationSettings: {
        businessPhone: clampString(primaryPhone, LIMITS.PHONE_MAX),
        whatsappNumber: clampString(whatsapp, LIMITS.PHONE_MAX),
        whatsappVerified: false, // Verified sender status comes solely from the server-side tenant connection
        businessEmail: clampString(email, LIMITS.EMAIL_MAX),
        preferredChannel,
        whatsappMode,
        requireConsentConfirmation: requireConsent,
        updatedAt: Date.now(),
      } satisfies BusinessCommunicationSettings,
      mpesaSettings: {
        mode: mpesaMode,
        tillNumber: clampString(tillNumber, 24),
        paybillNumber: clampString(paybillNumber, 24),
        paybillAccountPrefix: clampString(paybillAccountPrefix, 24),
        accountDisplayName: clampString(mpesaAccountName, LIMITS.NAME_MAX),
        autoVerifyEnabled: existing?.mpesaSettings?.autoVerifyEnabled === true,
        externalRiderAdvanceRequired,
        updatedAt: Date.now(),
      },
      updatedAt: Date.now(),
      updatedBy: user?.uid || 'local',
    });
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Edit Business Profile"
      subtitle="Identity, contact details & service area"
      size="lg"
      footer={
        <div className="flex justify-end gap-3">
          <button type="button" onClick={onClose} className="min-h-[44px] px-5 rounded-full dp-glass-control text-sm font-semibold text-slate-700">
            Cancel
          </button>
          <button type="submit" form="biz-profile-form" className="min-h-[44px] px-6 rounded-full dp-glass-orange-cta text-sm font-bold">
            Save Profile
          </button>
        </div>
      }
    >
      <form id="biz-profile-form" onSubmit={handleSubmit} className="space-y-4">
        <div className="flex items-center gap-4 pb-3 border-b border-slate-100">
          {logoDataUrl ? (
            <img src={logoDataUrl} alt="Business logo" className="w-14 h-14 rounded-xl object-cover border border-slate-200 shrink-0" />
          ) : (
            <div className="w-14 h-14 rounded-xl bg-slate-100 text-[#0A1C3F] flex items-center justify-center shrink-0">
              <Building2 className="w-6 h-6" />
            </div>
          )}
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F] cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                Upload logo
                <input type="file" accept="image/*" onChange={handleLogoFile} className="hidden" />
              </label>
              {logoDataUrl && (
                <button
                  type="button"
                  onClick={() => setLogoDataUrl(undefined)}
                  className="text-xs text-red-600 font-medium hover:underline"
                >
                  Remove
                </button>
              )}
            </div>
            <p className="text-[0.6875rem] text-slate-500">Compressed automatically to fit securely in business settings.</p>
            {logoError && <p className="text-[0.6875rem] text-red-600 font-medium">{logoError}</p>}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Business name *</label>
            <input type="text" required value={businessName} onChange={(e) => setBusinessName(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Tagline</label>
            <input type="text" value={tagline} onChange={(e) => setTagline(e.target.value)} placeholder="Same-day Nairobi deliveries" className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Description</label>
            <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="w-full p-3.5 rounded-2xl dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Motto</label>
            <input type="text" value={motto} onChange={(e) => setMotto(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Mission</label>
            <input type="text" value={mission} onChange={(e) => setMission(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Vision</label>
            <input type="text" value={vision} onChange={(e) => setVision(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Primary phone</label>
            <input type="tel" value={primaryPhone} onChange={(e) => setPrimaryPhone(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">WhatsApp number</label>
            <input type="tel" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Business email</label>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Website</label>
            <input type="url" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Alternative phone</label>
            <input type="tel" value={alternativePhone} onChange={(e) => setAlternativePhone(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Country</label>
            <input type="text" value={country} onChange={(e) => setCountry(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">County</label>
            <input type="text" value={county} onChange={(e) => setCounty(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Town / City</label>
            <input type="text" value={town} onChange={(e) => setTown(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Neighbourhood / Area</label>
            <input type="text" value={neighbourhood} onChange={(e) => setNeighbourhood(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Physical address</label>
            <input type="text" value={physicalAddress} onChange={(e) => setPhysicalAddress(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Landmark</label>
            <input type="text" value={landmark} onChange={(e) => setLandmark(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
        </div>

        {/* Communication Settings — Multi-tenant per-business WhatsApp connection & channel config */}
        <div className="pt-4 border-t border-slate-200 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wide text-[#0A1C3F]">
                Communication Settings
              </h3>
              <p className="text-[0.6875rem] text-slate-600 mt-0.5">
                Connect this business&apos;s own isolated WhatsApp Business Account via Meta Embedded Signup, or keep using device App Share.
              </p>
            </div>
            <span
              className={`px-2 py-0.5 rounded text-[0.625rem] font-bold uppercase tracking-wide shrink-0 ${
                integrationHealth?.whatsappPlatform?.embeddedSignupConfigured
                  ? 'bg-teal-50 text-[#0F766E] border border-teal-300'
                  : 'bg-amber-50 text-amber-900 border border-amber-300'
              }`}
            >
              {integrationHealth?.whatsappPlatform?.embeddedSignupConfigured
                ? 'Embedded Signup Ready'
                : 'Platform Setup Needed'}
            </span>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-300 text-[0.6875rem] text-slate-700 space-y-1">
            <p>
              <strong>Important:</strong> Saving a WhatsApp number above does <strong>not</strong> change the sender account when using WhatsApp App Share (<code>wa.me</code>). To send from this business&apos;s verified WhatsApp number, connect its own WABA below — credentials are never shared across businesses.
            </p>
          </div>

          <WhatsAppBusinessConnectionCard
            businessId={businessId}
            businessName={businessName || fallbackName || 'this business'}
            isOwner={isOwner}
            isOnline={isOnline}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
            <div>
              <label className="block font-semibold text-[#0A1C3F] mb-1">Preferred communication channel</label>
              <GlassSelect
                value={preferredChannel}
                onChange={(val) => setPreferredChannel(val as 'whatsapp' | 'sms' | 'email')}
                ariaLabel="Preferred communication channel"
                size="sm"
                options={[
                  { value: 'whatsapp', label: 'WhatsApp' },
                  { value: 'sms', label: 'SMS' },
                  { value: 'email', label: 'Email' },
                ]}
              />
            </div>
            <div>
              <label className="block font-semibold text-[#0A1C3F] mb-1">WhatsApp sending method</label>
              <GlassSelect
                value={whatsappMode}
                onChange={(val) => setWhatsappMode(val as 'app_share' | 'cloud_api')}
                ariaLabel="WhatsApp sending method"
                size="sm"
                options={[
                  { value: 'app_share', label: 'Method A — Device WhatsApp App Share' },
                  { value: 'cloud_api', label: "Method B — This Business's Cloud API" },
                ]}
              />
            </div>
            <label className="sm:col-span-2 flex items-start gap-2 cursor-pointer text-[0.6875rem] text-slate-700">
              <input
                type="checkbox"
                checked={requireConsent}
                onChange={(e) => setRequireConsent(e.target.checked)}
                className="mt-0.5 rounded shrink-0"
              />
              <span>Require explicit recipient opt-in confirmation before sending via WhatsApp Business Cloud API.</span>
            </label>
          </div>
        </div>

        {/* Business M-Pesa Till / Paybill Settings */}
        <div className="pt-4 border-t border-slate-200/80 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#0A1C3F]">
                M-Pesa Payment Receiving (Till / Paybill)
              </h4>
              <p className="text-[0.6875rem] text-slate-600 mt-0.5">
                Customers paying for external-rider deliveries should pay directly into your business Till or Paybill.
              </p>
            </div>
            <span className="px-2 py-0.5 rounded text-[0.625rem] font-bold uppercase tracking-wide shrink-0 bg-amber-50 text-amber-900 border border-amber-300">
              {existing?.mpesaSettings?.autoVerifyEnabled ? 'Auto-Verify On' : 'Manual Verification'}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="sm:col-span-2">
              <label className="block font-semibold text-[#0A1C3F] mb-1">Receiving option</label>
              <GlassSelect
                value={mpesaMode}
                onChange={(val) => setMpesaMode(val as 'none' | 'till' | 'paybill' | 'both')}
                ariaLabel="M-Pesa receiving option"
                size="sm"
                options={[
                  { value: 'none', label: 'Not configured yet' },
                  { value: 'till', label: 'Buy Goods Till Number' },
                  { value: 'paybill', label: 'Paybill Number' },
                  { value: 'both', label: 'Both Till & Paybill' },
                ]}
              />
            </div>
            {(mpesaMode === 'till' || mpesaMode === 'both') && (
              <div>
                <label className="block font-semibold text-[#0A1C3F] mb-1">Till Number</label>
                <input
                  value={tillNumber}
                  onChange={(e) => setTillNumber(e.target.value)}
                  placeholder="e.g. 5210482"
                  className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white/90 text-[#0A1C3F]"
                />
              </div>
            )}
            {(mpesaMode === 'paybill' || mpesaMode === 'both') && (
              <>
                <div>
                  <label className="block font-semibold text-[#0A1C3F] mb-1">Paybill Number</label>
                  <input
                    value={paybillNumber}
                    onChange={(e) => setPaybillNumber(e.target.value)}
                    placeholder="e.g. 247247"
                    className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white/90 text-[#0A1C3F]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#0A1C3F] mb-1">Account Prefix (optional)</label>
                  <input
                    value={paybillAccountPrefix}
                    onChange={(e) => setPaybillAccountPrefix(e.target.value)}
                    placeholder="e.g. DP"
                    className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white/90 text-[#0A1C3F]"
                  />
                </div>
              </>
            )}
            {mpesaMode !== 'none' && (
              <div>
                <label className="block font-semibold text-[#0A1C3F] mb-1">Account Display Name</label>
                <input
                  value={mpesaAccountName}
                  onChange={(e) => setMpesaAccountName(e.target.value)}
                  placeholder={businessName || 'Your Business Name'}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white/90 text-[#0A1C3F]"
                />
              </div>
            )}
            <label className="sm:col-span-2 flex items-start gap-2 cursor-pointer text-[0.6875rem] text-slate-700">
              <input
                type="checkbox"
                checked={externalRiderAdvanceRequired}
                onChange={(e) => setExternalRiderAdvanceRequired(e.target.checked)}
                className="mt-0.5 rounded shrink-0"
              />
              <span>Require verified advance payment to this business account before dispatching an external rider.</span>
            </label>
          </div>
          <p className="text-[0.6875rem] text-slate-600">
            Typed M-Pesa references are always marked <strong>Awaiting Verification</strong> until confirmed by your business or a connected M-Pesa API.
          </p>
        </div>
      </form>
    </ModalSheet>
  );
};

const SetDepotLocationModal: React.FC<{
  open: boolean;
  existing: DepotLocation | null;
  onClose: () => void;
  onSave: (depot: DepotLocation) => Promise<void>;
}> = ({ open, existing, onClose, onSave }) => {
  const { workspaceId, user } = useApp();
  const [label, setLabel] = useState(existing?.label || 'Main Dispatch Depot');
  const [address, setAddress] = useState(existing?.address || '');
  const [coords, setCoords] = useState<{ latitude: number; longitude: number; accuracyMeters: number | null; source: 'gps' | 'manual' | 'search' } | null>(
    existing
      ? {
          latitude: existing.latitude,
          longitude: existing.longitude,
          accuracyMeters: existing.accuracyMeters,
          source: existing.source,
        }
      : null
  );
  const [loadingGps, setLoadingGps] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GeocodingResult[]>([]);

  useEffect(() => {
    if (!open) return;
    setLabel(existing?.label || 'Main Dispatch Depot');
    setAddress(existing?.address || '');
    setCoords(
      existing
        ? {
            latitude: existing.latitude,
            longitude: existing.longitude,
            accuracyMeters: existing.accuracyMeters,
            source: existing.source,
          }
        : null
    );
    setMessage(null);
    setResults([]);
  }, [open, existing]);

  const useGps = async () => {
    setLoadingGps(true);
    setMessage(null);
    const res = await captureFreshGpsFix();
    setLoadingGps(false);
    if (res.fix) {
      setCoords({
        latitude: res.fix.latitude,
        longitude: res.fix.longitude,
        accuracyMeters: res.fix.accuracyMeters,
        source: 'gps',
      });
    } else if (res.error) {
      setMessage(res.error.message);
    }
  };

  const handleSearch = async () => {
    setMessage(null);
    const res = await searchPlaces(query);
    setResults(res.results);
    if (res.error) setMessage(res.error);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!coords) return;
    await onSave({
      businessId: workspaceId,
      latitude: coords.latitude,
      longitude: coords.longitude,
      accuracyMeters: coords.accuracyMeters,
      label: clampString(label, LIMITS.NAME_MAX) || 'Main Dispatch Depot',
      address: clampString(address, LIMITS.ADDRESS_MAX),
      source: coords.source,
      updatedAt: Date.now(),
      updatedBy: user?.uid || 'local',
    });
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Set Depot Location"
      subtitle="Permanent route starting point · never moves automatically with your phone"
      size="lg"
      footer={
        <div className="flex justify-end gap-3">
          <button type="button" onClick={onClose} className="min-h-[44px] px-5 rounded-full dp-glass-control text-sm font-semibold text-slate-700">
            Cancel
          </button>
          <button
            type="submit"
            form="depot-form"
            disabled={!coords}
            className="min-h-[44px] px-6 rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-50"
          >
            Save Depot Location
          </button>
        </div>
      }
    >
      <form id="depot-form" onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Depot label</label>
            <input type="text" value={label} onChange={(e) => setLabel(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Depot address</label>
            <input type="text" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Road, warehouse, gate" className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <button
            type="button"
            disabled={loadingGps}
            onClick={() => void useGps()}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 rounded-full dp-glass-navy-cta text-xs font-semibold shrink-0"
          >
            {loadingGps ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Crosshair className="w-3.5 h-3.5" />}
            Use Current GPS
          </button>
          <div className="flex flex-1 gap-2">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSearch();
                }
              }}
              placeholder="Search depot location..."
              className="flex-1 h-10 px-4 rounded-full dp-glass-input text-xs"
            />
            <button type="button" onClick={() => void handleSearch()} className="px-4 h-10 rounded-full dp-glass-control text-xs font-semibold">
              Search
            </button>
          </div>
        </div>

        {message && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">{message}</p>}
        {results.length > 0 && (
          <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-36 overflow-y-auto">
            {results.map((r) => (
              <button
                key={r.placeId}
                type="button"
                onClick={() => {
                  setCoords({ latitude: r.latitude, longitude: r.longitude, accuracyMeters: null, source: 'search' });
                  setResults([]);
                }}
                className="w-full text-left px-3 py-2 text-xs hover:bg-slate-50"
              >
                <div className="font-semibold text-[#0A1C3F]">{r.shortName}</div>
                <div className="text-[0.6875rem] text-slate-500 truncate">{r.displayName}</div>
              </button>
            ))}
          </div>
        )}

        <MapView
          draggablePin={coords ? { latitude: coords.latitude, longitude: coords.longitude } : null}
          allowTapToPlace
          onPinMove={(lat, lng) =>
            setCoords({ latitude: lat, longitude: lng, accuracyMeters: null, source: 'manual' })
          }
          heightClass="h-60"
        />
        <p className="text-[0.6875rem] font-mono text-slate-600 tabular-nums">
          {coords
            ? `Selected depot: ${formatCoords(coords.latitude, coords.longitude)}${coords.accuracyMeters ? ` (±${coords.accuracyMeters} m)` : ''}`
            : 'Use GPS, search a location, or tap on the map to place the depot pin.'}
        </p>
      </form>
    </ModalSheet>
  );
};

const PERMISSION_LABELS: { key: keyof StaffPermissions; label: string; help: string }[] = [
  { key: 'canManageCustomers', label: 'Manage customers & pins', help: 'Add, edit, pin, and delete customers' },
  { key: 'canManageProducts', label: 'Manage products', help: 'Create and edit product catalog and prices' },
  { key: 'canManageInventory', label: 'Manage inventory & stock movements', help: 'Record opening stock, purchases, returns, damage, and adjustments' },
  { key: 'canManageSales', label: 'Record sales', help: 'Create cash, M-Pesa, bank, or credit sales' },
  { key: 'canUsePos', label: 'Use POS mode', help: 'Access fast checkout POS screen without changing pricing or settings' },
  { key: 'canManageOrders', label: 'Create & manage orders', help: 'Create customer orders and linked deliveries' },
  { key: 'canManageExpenses', label: 'Manage expenses', help: 'Record, filter, and edit business expense entries and receipts' },
  { key: 'canImportCsv', label: 'Import / export CSV data', help: 'Bulk import products, customers, and historical sales' },
  { key: 'canManageDeliveries', label: 'Manage deliveries', help: 'Create and update delivery records' },
  { key: 'canDispatchRiders', label: 'Dispatch & reassign riders', help: 'Broadcast or assign deliveries to riders' },
  { key: 'canEditBusinessProfile', label: 'Edit business profile', help: 'Update business name, logo, and contacts' },
  { key: 'canViewReports', label: 'View operational reports', help: 'Access order and delivery totals and history' },
  { key: 'canViewFinancialReports', label: 'View financial & profit reports', help: 'Access COGS, gross profit, expenses, operating profit, and inventory value' },
];

const StaffPermissionsModal: React.FC<{
  member: BusinessMembership;
  onClose: () => void;
  onSave: (perms: StaffPermissions, hasRiderAccess: boolean) => Promise<void>;
}> = ({ member, onClose, onSave }) => {
  const [perms, setPerms] = useState<StaffPermissions>(() => ({
    canManageCustomers: member.permissions?.canManageCustomers === true,
    canManageProducts: member.permissions?.canManageProducts === true,
    canManageSales: member.permissions?.canManageSales === true,
    canManageOrders: member.permissions?.canManageOrders === true,
    canManageDeliveries: member.permissions?.canManageDeliveries === true,
    canDispatchRiders: member.permissions?.canDispatchRiders === true,
    canEditBusinessProfile: member.permissions?.canEditBusinessProfile === true,
    canViewReports: member.permissions?.canViewReports === true,
    canUsePos: member.permissions?.canUsePos === true,
    canManageInventory: member.permissions?.canManageInventory === true,
    canManageExpenses: member.permissions?.canManageExpenses === true,
    canImportCsv: member.permissions?.canImportCsv === true,
    canViewFinancialReports: member.permissions?.canViewFinancialReports === true,
  }));
  const [hasRiderAccess, setHasRiderAccess] = useState(Boolean(member.hasRiderAccess));
  const [saving, setSaving] = useState(false);

  const togglePerm = (key: keyof StaffPermissions) => {
    setPerms((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <ModalSheet
      open
      onClose={onClose}
      title={`Permissions · ${member.displayName}`}
      subtitle={member.email}
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] px-5 rounded-full dp-glass-control text-xs font-semibold text-slate-700"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSave(perms, hasRiderAccess);
              } finally {
                setSaving(false);
              }
            }}
            className="min-h-[42px] px-5 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Permissions'}
          </button>
        </div>
      }
    >
      <div className="divide-y divide-slate-100">
        <label className="py-3 flex items-start justify-between gap-3 cursor-pointer bg-orange-50/40 px-2 rounded-lg mb-1">
          <div>
            <p className="text-xs font-bold text-[#0A1C3F]">Allow rider delivery assignments</p>
            <p className="text-[0.6875rem] text-slate-600">
              Lets this staff member also be selected as a rider for deliveries (Staff and Rider).
            </p>
          </div>
          <input
            type="checkbox"
            checked={hasRiderAccess}
            onChange={(e) => setHasRiderAccess(e.target.checked)}
            className="mt-1 rounded shrink-0"
          />
        </label>
        {PERMISSION_LABELS.map(({ key, label, help }) => (
          <label key={key} className="py-3 flex items-start justify-between gap-3 cursor-pointer">
            <div>
              <p className="text-xs font-semibold text-[#0A1C3F]">{label}</p>
              <p className="text-[0.6875rem] text-slate-500">{help}</p>
            </div>
            <input
              type="checkbox"
              checked={Boolean(perms[key])}
              onChange={() => togglePerm(key)}
              className="mt-1 rounded shrink-0"
            />
          </label>
        ))}
      </div>
    </ModalSheet>
  );
};

const EditMemberContactModal: React.FC<{
  member: BusinessMembership;
  onClose: () => void;
  onSave: (updates: { displayName: string; phone: string; operationalArea: string }) => Promise<void>;
}> = ({ member, onClose, onSave }) => {
  const [displayName, setDisplayName] = useState(member.displayName);
  const [phone, setPhone] = useState(member.phone || '');
  const [operationalArea, setOperationalArea] = useState(member.operationalArea || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <ModalSheet
      open
      onClose={onClose}
      title={`Edit Contact · ${member.displayName}`}
      subtitle={member.email}
      size="sm"
      footer={
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] px-5 rounded-full dp-glass-control text-xs font-semibold text-slate-700"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || !displayName.trim()}
            onClick={async () => {
              setSaving(true);
              setError(null);
              try {
                await onSave({ displayName: displayName.trim(), phone: phone.trim(), operationalArea: operationalArea.trim() });
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Unable to save contact details.');
              } finally {
                setSaving(false);
              }
            }}
            className="min-h-[42px] px-5 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Contact'}
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-xs">
        {error && (
          <p className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-700">{error}</p>
        )}
        <div>
          <label className="block font-semibold text-[#0A1C3F] mb-1">Full name</label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full h-10 px-4 rounded-full dp-glass-input"
          />
        </div>
        <div>
          <label className="block font-semibold text-[#0A1C3F] mb-1">Mobile phone (Kenya E.164)</label>
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="0712 345 678 or +254712345678"
            className="w-full h-10 px-4 rounded-full dp-glass-input"
          />
        </div>
        <div>
          <label className="block font-semibold text-[#0A1C3F] mb-1">Operational area (optional)</label>
          <input
            type="text"
            value={operationalArea}
            onChange={(e) => setOperationalArea(e.target.value)}
            placeholder="e.g. Westlands, Kilimani"
            className="w-full h-10 px-4 rounded-full dp-glass-input"
          />
        </div>
      </div>
    </ModalSheet>
  );
};

