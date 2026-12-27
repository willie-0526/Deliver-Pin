import React, { useState } from 'react';
import { Building2, Check, KeyRound, Loader2, LogOut, Mail, X } from 'lucide-react';
import { DeliverPinIcon, DeliverPinWordmark } from '../../components/BrandMark';
import { GlassSelect } from '../../components/GlassSelect';
import { useApp } from '../../core/AppContext';
import { validateInvitationCode } from '../../core/integrationClient';
import { normalizeInviteCode } from '../../core/invitations';
import type { InvitationPreview } from '../../core/types';

interface BusinessOnboardingViewProps {
  onInviteCodeValidated?: (rawCode: string, preview: InvitationPreview) => void;
}

export const BusinessOnboardingView: React.FC<BusinessOnboardingViewProps> = ({
  onInviteCodeValidated,
}) => {
  const { user, pendingInvitations, createBusiness, acceptInvitation, declineInvitation, signOutUser } =
    useApp();

  const [name, setName] = useState('');
  const [category, setCategory] = useState('General Retail');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState(user?.email || '');
  const [country, setCountry] = useState('Kenya');
  const [county, setCounty] = useState('');
  const [town, setTown] = useState('');
  const [neighbourhood, setNeighbourhood] = useState('');
  const [physicalAddress, setPhysicalAddress] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actingInvId, setActingInvId] = useState<string | null>(null);

  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [validatingCode, setValidatingCode] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);

  const handleValidateCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeInviteCode(inviteCodeInput);
    if (!normalized) {
      setCodeError('Enter a valid invitation code in the format DPIN-XXXX-XXXX.');
      return;
    }
    setCodeError(null);
    setValidatingCode(true);
    try {
      const res = await validateInvitationCode(normalized);
      if (!res.ok || !res.preview) {
        setCodeError(res.error || 'Could not validate this invitation code.');
        return;
      }
      setInviteCodeInput('');
      onInviteCodeValidated?.(normalized, res.preview);
    } finally {
      setValidatingCode(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Business name is required.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await createBusiness({
        name: name.trim(),
        category,
        phone: phone.trim(),
        email: email.trim() || user?.email || '',
        country: country.trim() || 'Kenya',
        county: county.trim(),
        town: town.trim(),
        neighbourhood: neighbourhood.trim(),
        physicalAddress: physicalAddress.trim(),
        description: description.trim(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create business.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="h-[100dvh] overflow-y-auto overscroll-contain dp-atmosphere flex flex-col">
      <header className="mx-3 mt-3 px-4 py-3 rounded-[22px] dp-glass-navy text-white flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <DeliverPinIcon size={32} elevated />
          <DeliverPinWordmark onDark size="md" />
        </div>
        <button
          type="button"
          onClick={() => void signOutUser()}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/90 hover:text-white px-3.5 py-2 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign out
        </button>
      </header>

      <main className="flex-1 w-full max-w-2xl mx-auto p-4 sm:p-8 space-y-5">
        <div className="px-1">
          <h1 className="text-2xl font-bold text-[#0A1C3F] tracking-tight">Set up your DeliverPin business</h1>
          <p className="text-sm text-slate-600 mt-1">
            Signed in as <span className="font-semibold text-[#0A1C3F]">{user?.email}</span>. Create your business to become its Owner, or accept an invitation from your team.
          </p>
        </div>

        {pendingInvitations.length > 0 && (
          <section className="rounded-[26px] dp-glass-prominent p-5 space-y-3">
            <div className="flex items-center gap-2 text-[#0A1C3F] font-bold text-sm">
              <Mail className="w-4 h-4 text-[#FF6B00]" />
              Pending business invitations ({pendingInvitations.length})
            </div>
            <div className="divide-y divide-slate-200/60">
              {pendingInvitations.map((inv) => (
                <div key={inv.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#0A1C3F]">{inv.businessName}</p>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Role:{' '}
                      <span className="font-medium text-slate-800">
                        {inv.role === 'rider' ? 'Rider' : inv.hasRiderAccess ? 'Staff and Rider' : 'Staff'}
                      </span>{' '}
                      · Invited by {inv.invitedByName}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={actingInvId === inv.id}
                      onClick={async () => {
                        setActingInvId(inv.id);
                        setError(null);
                        try {
                          await acceptInvitation(inv);
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Unable to accept invitation.');
                        } finally {
                          setActingInvId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-60"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Accept
                    </button>
                    <button
                      type="button"
                      disabled={actingInvId === inv.id}
                      onClick={async () => {
                        setActingInvId(inv.id);
                        await declineInvitation(inv);
                        setActingInvId(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full dp-glass-control text-slate-700 text-xs font-semibold"
                    >
                      <X className="w-3.5 h-3.5" />
                      Decline
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="rounded-[26px] dp-glass-prominent p-5 space-y-3">
          <div className="flex items-center gap-2 text-[#0A1C3F] font-bold text-sm">
            <KeyRound className="w-4 h-4 text-[#FF6B00]" />
            Have an invitation code?
          </div>
          <p className="text-xs text-slate-600">
            If your business owner shared a DeliverPin code (for example,{' '}
            <span className="font-mono font-semibold text-[#0A1C3F]">DPIN-XXXX-XXXX</span>), enter it below to join their team.
          </p>
          <form onSubmit={handleValidateCode} className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={inviteCodeInput}
              onChange={(e) => {
                setInviteCodeInput(e.target.value.toUpperCase());
                if (codeError) setCodeError(null);
              }}
              placeholder="DPIN-XXXX-XXXX"
              aria-label="Invitation code"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              maxLength={16}
              className="flex-1 h-11 px-4 rounded-full dp-glass-input font-mono text-sm uppercase tracking-wider text-[#0A1C3F]"
            />
            <button
              type="submit"
              disabled={validatingCode || !inviteCodeInput.trim()}
              className="h-11 px-5 rounded-full dp-glass-navy-cta text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
            >
              {validatingCode && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {validatingCode ? 'Checking…' : 'Verify Code'}
            </button>
          </form>
          {codeError && (
            <p className="text-xs text-red-700 bg-red-50/90 border border-red-200 rounded-2xl px-3.5 py-2 font-medium">
              {codeError}
            </p>
          )}
        </section>

        <form onSubmit={handleCreate} className="rounded-[26px] dp-glass-prominent p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 text-[#0A1C3F] font-bold text-base">
            <Building2 className="w-5 h-5 text-[#FF6B00]" />
            Create a new business
          </div>

          {error && (
            <div className="p-3 rounded-2xl bg-red-50/90 border border-red-200 text-xs text-red-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Business name *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Savanna Fresh Supplies"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Category</label>
              <GlassSelect
                value={category}
                onChange={setCategory}
                ariaLabel="Business category"
                options={[
                  'General Retail',
                  'Wholesale & Distribution',
                  'Food & Beverage',
                  'Grocery & Fresh Produce',
                  'Hardware & Construction',
                  'Pharmacy & Healthcare',
                  'Courier & Logistics',
                  'Other',
                ].map((label) => ({ value: label, label }))}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Phone number</label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="07XX XXX XXX"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Business email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="orders@example.co.ke"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Country</label>
              <input
                type="text"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">County</label>
              <input
                type="text"
                value={county}
                onChange={(e) => setCounty(e.target.value)}
                placeholder="e.g. Nairobi, Mombasa, Kisumu"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Town / City</label>
              <input
                type="text"
                value={town}
                onChange={(e) => setTown(e.target.value)}
                placeholder="e.g. Nairobi"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Neighbourhood / Area</label>
              <input
                type="text"
                value={neighbourhood}
                onChange={(e) => setNeighbourhood(e.target.value)}
                placeholder="e.g. Kilimani"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Physical address</label>
              <input
                type="text"
                value={physicalAddress}
                onChange={(e) => setPhysicalAddress(e.target.value)}
                placeholder="Street, building, unit"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Description (optional)</label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Short summary of what your business supplies or delivers"
                className="w-full p-3.5 rounded-2xl dp-glass-input text-sm"
              />
            </div>
          </div>

          <p className="text-xs text-slate-600">
            Any customer locations you already saved on this device will be migrated safely into your new business while keeping their original IDs and details.
          </p>

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[48px] rounded-full dp-glass-orange-cta font-bold text-sm transition-all disabled:opacity-60"
          >
            {submitting ? 'Creating business...' : 'Create Business'}
          </button>
        </form>
      </main>
    </div>
  );
};
