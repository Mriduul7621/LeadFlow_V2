import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CalendarClock, FileText, Search, Target } from 'lucide-react';
import { toast } from 'sonner';
import { leadService, FollowUpQueuedOfflineError, type MatchedPolicy } from '../services/leadService';
import { isFaMismatch, policyMatchToConvertedFields } from '../utils/policyLookupFill';
import WhatsAppAction from '../components/WhatsAppAction';
import { metadataService } from '../../metadata/services/metadataService';
import { preloadLeadStatuses, getLeadStatusColorClasses } from '../../workflow/utils/leadStatusMeta';
import { useTranslation } from '../../shared/utils/translations';
import { cn } from '../../../lib/utils';
import { LEAD_STAGE_RULES, validateLeadStatusFieldsWithRules, type StageRule } from '../utils/leadStatusRules';
import { normalizeStatusKey } from '../../shared/utils/statusFieldRules';
import type { Lead } from '../../shared/types';
import DateField from '../../shared/components/DateField';

/**
 * LeadUpdate — the agent's "Update Lead" tracking form.
 * ------------------------------------------------------------------
 * This is the dynamic business flow the app was designed around:
 *
 *   - Every status change goes through this one form.
 *   - A brand new lead starts at the dictionary's untouched state; from
 *     there the agent moves it forward.
 *   - Interested              → a mandatory "Next Action" appears
 *     (Need Follow-Up / Meeting Fixed / Proposal Sent / Not Interested).
 *   - Need Follow-Up          → date & time picker (maps to the
 *     dictionary status "Follow-up Set").
 *   - Meeting Fixed           → date & time picker (+ meeting type), and
 *     the meeting is mirrored onto the Task Calendar.
 *   - Proposal Sent           → product, sum assured, projected FYCP.
 *   - Converted               → product, sum assured, collected FYCP.
 *     The agent can enter a Proposal No / Policy No and look the policy
 *     up in the retail sales sheet (PR sync) to auto-fill those fields
 *     from real policy data; manual entry always stays available.
 *   - Not Interested          → a loss reason is mandatory.
 *   - Every other open status → a next follow-up date is mandatory
 *     (Must Batch A, 2026-12-04): New / Contacted / No Response /
 *     Busy / Meeting Completed / Pipeline Locked — and Proposal
 *     Sent alongside its fields — so no save can park a lead
 *     dateless. Meeting Fixed's meeting date is its next action.
 *   - Remarks                 → always available, for every update —
 *     the server appends every change (with actor & timestamp) to the
 *     lead's immutable history, so the full trail is preserved.
 *
 * The status vocabulary is never hardcoded: it comes from the canonical
 * FollowUpStatus dictionary (admin-configurable via the metadata engine),
 * which is exactly what the server validates against.
 */

const NEED_FOLLOW_UP = 'Need Follow-Up';
const MEETING_FIXED = 'Meeting Fixed';
const PROPOSAL_SENT = 'Proposal Sent';
const NOT_INTERESTED = 'Not Interested';
const FOLLOW_UP_SET = 'Follow-up Set';

/** Next-action choices offered once a lead is marked Interested. */
const NEXT_ACTIONS = [NEED_FOLLOW_UP, MEETING_FIXED, PROPOSAL_SENT, NOT_INTERESTED] as const;
type NextAction = (typeof NEXT_ACTIONS)[number];

/** Maps a Next Action choice to the canonical dictionary status. */
function statusForNextAction(action: NextAction): string {
  if (action === NEED_FOLLOW_UP) return FOLLOW_UP_SET;
  return action;
}

const inputCls =
  'w-full rounded-xl border border-stone-200 bg-stone-50 px-4 py-3 text-sm font-medium text-stone-800 outline-none transition focus:border-[#978C21] focus:ring-2 focus:ring-[#978C21]/20';
const labelCls = 'mb-1.5 block text-[11px] font-black uppercase tracking-widest text-stone-500';
const errCls = 'mt-1 text-xs font-semibold text-rose-500';

/** A translation key the `t()` helper accepts. */
type TranslationKey = Parameters<ReturnType<typeof useTranslation>['t']>[0];

/** API field name -> the form's local error key. */
const FORM_ERROR_KEY_BY_API_FIELD: Record<string, string> = {
  nextFollowUpDate: 'followUpAt',
  meetingDate: 'meetingAt',
  productName: 'productName',
  sumAssured: 'sumAssured',
  projectedNCP: 'projectedNCP',
  collectedNCP: 'collectedNCP',
  lossReason: 'lossReason',
};

/** API field name -> translation key (falls back to the API's own sentence). */
const FORM_MESSAGE_KEY_BY_API_FIELD: Record<string, string> = {
  nextFollowUpDate: 'updErrFollowUpDate',
  meetingDate: 'updErrMeetingDate',
  productName: 'updErrProduct',
  sumAssured: 'updErrSumAssured',
  projectedNCP: 'updErrProjectedNCP',
  collectedNCP: 'updErrCollectedNCP',
  lossReason: 'updErrLossReason',
};

/**
 * yyyy-MM-ddTHH:mm for the DateField datetime value, derived from a real
 * instant (the lead's own next follow-up when the server has one).
 *
 * F10: the form used to pre-fill BOTH the follow-up and the meeting picker
 * with "now + 1 hour". An operator who did not notice saved a meeting at a
 * time nobody agreed to, and the value then flowed into the Task Calendar.
 * An appointment time is data about the real world — the form must not invent
 * it. Fields start empty and the per-status rule (F6) refuses to save without
 * them; when the lead already has a next follow-up, that real value is used.
 */
function localDateTimeValue(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function LeadUpdate() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { t } = useTranslation();

  const [lead, setLead] = useState<Lead | null>(null);
  const [loadingLead, setLoadingLead] = useState(true);

  const [statusList, setStatusList] = useState<string[]>([]);
  const [status, setStatus] = useState('');
  const [nextAction, setNextAction] = useState<NextAction | ''>('');

  const [followUpAt, setFollowUpAt] = useState('');
  const [meetingAt, setMeetingAt] = useState('');
  const [meetingType, setMeetingType] = useState('');
  const [productName, setProductName] = useState('');
  const [sumAssured, setSumAssured] = useState('');
  const [projectedNCP, setProjectedNCP] = useState('');
  const [collectedNCP, setCollectedNCP] = useState('');
  const [lossReason, setLossReason] = useState('');
  const [remarks, setRemarks] = useState('');

  // PR sync — policy lookup for the Converted flow. The match is live
  // state only: it auto-fills the fields below, and is stored with the
  // save as the matched policy reference. Editing the key after a match
  // clears it (stale); a failed lookup never touches the fields, so
  // manual entry keeps working exactly as before.
  const [policyKey, setPolicyKey] = useState('');
  const [matchedPolicy, setMatchedPolicy] = useState<MatchedPolicy | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState('');

  const [products, setProducts] = useState<string[]>([]);
  // Suggestions merge dictionary 'Product' values with the lead's current product;
  // the input itself is free-text so an unconfigured dictionary cannot block submission.
  const productSuggestions = Array.from(
    new Set([...products, lead?.productName || ''].filter((v): v is string => !!v)),
  );
  const [meetingTypes, setMeetingTypes] = useState<string[]>([]);
  const [lossReasons, setLossReasons] = useState<string[]>([]);
  // DZ-6: the effective stage rules the server enforces, fetched once on
  // mount. Null while loading OR when the read failed — validation then
  // uses the code-default table (exactly the server's fallback), so the
  // form is never left unguarded and never blocked by a rules read.
  const [stageRules, setStageRules] = useState<StageRule[] | null>(null);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingLead(true);
      try {
        const [fetched, statuses] = await Promise.all([
          id ? leadService.getLead(decodeURIComponent(id)) : Promise.resolve(null),
          preloadLeadStatuses(),
        ]);
        if (cancelled) return;
        setLead(fetched);
        const values = statuses.map((s) => s.value).filter(Boolean);
        setStatusList(values);
        if (fetched?.currentStatus && values.includes(fetched.currentStatus)) {
          setStatus(fetched.currentStatus);
        }
        // Real data only: the lead's existing next follow-up, never an
        // invented "now + 1 hour" (F10).
        if (fetched) {
          const existing = (fetched as any).nextFollowUpDate || (fetched as any).nextFollowUpAt || '';
          if (existing) setFollowUpAt(localDateTimeValue(String(existing)));
        }
      } finally {
        if (!cancelled) setLoadingLead(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [p, m, l, rules] = await Promise.all([
        metadataService.getActiveValues('Product').catch(() => [] as string[]),
        metadataService.getActiveValues('MeetingType').catch(() => [] as string[]),
        metadataService.getActiveValues('LossReason').catch(() => [] as string[]),
        leadService.getStageRules(),
      ]);
      if (cancelled) return;
      setProducts(p);
      setMeetingTypes(m);
      setLossReasons(l);
      if (rules) setStageRules(rules.rules);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** The status that will actually be persisted (Interested resolves via Next Action). */
  const effectiveStatus = useMemo(() => {
    if (status === 'Interested') {
      return nextAction ? statusForNextAction(nextAction as NextAction) : '';
    }
    return status;
  }, [status, nextAction]);

  const needsNextAction = status === 'Interested';
  // Must Batch A (2026-12-04): the next-follow-up date field is
  // RULE-driven, not name-driven — it shows (and is sent) whenever
  // the effective rule for the status being saved requires
  // nextFollowUpDate, which since Batch A is every non-terminal
  // status except Meeting Fixed (whose meeting date is the next
  // action). validate() below enforces the same list, so the field
  // the error names is always on screen.
  const effectiveRules = stageRules ?? LEAD_STAGE_RULES;
  const effectiveRule = effectiveRules.find(
    (r) => normalizeStatusKey(r.status) === normalizeStatusKey(effectiveStatus),
  );
  const needsFollowUpAt = !!effectiveRule?.required.some((f) => f.field === 'nextFollowUpDate');
  const needsMeeting = effectiveStatus === MEETING_FIXED;
  const needsProposalFields = effectiveStatus === PROPOSAL_SENT;
  const needsConvertedFields = effectiveStatus === 'Converted';
  const needsLossReason = effectiveStatus === NOT_INTERESTED;

  /**
   * F6 — the conditional fields are validated from the SAME effective
   * rules the server enforces (GET /leads/stage-rules, DZ-6), so the
   * form can never ask for less (or more) than the API accepts. While
   * the rules are loading — or when the read failed — the code-default
   * table applies (the server's fallback too). Only the copy differs:
   * the form keeps its translated messages, the API returns a plain
   * sentence for non-UI callers.
   *
   * Known limitation (DZ-6 scope): the meeting/proposal/converted/
   * loss-reason show/hide booleans above are still name-based, so
   * for a RENAMED status the server still enforces the right rule
   * and this validation still uses the effective rules, but the form
   * may not show the field until the status name matches. (The
   * next-follow-up date field left this limitation in Must Batch A:
   * it is rule-driven, like the validation.) Full rename-proofing of
   * the remaining field visibility is UI vocabulary work (D4), not a
   * rule change.
   */
  const validate = (): boolean => {
    const e: Record<string, string> = {};
    if (!status) e.status = t('updErrStatusRequired');
    // The Next Action choice is a UI shortcut (it resolves Interested into a
    // final status); the server does not demand it, so it stays client-side.
    if (needsNextAction && !nextAction) e.nextAction = t('updErrNextAction');

    const violations = validateLeadStatusFieldsWithRules(effectiveStatus, {
      nextFollowUpDate: followUpAt,
      meetingDate: meetingAt,
      productName,
      sumAssured: sumAssured.trim() === '' ? undefined : Number(sumAssured),
      projectedNCP: projectedNCP.trim() === '' ? undefined : Number(projectedNCP),
      collectedNCP: collectedNCP.trim() === '' ? undefined : Number(collectedNCP),
      lossReason,
    }, effectiveRules);
    // PR sync: a matched Term policy (Shanta Assurance) carries no sum
    // assured in any sheet — the server exempts it too, so the form
    // must not demand it either. Without a live match, the rule stands.
    const effectiveViolations = matchedPolicy?.isTermPolicy
      ? violations.filter((v) => v.field !== 'sumAssured')
      : violations;
    for (const violation of effectiveViolations) {
      const key = FORM_ERROR_KEY_BY_API_FIELD[violation.field] || violation.field;
      const messageKey = FORM_MESSAGE_KEY_BY_API_FIELD[violation.field] as TranslationKey | undefined;
      if (!e[key]) e[key] = messageKey ? t(messageKey) : violation.message;
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const asIso = (local: string): string | undefined => {
    if (!local) return undefined;
    const d = new Date(local);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  };

  /** PR sync lookup: auto-fill the Converted fields from the sales sheet. */
  const handlePolicyLookup = async () => {
    const key = policyKey.trim();
    if (!key || lookupLoading) return;
    setLookupLoading(true);
    setLookupError('');
    try {
      // 064: send the assignee so the server can resolve their stored
      // FA code for the mismatch verdict.
      const matched = await leadService.lookupPolicy(key, lead?.assignedTo || undefined);
      const filled = policyMatchToConvertedFields(matched);
      setProductName(filled.productName);
      setSumAssured(filled.sumAssured);
      setCollectedNCP(filled.collectedNCP);
      setMatchedPolicy(matched);
      setErrors((prev) => ({ ...prev, productName: '', sumAssured: '', collectedNCP: '' }));
    } catch (err: any) {
      // Lookup failure never touches the fields: manual entry stays open.
      setMatchedPolicy(null);
      setLookupError(err?.message || 'Policy lookup failed. Fill in the details manually.');
    } finally {
      setLookupLoading(false);
    }
  };

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!lead || submitting) return;
    if (!validate()) return;

    const statusToSend = needsNextAction ? statusForNextAction(nextAction as NextAction) : effectiveStatus;
    if (!statusToSend) return;

    setSubmitting(true);
    try {
      await leadService.updateLeadStatus(
        lead.id,
        statusToSend as any,
        needsConvertedFields && collectedNCP.trim() !== '' ? Number(collectedNCP) : undefined,
        remarks.trim() || undefined,
        needsFollowUpAt ? asIso(followUpAt) : undefined,
        undefined,
        undefined,
        needsMeeting ? asIso(meetingAt) : undefined,
        sumAssured.trim() !== '' ? Number(sumAssured) : undefined,
        productName || undefined,
        needsProposalFields && projectedNCP.trim() !== '' ? Number(projectedNCP) : undefined,
        needsLossReason ? lossReason : undefined,
        needsMeeting && meetingType ? meetingType : undefined,
        // PR sync: the matched policy reference rides with the save so
        // the conversion is traceable to the real policy.
        matchedPolicy
          ? {
              policyNo: matchedPolicy.policyNo,
              proposalNo: matchedPolicy.proposalNo ?? undefined,
              term: matchedPolicy.term ?? undefined,
              payMode: matchedPolicy.payMode ?? undefined,
            }
          : undefined,
      );

      // No client-side calendar mirror any more: the follow-up write
      // above is mirrored onto the Task Calendar by the server in the
      // same transaction (PR A — NextStepCalendarSync), for meetings
      // as for calls/follow-ups, including offline submissions once
      // they sync. The old second request here could fail silently
      // after the status had already saved, and duplicated the entry
      // the server now owns.

      toast.success(t('updSuccess'));
      navigate(`/leads/${encodeURIComponent(lead.id)}`);
    } catch (err: any) {
      if (err instanceof FollowUpQueuedOfflineError) {
        // The follow-up itself is safely queued on this device and
        // will sync automatically (the meeting calendar mirror is not
        // queued — it is retried with the form, like before).
        toast.success('Saved offline — this follow-up will sync automatically when you are back online.');
        navigate(`/leads/${encodeURIComponent(lead.id)}`);
        return;
      }
      console.error('[lead-update] save failed:', err);
      toast.error(err?.message || t('updError'));
    } finally {
      setSubmitting(false);
    }
  };

  if (loadingLead) {
    return (
      <div className="space-y-4 p-4">
        <div className="h-9 w-40 animate-pulse rounded-xl bg-stone-100" />
        <div className="h-64 animate-pulse rounded-3xl bg-stone-100" />
      </div>
    );
  }

  if (!lead) {
    return (
      <div className="p-6">
        <button onClick={() => navigate(-1)} className="flex items-center gap-2 text-sm font-medium text-slate-500 hover:text-[#978C21]">
          <ArrowLeft className="h-3.5 w-3.5" /> {t('backToLeads') || 'Back'}
        </button>
        <p className="mt-4 text-sm font-semibold text-stone-600">{t('updLeadNotFound')}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 p-4 pb-28">
      <button onClick={() => navigate(-1)} className="flex items-center gap-2 text-sm font-medium text-slate-500 transition-colors hover:text-[#978C21]">
        <ArrowLeft className="h-3.5 w-3.5" /> {t('backToLeads') || 'Back'}
      </button>

      {/* Lead context */}
      <section className="rounded-3xl border border-stone-100 bg-white p-5 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-black tracking-tight text-stone-900">{t('updTitle')}</h1>
            <p className="mt-1 truncate text-xs font-semibold text-stone-500">
              {lead.prospectName} · {lead.mobile}
            </p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-[10px] font-black uppercase tracking-widest text-stone-400">{t('updCurrentStatus')}</p>
            <span className={cn('mt-1 inline-block rounded-full border px-2.5 py-1 text-[10px] font-black uppercase tracking-widest', getLeadStatusColorClasses(lead.currentStatus))}>
              {lead.currentStatus}
            </span>
            {/* WhatsApp (FIX-1): the Leads-page flow gets the same action
                as Home / Lead 360 — templates or open the chat directly. */}
            <div className="mt-3 flex justify-end">
              <WhatsAppAction mobile={lead.mobile} name={lead.prospectName} />
            </div>
          </div>
        </div>
      </section>

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Status */}
        <section className="rounded-3xl border border-stone-100 bg-white p-5 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <Target className="h-4 w-4 text-[#978C21]" />
            <h2 className="text-[12px] font-black uppercase tracking-widest text-stone-700">{t('updNewStatus')}</h2>
          </div>
          <label className="block">
            <span className={labelCls}>{t('updNewStatus')} *</span>
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setNextAction('');
                // A policy match belongs to the Converted flow only.
                setMatchedPolicy(null);
                setLookupError('');
                setErrors((prev) => ({ ...prev, status: '', nextAction: '' }));
              }}
              className={inputCls}
            >
              <option value="">{t('updSelectStatus')}</option>
              {statusList.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          {errors.status ? <p className={errCls}>{errors.status}</p> : null}

          {/* Next Action — only for Interested */}
          {needsNextAction ? (
            <div className="mt-4 rounded-2xl border border-[#978C21]/30 bg-[#97BC21]/5 p-4">
              <span className={labelCls}>{t('updNextAction')} *</span>
              <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2">
                {NEXT_ACTIONS.filter((a) => statusList.includes(statusForNextAction(a)) || statusList.includes(a) || a === NOT_INTERESTED).map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => {
                      setNextAction(a as NextAction);
                      setErrors((prev) => ({ ...prev, nextAction: '' }));
                    }}
                    className={cn(
                      'rounded-xl border px-3 py-3 text-left text-xs font-black uppercase tracking-widest transition',
                      nextAction === a
                        ? 'border-[#978C21] bg-[#978C21] text-white shadow'
                        : 'border-stone-200 bg-white text-stone-600 hover:border-[#978C21]/50'
                    )}
                  >
                    {a}
                  </button>
                ))}
              </div>
              {errors.nextAction ? <p className={errCls}>{errors.nextAction}</p> : null}
            </div>
          ) : null}

          {/* Follow-up date & time */}
          {needsFollowUpAt ? (
            <div className="mt-4">
              <span className={labelCls}>{t('updFollowUpAt')} *</span>
              <DateField mode="datetime" value={followUpAt} onChange={setFollowUpAt} className={inputCls} />
              <p className="mt-1.5 text-[11px] font-medium text-stone-400">
                No time is assumed — pick the exact moment your lead agreed to.
              </p>
              {errors.followUpAt ? <p className={errCls}>{errors.followUpAt}</p> : null}
            </div>
          ) : null}

          {/* Meeting date & time + type */}
          {needsMeeting ? (
            <div className="mt-4 space-y-4">
              <div>
                <span className={labelCls}>{t('updMeetingAt')} *</span>
                <DateField mode="datetime" value={meetingAt} onChange={setMeetingAt} className={inputCls} />
                <p className="mt-1.5 text-[11px] font-medium text-stone-400">
                  No time is assumed — this is mirrored onto the Task Calendar.
                </p>
                {errors.meetingAt ? <p className={errCls}>{errors.meetingAt}</p> : null}
              </div>
              <div>
                <span className={labelCls}>{t('updMeetingType')}</span>
                <select value={meetingType} onChange={(e) => setMeetingType(e.target.value)} className={inputCls}>
                  <option value="">{t('updSelectMeetingType')}</option>
                  {meetingTypes.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>
              <p className="flex items-center gap-1.5 text-[11px] font-semibold text-stone-400">
                <CalendarClock className="h-3.5 w-3.5" /> {t('updMeetingCalendarNote')}
              </p>
            </div>
          ) : null}

          {/* Proposal Sent */}
          {needsProposalFields ? (
            <div className="mt-4 space-y-4 rounded-2xl border border-cyan-200 bg-cyan-50/50 p-4">
              <div>
                <span className={labelCls}>{t('product')} *</span>
                <input
                  list="upd-product-suggestions"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  className={inputCls}
                  placeholder={t('selectProduct')}
                />
                {errors.productName ? <p className={errCls}>{errors.productName}</p> : null}
              </div>
              <div>
                <span className={labelCls}>{t('updSumAssured')} *</span>
                <input type="number" min="0" inputMode="numeric" value={sumAssured} onChange={(e) => setSumAssured(e.target.value)} className={inputCls} placeholder="e.g. 1000000" />
                {errors.sumAssured ? <p className={errCls}>{errors.sumAssured}</p> : null}
              </div>
              <div>
                <span className={labelCls}>{t('updProjectedFYCP')} *</span>
                <input type="number" min="0" inputMode="numeric" value={projectedNCP} onChange={(e) => setProjectedNCP(e.target.value)} className={inputCls} placeholder="e.g. 45000" />
                {errors.projectedNCP ? <p className={errCls}>{errors.projectedNCP}</p> : null}
              </div>
            </div>
          ) : null}

          {/* Converted */}
          {needsConvertedFields ? (
            <div className="mt-4 space-y-4 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4">
              {/* PR sync — look the policy up in the sales sheet and
                  auto-fill from real policy data. Optional: manual
                  entry below always stays available. */}
              <div>
                <span className={labelCls}>Proposal No / Policy No</span>
                <div className="flex gap-2">
                  <input
                    value={policyKey}
                    onChange={(e) => {
                      setPolicyKey(e.target.value);
                      // The key changed, so the match is stale — clear
                      // it (the filled values stay, as manual values).
                      if (matchedPolicy) setMatchedPolicy(null);
                      if (lookupError) setLookupError('');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handlePolicyLookup();
                      }
                    }}
                    className={inputCls}
                    placeholder="e.g. Pro-4 or 123"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => void handlePolicyLookup()}
                    disabled={lookupLoading || !policyKey.trim()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#3C3C3B] px-3 py-2 text-[11px] font-black uppercase tracking-widest text-white transition disabled:opacity-50"
                  >
                    <Search className="h-3.5 w-3.5" />
                    {lookupLoading ? 'Looking…' : 'Lookup'}
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] font-medium text-stone-400">
                  Looks the policy up in the sales sheet and fills product, sum assured and collected premium. If it is not there yet, fill in the details manually.
                </p>
                {lookupError ? <p className={errCls}>{lookupError}</p> : null}
              </div>

              {/* Matched policy summary */}
              {matchedPolicy ? (
                <div className="rounded-xl border border-emerald-300 bg-white p-3 text-xs">
                  <p className="font-black uppercase tracking-widest text-emerald-700">Matched policy</p>
                  <dl className="mt-2 space-y-1 text-stone-600">
                    <div className="flex justify-between gap-2"><dt className="font-semibold">Policy No</dt><dd className="font-bold text-stone-900">{matchedPolicy.policyNo}</dd></div>
                    {matchedPolicy.proposalNo ? (
                      <div className="flex justify-between gap-2"><dt className="font-semibold">Proposal No</dt><dd className="font-bold text-stone-900">{matchedPolicy.proposalNo}</dd></div>
                    ) : null}
                    <div className="flex justify-between gap-2"><dt className="font-semibold">Plan</dt><dd className="text-right font-bold text-stone-900">{matchedPolicy.productName || '—'}</dd></div>
                    {matchedPolicy.term ? (
                      <div className="flex justify-between gap-2"><dt className="font-semibold">Term</dt><dd className="font-bold text-stone-900">{matchedPolicy.term}</dd></div>
                    ) : null}
                    {matchedPolicy.payMode ? (
                      <div className="flex justify-between gap-2"><dt className="font-semibold">Pay Mode</dt><dd className="font-bold text-stone-900">{matchedPolicy.payMode}</dd></div>
                    ) : null}
                    {matchedPolicy.commDate ? (
                      <div className="flex justify-between gap-2"><dt className="font-semibold">Comm. Date</dt><dd className="font-bold text-stone-900">{matchedPolicy.commDate}</dd></div>
                    ) : null}
                    {matchedPolicy.faCode ? (
                      <div className="flex justify-between gap-2"><dt className="font-semibold">FA Code</dt><dd className="font-bold text-stone-900">{matchedPolicy.faCode}</dd></div>
                    ) : null}
                  </dl>
                  {isFaMismatch(matchedPolicy.faCode, matchedPolicy.assigneeFaCode) ? (
                    <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2 py-1.5 font-semibold text-amber-700">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      FA Code on the policy ({matchedPolicy.faCode}) differs from the assignee&apos;s FA Code ({matchedPolicy.assigneeFaCode}). Please check — you can still save.
                    </p>
                  ) : null}
                  {matchedPolicy.isTermPolicy ? (
                    <p className="mt-2 font-semibold text-stone-500">
                      Term policy (Shanta Assurance) — no sum assured exists for this product, so it is not required.
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div>
                <span className={labelCls}>{t('product')} *</span>
                <input
                  list="upd-product-suggestions"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  className={inputCls}
                  placeholder={t('selectProduct')}
                />
                {errors.productName ? <p className={errCls}>{errors.productName}</p> : null}
              </div>
              <div>
                <span className={labelCls}>{t('updSumAssured')} {matchedPolicy?.isTermPolicy ? '' : '*'}</span>
                <input type="number" min="0" inputMode="numeric" value={sumAssured} onChange={(e) => setSumAssured(e.target.value)} className={inputCls} placeholder="e.g. 1000000" />
                {errors.sumAssured ? <p className={errCls}>{errors.sumAssured}</p> : null}
              </div>
              <div>
                <span className={labelCls}>{t('updCollectedFYCP')} *</span>
                <input type="number" min="0" inputMode="numeric" value={collectedNCP} onChange={(e) => setCollectedNCP(e.target.value)} className={inputCls} placeholder="e.g. 42000" />
                {errors.collectedNCP ? <p className={errCls}>{errors.collectedNCP}</p> : null}
              </div>
            </div>
          ) : null}

          {/* Not Interested → loss reason */}
          {needsLossReason ? (
            <div className="mt-4">
              <span className={labelCls}>{t('updLossReason')} *</span>
              <select value={lossReason} onChange={(e) => setLossReason(e.target.value)} className={inputCls}>
                <option value="">{t('updSelectLossReason')}</option>
                {lossReasons.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
              {errors.lossReason ? <p className={errCls}>{errors.lossReason}</p> : null}
            </div>
          ) : null}

          {/* Product suggestions for Proposal/Converted free-text product fields.
              Dictionary-driven when admins configure 'Product' values; typing any
              product name stays allowed so submission never deadlocks. */}
          <datalist id="upd-product-suggestions">
            {productSuggestions.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>

          {/* Remarks — always */}
          <div className="mt-4">
            <span className={labelCls}>
              <FileText className="mr-1 inline h-3.5 w-3.5" /> {t('remarks')}
            </span>
            <textarea
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              rows={3}
              className={cn(inputCls, 'resize-none')}
              placeholder={t('updRemarksPlaceholder')}
            />
          </div>
        </section>

        <button
          type="submit"
          disabled={submitting}
          className="inline-flex w-full items-center justify-center rounded-xl bg-[#978C21] px-4 py-4 text-sm font-black uppercase tracking-widest text-white shadow-lg shadow-[#978C21]/20 transition active:scale-[0.99] disabled:opacity-60"
        >
          {submitting ? t('updSaving') : t('updSave')}
        </button>
      </form>
    </div>
  );
}
