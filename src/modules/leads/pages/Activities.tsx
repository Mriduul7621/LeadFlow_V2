import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Calendar, Phone, Users as MeetingIcon, Clock, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { motion } from 'framer-motion';
import { cn } from '../../../lib/utils';
import { useAuthStore } from '../../auth/store/authStore';
import { leadService } from '../services/leadService';
import { Lead } from '../../shared/types';
import { buildActivities, groupByCategory, ActivityCategory, Activity } from '../utils/activityEngine';
import { EnterprisePageHeader } from '../../workspace/components/EnterprisePrimitives';
import { formatDhakaShort, formatDhakaTime } from '../../workspace/utils/enterpriseData';

const CATEGORY_CONFIG: Record<ActivityCategory, { label: string; icon: any; color: string }> = {
  Today: { label: 'Today', icon: Calendar, color: 'text-[#978C21] bg-[#978C21]/10' },
  Tomorrow: { label: 'Tomorrow', icon: Clock, color: 'text-blue-600 bg-blue-50' },
  Upcoming: { label: 'Upcoming', icon: Clock, color: 'text-slate-500 bg-slate-100' },
  Overdue: { label: 'Overdue', icon: AlertTriangle, color: 'text-amber-600 bg-amber-50' },
  Missed: { label: 'Missed', icon: AlertTriangle, color: 'text-red-600 bg-red-50' },
  Completed: { label: 'Completed', icon: CheckCircle2, color: 'text-emerald-600 bg-emerald-50' },
};

const TYPE_ICON: Record<Activity['type'], any> = {
  'Follow-up': Clock,
  'Call': Phone,
  'Meeting': MeetingIcon,
};

export default function Activities() {
  const { user } = useAuthStore();
  const navigate = useNavigate();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  // Batch 2 (E10-5): the board's first chip is "All" — every
  // category in one list; the six time categories stay as chips.
  const [activeCategory, setActiveCategory] = useState<ActivityCategory | 'All'>('All');

  useEffect(() => {
    const load = async () => {
      if (!user) return;
      setLoading(true);
      try {
        const allLeads = await leadService.getLeads({ employeeId: user.employeeId, role: user.role });
        setLeads(allLeads);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [user]);

  const activities = useMemo(() => buildActivities(leads), [leads]);
  const grouped = useMemo(() => groupByCategory(activities), [activities]);
  const visibleActivities = activeCategory === 'All' ? activities : grouped[activeCategory];
  // E10-8 (Batch 2): the row sub-line carries the lead's product —
  // looked up from the already-loaded leads, no extra fetch.
  const productByLeadId = useMemo(() => {
    const map = new Map<string, string>();
    for (const lead of leads) {
      if (lead.productName) map.set(String(lead.id), lead.productName);
    }
    return map;
  }, [leads]);

  return (
    <div className="ep-page">
      {/* E10-2 (Batch 2): no BackButton — the board screen has
          none; the shell carries navigation. */}
      <EnterprisePageHeader path="/activities" />

      {/* E10-3/E10-5 (Batch 2): the category cards become the
          board's small chips, "All" first. */}
      <div className="ep-board-chips" role="group" aria-label="Activity categories">
        <button
          type="button"
          onClick={() => setActiveCategory('All')}
          className={cn('ep-board-chip', activeCategory === 'All' && 'active')}
          aria-pressed={activeCategory === 'All'}
        >
          All <span className="ep-board-chip-count">{activities.length}</span>
        </button>
        {(Object.keys(CATEGORY_CONFIG) as ActivityCategory[]).map(cat => (
          <button
            key={cat}
            type="button"
            onClick={() => setActiveCategory(cat)}
            className={cn('ep-board-chip', activeCategory === cat && 'active')}
            aria-pressed={activeCategory === cat}
          >
            {CATEGORY_CONFIG[cat].label} <span className="ep-board-chip-count">{grouped[cat].length}</span>
          </button>
        ))}
      </div>

      <div className="ep-card ep-tablecard">
        {/* E10-6 (Batch 2): no list card head — chips, then rows. */}
        <div className="divide-y divide-slate-50">
          {loading ? (
            <p className="ep-empty" style={{ padding: '24px 17px', textAlign: 'center' }}>Loading activities…</p>
          ) : visibleActivities.length === 0 ? (
            <p className="ep-empty" style={{ padding: '24px 17px', textAlign: 'center' }}>Nothing here</p>
          ) : (
            visibleActivities.map(activity => {
              const TypeIcon = TYPE_ICON[activity.type];
              // E10-7 (Batch 2): the board's row title —
              // "Call with {name}", "Meeting — {name}".
              const title = activity.type === 'Meeting'
                ? `Meeting — ${activity.prospectName}`
                : `${activity.type} with ${activity.prospectName}`;
              const product = productByLeadId.get(String(activity.leadId));
              return (
                <motion.div
                  key={activity.id}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  onClick={() => navigate(`/leads/${activity.leadId}`)}
                  className="px-6 py-4 flex items-center justify-between gap-4 hover:bg-slate-50 cursor-pointer transition-all group"
                >
                  <div className="flex items-center gap-4 min-w-0">
                    <div className="w-9 h-9 rounded-sm bg-slate-50 border border-slate-100 flex items-center justify-center shrink-0">
                      <TypeIcon className="w-4 h-4 text-slate-400" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-800 truncate">{title}</p>
                      {/* E10-8 (Batch 2): product • date. */}
                      <p className="text-[11px] text-slate-400">
                        {[product, formatDhakaShort(activity.dueDate)].filter(Boolean).join(' • ')}
                      </p>
                    </div>
                  </div>
                  {/* E10-9 (Batch 2): the time on the right — no
                      status pill, no chevron. */}
                  <span className="shrink-0 text-[11px] font-semibold text-slate-500">
                    {formatDhakaTime(activity.dueDate)}
                  </span>
                </motion.div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
