import React, { useState } from 'react';
import { Building2, Link2Off, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { leadService } from '../services/leadService';
import CorporateClientPicker, { type CorporateClientSelection } from './CorporateClientPicker';
import type { Lead } from '../../shared/types';

/**
 * CorporateLinkCard — the corporate client link on Lead360 (065;
 * clear/re-link added in the polish batch).
 * ------------------------------------------------------------------
 * The link was sticky once set (the upsert COALESCE-preserves it and
 * the edit form could only re-pick). This card is the explicit
 * mechanism: editors (leads.edit — the server re-checks) can CHANGE
 * the linked company (same picker as Add Lead) or CLEAR the link.
 * Clearing also resets a corporate Source to 'Unknown' server-side
 * (a corporate source without a client would fail the create rule
 * on the next save) and the lead leaves the corporate list.
 *
 * Rendered only when the lead carries a link or its Source is the
 * corporate source — ordinary leads stay uncluttered. No fake
 * success: local state changes only after the API resolves.
 */

// Mirrors CORPORATE_SOURCE in LeadGenerate.tsx / the server's
// CorporateClientsService (migration 065 seeds the Source option).
const CORPORATE_SOURCE = 'Corporate Client Group Insurance';

interface CorporateLinkCardProps {
  lead: Lead;
  canEdit: boolean;
  onChanged: (patch: { corporateClientCode: string | null; corporateClientName: string | null; source: string }) => void;
}

export default function CorporateLinkCard({ lead, canEdit, onChanged }: CorporateLinkCardProps) {
  const code = String(lead.corporateClientCode || '').trim();
  const name = String(lead.corporateClientName || '').trim();
  const isCorporateSource = String(lead.source || '') === CORPORATE_SOURCE;

  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState<CorporateClientSelection | null>(
    code ? { code, name } : null,
  );
  const [manualCode, setManualCode] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [saving, setSaving] = useState(false);

  if (!code && !isCorporateSource) return null;

  const saveLink = async () => {
    const nextCode = (selection?.code || manualCode.trim()).slice(0, 50);
    if (!nextCode) {
      toast.error('Select the corporate client first.');
      return;
    }
    setSaving(true);
    try {
      const result = await leadService.setCorporateLink(lead.id, nextCode, selection?.name || '');
      onChanged(result);
      setEditing(false);
      setConfirmClear(false);
      toast.success('Corporate client updated.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not update the corporate client.');
    } finally {
      setSaving(false);
    }
  };

  const clearLink = async () => {
    setSaving(true);
    try {
      const result = await leadService.setCorporateLink(lead.id, null);
      onChanged(result);
      setEditing(false);
      setConfirmClear(false);
      setSelection(null);
      setManualCode('');
      toast.success('Corporate link cleared.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not clear the corporate link.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-sm border border-slate-100 shadow-sm p-6">
      <h3 className="text-sm font-black uppercase tracking-[0.14em] text-slate-700 mb-1">Corporate Client</h3>
      <p className="text-[11px] text-slate-400 mb-4">
        Group-insurance company this lead belongs to — tracked on the Corporate Group Lead page.
      </p>

      {code ? (
        <div className="flex items-center gap-3">
          <span className="w-9 h-9 rounded-full bg-[#978C21]/10 text-[#978C21] flex items-center justify-center shrink-0">
            <Building2 className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-bold text-slate-900 truncate">{name || code}</p>
            <p className="text-[11px] font-mono text-slate-500">{code}</p>
          </div>
        </div>
      ) : (
        <p className="text-xs text-slate-500">No corporate client linked to this lead.</p>
      )}

      {canEdit && !editing && !confirmClear && (
        <div className="flex flex-wrap gap-2 mt-4">
          <button
            type="button"
            onClick={() => { setSelection(code ? { code, name } : null); setEditing(true); }}
            className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-sm border border-slate-200 text-slate-700 hover:border-[#978C21] cursor-pointer bg-white"
          >
            <Pencil className="w-3.5 h-3.5" /> {code ? 'Change client' : 'Link client'}
          </button>
          {code && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-sm border border-slate-200 text-slate-700 hover:border-red-300 hover:text-red-600 cursor-pointer bg-white"
            >
              <Link2Off className="w-3.5 h-3.5" /> Clear link
            </button>
          )}
        </div>
      )}

      {canEdit && confirmClear && (
        <div className="mt-4 border border-red-100 bg-red-50/50 rounded-sm p-3">
          <p className="text-xs text-slate-600">
            Clear the corporate link? The lead leaves the Corporate Group Lead list
            {isCorporateSource ? ' and its Source resets to Unknown' : ''}.
          </p>
          <div className="flex gap-2 mt-3">
            <button
              type="button"
              disabled={saving}
              onClick={clearLink}
              className="text-xs font-bold px-3 py-2 rounded-sm bg-red-600 text-white disabled:opacity-50 cursor-pointer"
            >
              {saving ? 'Clearing…' : 'Yes, clear link'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => setConfirmClear(false)}
              className="text-xs font-bold px-3 py-2 rounded-sm border border-slate-200 text-slate-700 disabled:opacity-50 cursor-pointer bg-white"
            >
              Keep link
            </button>
          </div>
        </div>
      )}

      {canEdit && editing && (
        <div className="mt-4 space-y-3">
          <CorporateClientPicker
            value={selection}
            onChange={setSelection}
            manualCode={manualCode}
            onManualCodeChange={setManualCode}
            disabled={saving}
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={saveLink}
              className="text-xs font-bold px-3 py-2 rounded-sm bg-[#978C21] text-white disabled:opacity-50 cursor-pointer"
            >
              {saving ? 'Saving…' : 'Save client'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => setEditing(false)}
              className="text-xs font-bold px-3 py-2 rounded-sm border border-slate-200 text-slate-700 disabled:opacity-50 cursor-pointer bg-white"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
