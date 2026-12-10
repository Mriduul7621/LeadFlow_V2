/**
 * sageEngine.ts — Sage in LeadFlow (Mahadi, 2026-12-10).
 * ------------------------------------------------------------------
 * Sage's knowledge base is APP-WISE: this file is LeadFlow's own KB,
 * living in LeadFlow (Learning Hub Sage keeps its own). The design
 * follows Learning Hub Sage: a friendly chat assistant, quick
 * suggested questions, simple-language answers in English + Bangla,
 * and personal answers from REAL data. Two hard rules carry over:
 *   1. No invented features or numbers. KB answers describe only
 *      behaviour that exists in this app (routes/pages named here
 *      are real); premium questions are guided to the calculator,
 *      never calculated here (LeadFlow has no premium engine).
 *   2. Personal data is role-scoped. This pure module only DETECTS
 *      the intent and FORMATS rows the server already scoped to the
 *      caller (own / team / subtree — the same visibility rules as
 *      the rest of the app). It never sees another scope's data.
 *
 * Zero-cost rule: matching is deterministic keyword scoring — no
 * external AI API, no paid service. Unknown questions get an honest
 * fallback with suggestions, never a guessed answer.
 *
 * Pure module (no React, no fetch, no DB) so the server route and
 * the test suite import the exact same brain the page talks to.
 */

export type SageLang = 'en' | 'bn';

export interface SageKbEntry {
  id: string;
  topic: string;
  keywords: string[];
  answer: { en: string; bn: string };
  action?: { label: { en: string; bn: string }; to: string };
}

export type SageDataIntent =
  | 'my-leads'
  | 'due-today'
  | 'overdue'
  | 'next-actions'
  | 'my-target'
  | 'team-summary'
  | 'top-performers'
  | 'lead-search';

export type SageIntent =
  | { kind: 'kb'; entry: SageKbEntry }
  | { kind: 'data'; intent: SageDataIntent; searchTerm?: string }
  | { kind: 'premium' }
  | { kind: 'greeting' }
  | { kind: 'fallback' };

export const SAGE_SUGGESTIONS: Array<{ en: string; bn: string }> = [
  { en: 'How many leads do I have?', bn: 'আমার কয়টা লিড আছে?' },
  { en: 'What follow-ups are due today?', bn: 'আজকে কোন ফলো-আপগুলো আছে?' },
  { en: 'What is my target this month?', bn: 'এই মাসে আমার টার্গেট কত?' },
  { en: 'How do I add a new lead?', bn: 'নতুন লিড কিভাবে যোগ করবো?' },
  { en: 'How does the Follow-up Queue work?', bn: 'ফলো-আপ কিউ কিভাবে কাজ করে?' },
  { en: 'Show my team summary', bn: 'আমার টিমের সারাংশ দেখাও' },
  { en: 'Compare this month with last month', bn: 'এই মাস আর গত মাসের তুলনা করো' },
  { en: 'Overdue follow-ups Excel dao', bn: 'ওভারডিউ ফলো-আপ Excel dao' },
];

export const SAGE_KB: SageKbEntry[] = [
  {
    id: 'add-lead', topic: 'Add a lead',
    keywords: ['add lead', 'new lead', 'lead add', 'lead jog', 'lead create', 'notun lead', 'লিড যোগ', 'নতুন লিড'],
    answer: {
      en: 'Tap Add Lead (or Leads → Add), fill the customer name, mobile and source, then save. The lead starts as "New" and appears in your lead list right away. Always add a next follow-up date so it never goes dark.',
      bn: 'Add Lead বাটনে চাপ দিন, কাস্টমারের নাম, মোবাইল আর সোর্স দিয়ে সেভ করুন। লিডটি "New" অবস্থায় আপনার লিস্টে চলে আসবে। পরের ফলো-আপের তারিখ দিতে ভুলবেন না।',
    },
    action: { label: { en: 'Add a lead', bn: 'লিড যোগ করুন' }, to: '/leads/new' },
  },
  {
    id: 'lead-statuses', topic: 'Lead statuses',
    keywords: ['status', 'statuses', 'stage', 'pipeline stage', 'obostha', 'স্ট্যাটাস'],
    answer: {
      en: 'A lead moves through: New → Contacted → Interested → Follow-up Set → Meeting Fixed → Meeting Completed → Pipeline Locked → Converted. "No Response", "Busy" and "Not Interested" are side states. Update the status after every customer contact — your team performance is counted from these.',
      bn: 'লিডের ধাপগুলো: New → Contacted → Interested → Follow-up Set → Meeting Fixed → Meeting Completed → Pipeline Locked → Converted। প্রতিবার কাস্টমারের সাথে কথা বলার পর স্ট্যাটাস আপডেট করুন।',
    },
    action: { label: { en: 'Open my leads', bn: 'আমার লিড খুলুন' }, to: '/leads' },
  },
  {
    id: 'followup-queue', topic: 'Follow-up Queue',
    keywords: ['follow-up queue', 'followup queue', 'follow up queue', 'queue', 'কিউ'],
    answer: {
      en: 'The Follow-up Queue groups your leads into Overdue, Due Today, Upcoming and No next action. Work Overdue first, then Due Today. Every status change asks for the next action date (Meeting Fixed is the only exception), so the queue always knows what is next.',
      bn: 'ফলো-আপ কিউতে লিডগুলো Overdue, Due Today, Upcoming আর No next action — এই ভাগে থাকে। আগে Overdue, তারপর Due Today শেষ করুন।',
    },
    action: { label: { en: 'Open Follow-up Queue', bn: 'ফলো-আপ কিউ খুলুন' }, to: '/follow-up' },
  },
  {
    id: 'next-action-date', topic: 'Next action date',
    keywords: ['next action', 'next follow', 'follow-up date', 'date dite', 'তারিখ'],
    answer: {
      en: 'Whenever you change a lead status, LeadFlow asks for the next action date — the day you will contact the customer again. That date drives your Follow-up Queue, reminders and overdue escalation to your leader. Only "Meeting Fixed" does not need it.',
      bn: 'স্ট্যাটাস বদলালেই পরের যোগাযোগের তারিখ দিতে হয়। এই তারিখ থেকেই কিউ, রিমাইন্ডার আর ওভারডিউ হিসাব হয়। শুধু "Meeting Fixed"-এ লাগে না।',
    },
  },
  {
    id: 'workbench', topic: 'Daily Workbench',
    keywords: ['workbench', 'daily work', 'ajker kaj page', 'ওয়ার্কবেঞ্চ'],
    answer: {
      en: 'Daily Workbench is your day at a glance: your numbers, daily summary, roadshows today, execution queue, what you completed today and a preview of tomorrow. Start your morning here.',
      bn: 'Daily Workbench-এ আপনার দিনের সব হিসাব একসাথে: সংখ্যা, আজকের সারাংশ, রোডশো, শেষ করা কাজ আর আগামীকালের প্রিভিউ।',
    },
    action: { label: { en: 'Open Workbench', bn: 'ওয়ার্কবেঞ্চ খুলুন' }, to: '/workbench' },
  },
  {
    id: 'task-calendar', topic: 'Task Calendar',
    keywords: ['calendar', 'task calendar', 'schedule', 'ক্যালেন্ডার'],
    answer: {
      en: 'Task Calendar shows your follow-ups, meetings and tasks day by day, so you can plan the week. Dates are shown as dd/mm/yyyy everywhere in LeadFlow.',
      bn: 'Task Calendar-এ দিন অনুযায়ী ফলো-আপ, মিটিং আর কাজ দেখা যায়। তারিখ সব জায়গায় dd/mm/yyyy ফরম্যাটে থাকে।',
    },
    action: { label: { en: 'Open Task Calendar', bn: 'ক্যালেন্ডার খুলুন' }, to: '/task-calendar' },
  },
  {
    id: 'meetings', topic: 'Meetings',
    keywords: ['meeting', 'meeting fixed', 'সাক্ষাৎ', 'মিটিং'],
    answer: {
      en: 'When a customer agrees to meet, set the status to Meeting Fixed with the meeting date and type. After the meeting, mark Meeting Completed and set the next action date. Meeting reminders reach you through notifications.',
      bn: 'কাস্টমার রাজি হলে Meeting Fixed স্ট্যাটাস দিয়ে তারিখ ও ধরন দিন। মিটিং শেষে Meeting Completed করে পরের তারিখ দিন।',
    },
  },
  {
    id: 'roadshows', topic: 'Roadshows',
    keywords: ['roadshow', 'roadshows', 'রোডশো'],
    answer: {
      en: 'The Roadshow page lists roadshow activities. Leads collected at a roadshow are added with the roadshow as their source, so the team can see which event brought which customers.',
      bn: 'Roadshow পেজে রোডশোর তালিকা থাকে। রোডশো থেকে পাওয়া লিডের সোর্স হিসেবে রোডশো দিলে কোন ইভেন্ট থেকে কত লিড এলো বোঝা যায়।',
    },
    action: { label: { en: 'Open Roadshows', bn: 'রোডশো খুলুন' }, to: '/roadshows' },
  },
  {
    id: 'corporate-leads', topic: 'Corporate Group Leads',
    keywords: ['corporate', 'group insurance', 'company lead', 'কর্পোরেট'],
    answer: {
      en: 'Corporate Group Leads are for company/group-insurance customers. Add the lead with source "Corporate Client Group Insurance" and pick the corporate client. The Corporate page shows each company\'s leads and premium by conversion date.',
      bn: 'কোম্পানির গ্রুপ ইন্স্যুরেন্স লিডের জন্য সোর্স "Corporate Client Group Insurance" দিয়ে ক্লায়েন্ট বেছে নিন। Corporate পেজে কোম্পানি অনুযায়ী হিসাব দেখা যায়।',
    },
    action: { label: { en: 'Open Corporate leads', bn: 'কর্পোরেট লিড খুলুন' }, to: '/leads/corporate' },
  },
  {
    id: 'targets-how', topic: 'Targets',
    keywords: ['target set', 'target kivabe', 'how target', 'টার্গেট কিভাবে'],
    answer: {
      en: 'Monthly premium targets are set by your Manager or Admin. Your home card shows your target and how much you have achieved — achieved counts the collected premium of leads converted this month. Ask me "What is my target?" for your live number.',
      bn: 'মাসিক প্রিমিয়াম টার্গেট ম্যানেজার বা অ্যাডমিন সেট করেন। হোম কার্ডে টার্গেট আর অর্জন দেখা যায়। আমাকে জিজ্ঞেস করুন "আমার টার্গেট কত?"',
    },
  },
  {
    id: 'team-overview', topic: 'Team Overview',
    keywords: ['team overview', 'team page', 'দল', 'টিম পেজ'],
    answer: {
      en: 'Team Overview shows your team\'s leads, follow-up discipline and performance, with drill-down to each member. You only ever see your own team — visibility follows the reporting line.',
      bn: 'Team Overview-তে আপনার টিমের লিড, ফলো-আপ আর পারফরম্যান্স দেখা যায়। আপনি শুধু নিজের টিমই দেখবেন।',
    },
    action: { label: { en: 'Open Team Overview', bn: 'টিম খুলুন' }, to: '/team' },
  },
  {
    id: 'leaderboard', topic: 'Leaderboard / league table',
    keywords: ['leaderboard', 'league', 'ranking', 'rank', 'লিডারবোর্ড'],
    answer: {
      en: 'The league table on Team Overview ranks follow-up discipline in your scope. Top performers by converted premium — ask me "Who are the top performers?" and I will answer from your team\'s real numbers.',
      bn: 'Team Overview-র লিগ টেবিলে ফলো-আপ শৃঙ্খলার র‍্যাংকিং থাকে। সেরা পারফর্মার জানতে আমাকে জিজ্ঞেস করুন।',
    },
    action: { label: { en: 'Open Team Overview', bn: 'টিম খুলুন' }, to: '/team' },
  },
  {
    id: 'organogram', topic: 'Organogram',
    keywords: ['organogram', 'hierarchy', 'reporting', 'boss ke', 'manager ke', 'অর্গানোগ্রাম'],
    answer: {
      en: 'The Organogram shows the reporting tree: CEO → Head of Department → RBM → GM → DGM → AGM → BM → UM → FA/RO. Everyone has exactly one reporting manager, and what you can see follows that tree.',
      bn: 'অর্গানোগ্রামে রিপোর্টিং কাঠামো দেখা যায়: CEO → Head → RBM → GM → DGM → AGM → BM → UM → FA/RO।',
    },
    action: { label: { en: 'Open Organogram', bn: 'অর্গানোগ্রাম খুলুন' }, to: '/team/organogram' },
  },
  {
    id: 'policy-lookup', topic: 'Policy lookup on conversion',
    keywords: ['policy lookup', 'policy number', 'proposal number', 'policy no', 'পলিসি নম্বর'],
    answer: {
      en: 'When you convert a lead, enter the Proposal/Policy No and LeadFlow looks the policy up from the retail dashboard data to fill the details. If it is not found, fill the form manually — never guess a policy number.',
      bn: 'লিড Convert করার সময় Proposal/Policy নম্বর দিলে LeadFlow পলিসির তথ্য খুঁজে এনে দেয়। না পেলে নিজে ফর্ম পূরণ করুন।',
    },
  },
  {
    id: 'bulk-upload', topic: 'Bulk lead upload / Lead Intake',
    keywords: ['bulk', 'upload lead', 'lead intake', 'excel', 'import', 'আপলোড'],
    answer: {
      en: 'Lead Intake (bulk upload) is for Team Leads, Managers and Admins: upload the Excel file and leads are assigned as per the sheet. A blank assignee stays unassigned in the Lead Pool for distribution.',
      bn: 'Lead Intake দিয়ে Excel ফাইল থেকে একসাথে অনেক লিড আপলোড করা যায় — টিম লিড, ম্যানেজার ও অ্যাডমিনের জন্য।',
    },
    action: { label: { en: 'Open Lead Intake', bn: 'Lead Intake খুলুন' }, to: '/leads/upload' },
  },
  {
    id: 'notifications', topic: 'Notifications',
    keywords: ['notification', 'reminder', 'bell', 'push', 'নোটিফিকেশন'],
    answer: {
      en: 'The bell shows your notifications: follow-up reminders, meeting reminders, target set/changed, and overdue escalation. Morning reminders arrive around 08:30. Notifications stay in the app and push — never by mail.',
      bn: 'ঘণ্টা আইকনে নোটিফিকেশন থাকে: ফলো-আপ ও মিটিং রিমাইন্ডার, টার্গেটের খবর। সকালের রিমাইন্ডার আসে প্রায় ০৮:৩০-এ।',
    },
    action: { label: { en: 'Open notifications', bn: 'নোটিফিকেশন খুলুন' }, to: '/notifications' },
  },
  {
    id: 'roles-permissions', topic: 'Roles and access',
    keywords: ['role', 'permission', 'access nai', 'dekhte pacchi na', 'cannot see', 'অ্যাক্সেস'],
    answer: {
      en: 'What you see follows your role and reporting line: you see your own leads, leaders see their team. If a page or button is missing, your role does not have that access — ask your manager or Admin. After access is granted, sign in again to see it.',
      bn: 'আপনি যা দেখেন তা আপনার রোল ও রিপোর্টিং লাইন অনুযায়ী। কোনো পেজ না থাকলে ম্যানেজার বা অ্যাডমিনকে বলুন; অ্যাক্সেস পেলে আবার সাইন ইন করুন।',
    },
  },
  {
    id: 'sign-in', topic: 'Sign in',
    keywords: ['sign in', 'login', 'log in', 'dhukte', 'সাইন ইন', 'লগইন'],
    answer: {
      en: 'Sign in with your Employee ID, FA code or email plus your password/PIN. Email works in any capital/small mix. One identity works across Agent Hub, Learning Hub and LeadFlow — the same password everywhere.',
      bn: 'Employee ID, FA কোড বা ইমেইল আর পাসওয়ার্ড/PIN দিয়ে সাইন ইন করুন। একই পরিচয় Agent Hub, Learning Hub ও LeadFlow — সবখানে একই পাসওয়ার্ড।',
    },
  },
  {
    id: 'forgot-password', topic: 'Forgot password / PIN',
    keywords: ['forgot', 'password bhule', 'pin bhule', 'reset password', 'পাসওয়ার্ড ভুলে'],
    answer: {
      en: 'On the login page tap "Forgot PIN / password?", enter your Employee ID (or email) and date of birth (dd/mm/yyyy), then set a new password/PIN. Wrong details show one generic message — for security, no reason is given.',
      bn: 'লগইন পেজে "Forgot PIN / password?"-এ চাপ দিয়ে Employee ID ও জন্মতারিখ (dd/mm/yyyy) দিন, তারপর নতুন পাসওয়ার্ড/PIN সেট করুন।',
    },
    action: { label: { en: 'Reset password', bn: 'পাসওয়ার্ড রিসেট' }, to: '/login/forgot' },
  },
  {
    id: 'app-update', topic: 'App download and update',
    keywords: ['app update', 'download app', 'apk', 'install', 'আপডেট', 'ডাউনলোড'],
    answer: {
      en: 'When an update is needed, a bar appears at the bottom of the app: tap Update, watch the download, then tap Install. Web changes arrive automatically — a new app version is only needed for native changes.',
      bn: 'আপডেট লাগলে অ্যাপের নিচে বার আসবে: Update চাপুন, ডাউনলোড শেষে Install চাপুন।',
    },
  },
  {
    id: 'lead-search-how', topic: 'Find a lead',
    keywords: ['find lead', 'search lead', 'lead khujbo', 'খুঁজবো'],
    answer: {
      en: 'Use the search box on the lead list (name, mobile or email), or just ask me: "Search Rahim" or give a mobile/policy number and I will look in your leads.',
      bn: 'লিড লিস্টের সার্চ বক্সে নাম/মোবাইল দিয়ে খুঁজুন, অথবা আমাকে বলুন "Search Rahim" — আমি আপনার লিডে খুঁজে দেবো।',
    },
    action: { label: { en: 'Open my leads', bn: 'আমার লিড খুলুন' }, to: '/leads' },
  },
  {
    id: 'reassign', topic: 'Reassign a lead',
    keywords: ['reassign', 'assign lead', 'onno kauke', 'transfer lead', 'অ্যাসাইন'],
    answer: {
      en: 'Leaders can reassign leads inside their own team from the lead list (bulk reassign is available too). The new owner gets the lead in their queue with its history intact.',
      bn: 'লিডাররা নিজের টিমের ভিতরে লিড রি-অ্যাসাইন করতে পারেন। নতুন মালিকের কিউতে লিডটি ইতিহাসসহ চলে যায়।',
    },
  },
  {
    id: 'delete-lead', topic: 'Delete a lead',
    keywords: ['delete lead', 'lead delete', 'muche', 'ডিলিট'],
    answer: {
      en: 'If you cannot delete a lead directly, send a delete request from the lead — Admin reviews it. Admins can delete directly. Deleted leads leave every list and count.',
      bn: 'সরাসরি ডিলিট না পারলে লিড থেকে ডিলিট রিকোয়েস্ট পাঠান — অ্যাডমিন দেখে সিদ্ধান্ত নেবেন।',
    },
  },
  {
    id: 'convert-lead', topic: 'Convert a lead',
    keywords: ['convert', 'converted kivabe', 'sale hoyeche', 'কনভার্ট'],
    answer: {
      en: 'When the customer buys, set the status to Converted and complete the conversion form: proposal/policy number, product, sum assured, collected premium. That collected premium counts toward your monthly target.',
      bn: 'কাস্টমার কিনলে স্ট্যাটাস Converted করে ফর্ম পূরণ করুন: পলিসি নম্বর, প্রোডাক্ট, সাম অ্যাশিউরড, সংগৃহীত প্রিমিয়াম। এই প্রিমিয়ামই টার্গেটে যোগ হয়।',
    },
  },
  {
    id: 'lead-quality', topic: 'Lead Quality',
    keywords: ['lead quality', 'quality score', 'score', 'কোয়ালিটি'],
    answer: {
      en: 'Lead Quality is a score showing how well a lead is being worked — contact attempts, follow-up discipline and progress. A low score usually means the lead needs a call and a next action date.',
      bn: 'Lead Quality স্কোর দেখায় লিডটি কতটা যত্নে কাজ করা হচ্ছে। স্কোর কম হলে কল করে পরের তারিখ দিন।',
    },
  },
  {
    id: 'activities', topic: 'Activities',
    keywords: ['activities', 'activity log', 'call log', 'অ্যাক্টিভিটি'],
    answer: {
      en: 'Activities records what happened with a lead — calls, meetings, status changes — so anyone in the chain can see the full story on Lead 360.',
      bn: 'Activities-এ লিডের সব ঘটনা থাকে — কল, মিটিং, স্ট্যাটাস বদল। Lead 360-তে পুরো গল্প দেখা যায়।',
    },
    action: { label: { en: 'Open Activities', bn: 'অ্যাক্টিভিটি খুলুন' }, to: '/activities' },
  },
  {
    id: 'sales-pipeline', topic: 'Sales Pipeline',
    keywords: ['pipeline', 'sales pipeline', 'পাইপলাইন'],
    answer: {
      en: 'Sales Pipeline shows your leads grouped by stage, so you can see where deals are stuck and what will close soon.',
      bn: 'Sales Pipeline-এ ধাপ অনুযায়ী লিড দেখা যায় — কোথায় আটকে আছে বোঝা যায়।',
    },
    action: { label: { en: 'Open Sales Pipeline', bn: 'পাইপলাইন খুলুন' }, to: '/sales-pipeline' },
  },
  {
    id: 'ncp-progress', topic: 'NCP Progress',
    keywords: ['ncp', 'ncp progress', 'premium progress'],
    answer: {
      en: 'NCP Progress tracks collected new premium against expectation for your scope. Converted leads with collected premium move this number.',
      bn: 'NCP Progress-এ সংগৃহীত নতুন প্রিমিয়ামের অগ্রগতি দেখা যায়।',
    },
    action: { label: { en: 'Open NCP Progress', bn: 'NCP খুলুন' }, to: '/ncp-progress' },
  },
  {
    id: 'data-sync', topic: 'Data sync',
    keywords: ['data sync', 'sync', 'sheet sync', 'সিঙ্ক'],
    answer: {
      en: 'Sync runs automatically — sheet data flows into the app by itself, you never need to press a sync button. Data Sync control lives in Agent Hub.',
      bn: 'সিঙ্ক নিজে নিজেই হয় — বাটন চাপতে হয় না। Data Sync-এর নিয়ন্ত্রণ Agent Hub-এ থাকে।',
    },
  },
  {
    id: 'profile-settings', topic: 'Profile and settings',
    keywords: ['profile', 'settings', 'password change', 'প্রোফাইল', 'সেটিংস'],
    answer: {
      en: 'Your profile, password and user management are controlled from Agent Hub — one place for all apps. In standalone LeadFlow, Profile & Settings is in the sidebar profile block.',
      bn: 'প্রোফাইল, পাসওয়ার্ড ও ইউজার ম্যানেজমেন্ট Agent Hub থেকে নিয়ন্ত্রিত হয় — সব অ্যাপের জন্য এক জায়গা।',
    },
  },
  {
    id: 'help-support', topic: 'Help',
    keywords: ['help', 'support', 'problem', 'somosya', 'সাহায্য'],
    answer: {
      en: 'The Help page explains the main workflows. For account or access problems, contact your manager or the Training & Development team. You can also ask me about any LeadFlow feature.',
      bn: 'Help পেজে মূল কাজগুলোর ব্যাখ্যা আছে। অ্যাকাউন্ট সমস্যায় ম্যানেজার বা Training & Development টিমকে জানান।',
    },
    action: { label: { en: 'Open Help', bn: 'Help খুলুন' }, to: '/help' },
  },
  {
    id: 'sage-exports', topic: 'Sage comparison and export',
    keywords: ['sage export', 'export kivabe', 'excel download', 'pdf download', 'image download', 'compare kivabe', 'এক্সপোর্ট'],
    answer: {
      en: 'Ask me for a comparison — "Compare this month with last month" — or ask for any list in a format: "Overdue list Excel dao", "Team summary PDF dao", "My leads image dao". Under every report answer you will also find Excel, PDF and Image buttons. Files contain only your own scope data.',
      bn: 'তুলনা চাইলে বলুন "এই মাস আর গত মাসের তুলনা করো"। লিস্ট ফাইলে চাইলে বলুন "Overdue list Excel dao" বা "Team summary PDF dao"। রিপোর্ট উত্তরের নিচে Excel, PDF, Image বাটনও থাকবে। ফাইলে শুধু আপনার স্কোপের ডেটা থাকবে।',
    },
  },
];

// Bare "how" is NOT a marker: "How many leads do I have?" is a data
// question, not a how-to.
const HOW_TO_MARKERS = [
  'how do', 'how does', 'how to', 'how can', 'kivabe', 'ki kore',
  'kibhabe', 'কিভাবে', 'কীভাবে', 'কি করে', 'explain', 'bujhao',
  'বুঝাও', 'what is', 'ki jinish',
];

const PREMIUM_MARKERS = [
  'premium', 'kisti', 'প্রিমিয়াম', 'কিস্তি', 'premiumpulse', 'calculator',
  'sum assured', 'সাম অ্যাশিউরড',
];

const GREETING_MARKERS = [
  'hello', 'hi', 'hey', 'assalamu', 'salam', 'হ্যালো', 'সালাম', 'আসসালামু',
];

export function normalizeSageText(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[?!.,;:'"()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function keywordScore(text: string, keyword: string): number {
  const kw = normalizeSageText(keyword);
  if (!kw) return 0;
  if (text === kw) return 6;
  if (text.includes(kw)) return kw.includes(' ') ? 4 : 2;
  return 0;
}

export function matchSageKb(question: string, entries: SageKbEntry[] = SAGE_KB): SageKbEntry | null {
  const text = normalizeSageText(question);
  if (!text) return null;
  let best: SageKbEntry | null = null;
  let bestScore = 0;
  for (const entry of entries) {
    let score = 0;
    for (const kw of entry.keywords) score = Math.max(score, keywordScore(text, kw));
    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }
  return bestScore >= 2 ? best : null;
}

const DATA_PATTERNS: Array<{ intent: SageDataIntent; patterns: RegExp[] }> = [
  {
    intent: 'my-target',
    patterns: [
      /my target/, /amar target/, /target koto/, /target kototuku/,
      /আমার টার্গেট/, /টার্গেট কত/, /target achieved/, /achieved koto/,
    ],
  },
  {
    intent: 'overdue',
    patterns: [/overdue/, /late follow/, /ওভারডিউ/, /দেরি হয়ে/],
  },
  {
    intent: 'due-today',
    patterns: [
      /due today/, /today.*follow/, /follow.*today/, /ajke.*follow/,
      /ajker follow/, /আজকে.*ফলো/, /আজকের ফলো/, /today s work/,
      /ajke ki kaj/, /আজকে কি কাজ/,
    ],
  },
  {
    intent: 'next-actions',
    patterns: [
      /next action/, /poroborti kaj/, /ki korte hobe/, /what should i do/,
      /পরবর্তী কাজ/, /কি করতে হবে/, /upcoming follow/,
    ],
  },
  {
    intent: 'top-performers',
    patterns: [
      /top performer/, /best performer/, /sera performer/, /ke sera/,
      /সেরা পারফর্মার/, /top sales/, /highest premium/,
    ],
  },
  {
    intent: 'team-summary',
    patterns: [
      /team summary/, /team performance/, /team er obostha/, /amar team/,
      /টিমের সারাংশ/, /আমার টিম/, /team leads count/, /team.*koyta lead/,
    ],
  },
  {
    intent: 'my-leads',
    patterns: [
      /how many lead/, /koyta lead/, /amar lead/, /my lead/,
      /আমার কয়টা লিড/, /আমার লিড/, /lead count/, /total lead/,
      /converted koyta/, /how many converted/,
    ],
  },
];

export function extractSearchTerm(question: string): string | null {
  const raw = String(question || '').trim();
  const digits = raw.replace(/[^\d]/g, '');
  if (digits.length >= 6 && /^[\d\s+\-()]+$/.test(raw)) return digits;
  const m = raw.match(/(?:search|find|khujo|খুঁজো|খুঁজুন)\s+(.+)/i);
  if (m) {
    const term = m[1].replace(/[?!.,]+$/g, '').trim();
    if (term.length >= 2) return term;
  }
  const policy = raw.match(/(?:policy|proposal|পলিসি)\s*(?:no|number|নম্বর)?\s*[:#]?\s*([A-Za-z0-9\-\/]{4,})/i);
  if (policy && /\d/.test(policy[1])) return policy[1];
  if (digits.length >= 10) return digits;
  return null;
}

export function detectSageIntent(question: string, entries: SageKbEntry[] = SAGE_KB): SageIntent {
  const text = normalizeSageText(question);
  if (!text) return { kind: 'fallback' };

  if (GREETING_MARKERS.some((g) => text === g || text.startsWith(`${g} `)) && text.split(' ').length <= 4) {
    return { kind: 'greeting' };
  }

  const isHowTo = HOW_TO_MARKERS.some((m) => text.includes(m));
  const isPremium = PREMIUM_MARKERS.some((m) => text.includes(m));

  // Premium: guide to the calculator — never invent a number.
  // (A KB how-to about converting still wins when it is clearly
  // about the conversion form, not a premium amount.)
  if (isPremium && !text.includes('convert')) return { kind: 'premium' };

  const searchTerm = extractSearchTerm(question);
  if (searchTerm && !isHowTo) {
    return { kind: 'data', intent: 'lead-search', searchTerm };
  }

  // Order: a how-to question with a real KB match is a KB question
  // ("amar lead kivabe add korbo?"); otherwise data patterns win
  // ("What is my target?" has no KB match — it wants the number).
  const kb = matchSageKb(question, entries);
  if (isHowTo && kb) return { kind: 'kb', entry: kb };
  for (const { intent, patterns } of DATA_PATTERNS) {
    if (patterns.some((p) => p.test(text))) return { kind: 'data', intent };
  }
  if (kb) return { kind: 'kb', entry: kb };
  return { kind: 'fallback' };
}

/* ==================================================================
   Answer text (pure formatters over server-scoped rows)
================================================================== */

export interface SageAnswer {
  text: string;
  action?: { label: string; to: string };
  suggestions?: string[];
}

const L = (lang: SageLang, en: string, bn: string) => (lang === 'bn' ? bn : en);

export function sageGreeting(lang: SageLang, firstName?: string): SageAnswer {
  const name = firstName ? ` ${firstName}` : '';
  return {
    text: L(lang,
      `Assalamu alaikum${name}! I am Sage, your LeadFlow assistant. Ask me about your leads, follow-ups, target or team — or how anything in LeadFlow works.`,
      `আসসালামু আলাইকুম${name}! আমি Sage, আপনার LeadFlow সহকারী। আপনার লিড, ফলো-আপ, টার্গেট বা টিম নিয়ে জিজ্ঞেস করুন — অথবা LeadFlow-র যেকোনো কাজ কিভাবে হয় জানতে চান।`),
    suggestions: SAGE_SUGGESTIONS.map((s) => s[lang]),
  };
}

export function sageFallback(lang: SageLang): SageAnswer {
  return {
    text: L(lang,
      'I could not match that to LeadFlow yet. I can answer about your leads, follow-ups, target and team, and explain any LeadFlow feature. Try one of these:',
      'এই প্রশ্নটা আমি এখনো LeadFlow-র সাথে মেলাতে পারিনি। আপনার লিড, ফলো-আপ, টার্গেট, টিম আর LeadFlow-র ফিচার নিয়ে জিজ্ঞেস করতে পারেন। এগুলো চেষ্টা করুন:'),
    suggestions: SAGE_SUGGESTIONS.map((s) => s[lang]),
  };
}

export function sagePremiumGuide(lang: SageLang): SageAnswer {
  return {
    text: L(lang,
      'Premium calculation lives in PremiumPulse / the Agent Hub calculator — LeadFlow does not calculate premium, so I will not guess a number. Open the calculator, pick the product, and enter age, term and sum assured; you will get the exact premium and illustration. When the customer buys, come back here and convert the lead with the collected premium.',
      'প্রিমিয়াম হিসাব PremiumPulse / Agent Hub ক্যালকুলেটরে হয় — LeadFlow প্রিমিয়াম হিসাব করে না, তাই আমি অনুমান করে সংখ্যা বলবো না। ক্যালকুলেটরে প্রোডাক্ট বেছে বয়স, মেয়াদ আর সাম অ্যাশিউরড দিন — সঠিক প্রিমিয়াম ও ইলাস্ট্রেশন পাবেন।'),
  };
}

export function sageKbAnswer(entry: SageKbEntry, lang: SageLang): SageAnswer {
  return {
    text: entry.answer[lang],
    action: entry.action
      ? { label: entry.action.label[lang], to: entry.action.to }
      : undefined,
  };
}

export interface SageLeadLine {
  name: string;
  status: string;
  nextDate?: string | null;
  mobile?: string | null;
  id?: string;
}

function leadLines(leads: SageLeadLine[]): string {
  return leads
    .map((l, i) => `${i + 1}. ${l.name} — ${l.status}${l.nextDate ? ` · ${l.nextDate}` : ''}${l.mobile ? ` · ${l.mobile}` : ''}`)
    .join('\n');
}

export function formatMyLeads(
  lang: SageLang,
  total: number,
  byStatus: Array<{ status: string; count: number }>,
): SageAnswer {
  if (total === 0) {
    return {
      text: L(lang,
        'You have no leads assigned to you yet. Add your first lead and set a follow-up date.',
        'আপনার নামে এখনো কোনো লিড নেই। প্রথম লিড যোগ করে ফলো-আপের তারিখ দিন।'),
      action: { label: L(lang, 'Add a lead', 'লিড যোগ করুন'), to: '/leads/new' },
    };
  }
  const lines = byStatus.map((s) => `• ${s.status}: ${s.count}`).join('\n');
  return {
    text: L(lang,
      `You have ${total} lead${total === 1 ? '' : 's'} assigned to you:\n${lines}`,
      `আপনার নামে মোট ${total}টি লিড আছে:\n${lines}`),
    action: { label: L(lang, 'Open my leads', 'আমার লিড খুলুন'), to: '/leads' },
  };
}

export function formatDueList(
  lang: SageLang,
  kind: 'due-today' | 'overdue' | 'next-actions',
  total: number,
  leads: SageLeadLine[],
): SageAnswer {
  const titles = {
    'due-today': L(lang, 'follow-up(s) due today', 'টি ফলো-আপ আজকে আছে'),
    overdue: L(lang, 'overdue follow-up(s)', 'টি ওভারডিউ ফলো-আপ আছে'),
    'next-actions': L(lang, 'upcoming next action(s)', 'টি পরবর্তী কাজ আছে'),
  } as const;
  if (total === 0) {
    return {
      text: kind === 'overdue'
        ? L(lang, 'No overdue follow-ups in your scope. Well done — keep the discipline!',
            'আপনার স্কোপে কোনো ওভারডিউ ফলো-আপ নেই। খুব ভালো!')
        : L(lang, 'Nothing due in your scope right now. Check Upcoming in the Follow-up Queue to plan ahead.',
            'এখন আপনার স্কোপে কিছু বাকি নেই। Follow-up Queue-র Upcoming দেখে পরিকল্পনা করুন।'),
      action: { label: L(lang, 'Open Follow-up Queue', 'ফলো-আপ কিউ খুলুন'), to: '/follow-up' },
    };
  }
  const more = total > leads.length
    ? L(lang, `\n…and ${total - leads.length} more in the queue.`, `\n…আরো ${total - leads.length}টি কিউতে আছে।`)
    : '';
  return {
    text: `${total} ${titles[kind]}:\n${leadLines(leads)}${more}`,
    action: { label: L(lang, 'Open Follow-up Queue', 'ফলো-আপ কিউ খুলুন'), to: '/follow-up' },
  };
}

export function formatTarget(
  lang: SageLang,
  periodLabel: string,
  target: number | null,
  achievedPremium: number,
  converted: number,
): SageAnswer {
  const money = (n: number) => `৳${Math.round(n).toLocaleString('en-IN')}`;
  if (target === null) {
    return {
      text: L(lang,
        `No target is set for you for ${periodLabel} yet. So far you converted ${converted} lead(s) with ${money(achievedPremium)} collected premium. Your Manager or Admin sets targets.`,
        `${periodLabel}-এর জন্য আপনার টার্গেট এখনো সেট হয়নি। এখন পর্যন্ত ${converted}টি লিড Convert করে ${money(achievedPremium)} প্রিমিয়াম সংগ্রহ করেছেন।`),
    };
  }
  const pct = target > 0 ? Math.round((achievedPremium / target) * 1000) / 10 : 0;
  const left = Math.max(0, target - achievedPremium);
  return {
    text: L(lang,
      `Your ${periodLabel} target is ${money(target)}. Achieved: ${money(achievedPremium)} (${pct}%) from ${converted} converted lead(s). ${left > 0 ? `${money(left)} to go — you can do it!` : 'Target reached. Congratulations!'}`,
      `আপনার ${periodLabel} টার্গেট ${money(target)}। অর্জন: ${money(achievedPremium)} (${pct}%), ${converted}টি Convert থেকে। ${left > 0 ? `আরো ${money(left)} বাকি — পারবেন ইনশাআল্লাহ!` : 'টার্গেট পূরণ হয়েছে। অভিনন্দন!'}`),
  };
}

export function formatTeamSummary(
  lang: SageLang,
  memberCount: number,
  totalLeads: number,
  overdue: number,
  dueToday: number,
  converted: number,
): SageAnswer {
  return {
    text: L(lang,
      `Your scope: ${memberCount} member(s), ${totalLeads} lead(s) in total, ${converted} converted, ${dueToday} follow-up(s) due today and ${overdue} overdue. ${overdue > 0 ? 'Clear the overdue list first — discipline wins sales.' : 'No overdue — excellent discipline!'}`,
      `আপনার স্কোপ: ${memberCount} জন সদস্য, মোট ${totalLeads}টি লিড, ${converted}টি Convert, আজকে ${dueToday}টি ফলো-আপ, ওভারডিউ ${overdue}টি।`),
    action: { label: L(lang, 'Open Team Overview', 'টিম খুলুন'), to: '/team' },
  };
}

export function formatTopPerformers(
  lang: SageLang,
  periodLabel: string,
  rows: Array<{ name: string; converted: number; premium: number }>,
): SageAnswer {
  if (rows.length === 0) {
    return {
      text: L(lang,
        `No conversions yet in your scope for ${periodLabel}. The first conversion takes the top spot!`,
        `${periodLabel}-এ আপনার স্কোপে এখনো কোনো Convert হয়নি। প্রথম Convert-ই সেরা হবে!`),
    };
  }
  const money = (n: number) => `৳${Math.round(n).toLocaleString('en-IN')}`;
  const lines = rows
    .map((r, i) => `${i + 1}. ${r.name} — ${r.converted} converted · ${money(r.premium)}`)
    .join('\n');
  return {
    text: L(lang,
      `Top performers in your scope (${periodLabel}):\n${lines}`,
      `আপনার স্কোপে সেরা পারফর্মার (${periodLabel}):\n${lines}`),
    action: { label: L(lang, 'Open Team Overview', 'টিম খুলুন'), to: '/team' },
  };
}

export function formatLeadSearch(
  lang: SageLang,
  term: string,
  leads: SageLeadLine[],
): SageAnswer {
  if (leads.length === 0) {
    return {
      text: L(lang,
        `I found no lead matching "${term}" in your scope. Check the spelling/number, or it may belong to another team.`,
        `আপনার স্কোপে "${term}" মিলিয়ে কোনো লিড পাইনি। বানান/নম্বর দেখুন, অথবা এটি অন্য টিমের হতে পারে।`),
      action: { label: L(lang, 'Open my leads', 'আমার লিড খুলুন'), to: '/leads' },
    };
  }
  return {
    text: L(lang,
      `Found ${leads.length} lead(s) matching "${term}" in your scope:\n${leadLines(leads)}`,
      `আপনার স্কোপে "${term}" মিলিয়ে ${leads.length}টি লিড পেয়েছি:\n${leadLines(leads)}`),
    action: leads.length === 1 && leads[0].id
      ? { label: L(lang, 'Open lead', 'লিড খুলুন'), to: `/leads/${leads[0].id}` }
      : { label: L(lang, 'Open my leads', 'আমার লিড খুলুন'), to: '/leads' },
  };
}

export function sageNoLeadAccess(lang: SageLang): SageAnswer {
  return {
    text: L(lang,
      'Your role does not have lead-view access, so I cannot show lead numbers. Ask your manager or Admin for access — I can still explain how LeadFlow works.',
      'আপনার রোলে লিড দেখার অ্যাক্সেস নেই, তাই সংখ্যা দেখাতে পারছি না। ম্যানেজার বা অ্যাডমিনকে বলুন — LeadFlow কিভাবে কাজ করে তা আমি বলতে পারি।'),
  };
}

/* ==================================================================
   Knowledge base as Markdown (Mahadi, 2026-12-10)
   ------------------------------------------------------------------
   The KB is DATA, not hardcoded answers: admin uploads a new MD,
   Sage answers from the new rules immediately. Format:

     # LeadFlow Sage Knowledge Base
     Version: 2
     Effective: 2026-12-10

     ## add-lead | Add a lead
     Keywords: add lead, new lead, লিড যোগ
     Action: /leads/new | Add a lead | লিড যোগ করুন
     ### EN
     Answer text…
     ### BN
     উত্তর…
================================================================== */

export interface SageKbDocument {
  version: number;
  effective: string;
  entries: SageKbEntry[];
  errors: string[];
}

export const SAGE_KB_MAX_BYTES = 512 * 1024;
export const SAGE_KB_SEED_VERSION = 1;
export const SAGE_KB_SEED_EFFECTIVE = '2026-12-10';

export function serializeSageKbMarkdown(
  entries: SageKbEntry[],
  version: number,
  effective: string,
): string {
  const parts = [
    '# LeadFlow Sage Knowledge Base',
    `Version: ${version}`,
    `Effective: ${effective}`,
    '',
    '<!-- Edit topics below, then upload this file in LeadFlow (Admin → Sage → Knowledge Base). Sage answers from the uploaded rules immediately. -->',
    '',
  ];
  for (const entry of entries) {
    parts.push(`## ${entry.id} | ${entry.topic}`);
    parts.push(`Keywords: ${entry.keywords.join(', ')}`);
    if (entry.action) {
      parts.push(`Action: ${entry.action.to} | ${entry.action.label.en} | ${entry.action.label.bn}`);
    }
    parts.push('### EN', entry.answer.en, '### BN', entry.answer.bn, '');
  }
  return parts.join('\n');
}

export function parseSageKbMarkdown(markdown: string): SageKbDocument {
  const errors: string[] = [];
  const text = String(markdown || '');
  if (new TextEncoder().encode(text).length > SAGE_KB_MAX_BYTES) {
    errors.push(`Knowledge base file is larger than ${SAGE_KB_MAX_BYTES / 1024} KB.`);
  }
  let version = 0;
  let effective = '';
  const entries: SageKbEntry[] = [];
  const seen = new Set<string>();

  const lines = text.split(/\r?\n/);
  let current: {
    id: string; topic: string; keywords: string[];
    action?: SageKbEntry['action']; en: string[]; bn: string[];
    section: 'none' | 'en' | 'bn';
  } | null = null;

  const flush = () => {
    if (!current) return;
    const en = current.en.join('\n').trim();
    const bn = current.bn.join('\n').trim();
    if (seen.has(current.id)) {
      errors.push(`Duplicate topic id "${current.id}".`);
    } else if (!en) {
      errors.push(`Topic "${current.id}" has no EN answer.`);
    } else if (current.keywords.length === 0) {
      errors.push(`Topic "${current.id}" has no keywords.`);
    } else {
      seen.add(current.id);
      entries.push({
        id: current.id,
        topic: current.topic,
        keywords: current.keywords,
        answer: { en, bn: bn || en },
        action: current.action,
      });
    }
    current = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!current) {
      const v = trimmed.match(/^Version:\s*(\d+)\s*$/i);
      if (v) version = Number(v[1]);
      const e = trimmed.match(/^Effective:\s*(\d{4}-\d{2}-\d{2})\s*$/i);
      if (e) effective = e[1];
    }
    const heading = trimmed.match(/^##\s+([a-z0-9][a-z0-9-]*)\s*\|\s*(.+)$/i);
    if (heading) {
      flush();
      current = {
        id: heading[1].toLowerCase(), topic: heading[2].trim(),
        keywords: [], en: [], bn: [], section: 'none',
      };
      continue;
    }
    if (!current) continue;
    if (/^###\s+EN\s*$/i.test(trimmed)) { current.section = 'en'; continue; }
    if (/^###\s+BN\s*$/i.test(trimmed)) { current.section = 'bn'; continue; }
    if (current.section === 'none') {
      const kw = trimmed.match(/^Keywords:\s*(.+)$/i);
      if (kw) {
        current.keywords = kw[1].split(',').map((k) => k.trim()).filter(Boolean);
        continue;
      }
      const act = trimmed.match(/^Action:\s*(\/\S*)\s*\|\s*([^|]+)\|\s*(.+)$/i);
      if (act) {
        current.action = {
          to: act[1].trim(),
          label: { en: act[2].trim(), bn: act[3].trim() },
        };
        continue;
      }
    } else if (trimmed) {
      current[current.section].push(trimmed);
    }
  }
  flush();

  if (entries.length === 0) errors.push('No topics found. Each topic starts with "## topic-id | Topic name".');
  return { version, effective, entries, errors };
}

/* ==================================================================
   Conversation memory + multi-topic context (Mahadi, 2026-12-10)
   ------------------------------------------------------------------
   One conversation switches topics freely — memory never locks the
   topic, it only resolves follow-up references ("oi lead-tar ki
   holo" = what happened to that lead). Memory is per-user,
   identity-keyed on the client (lf-cache sweep on sign-out) and
   carries only the caller's own recent topics/entities.
================================================================== */

export interface SageMemory {
  lastIntent?: string;
  lastTopicId?: string;
  lastSearchTerm?: string;
  recentTopics: string[];
}

export const EMPTY_SAGE_MEMORY: SageMemory = { recentTopics: [] };

const FOLLOW_UP_MARKERS = [
  'oi lead', 'that lead', 'tar ki holo', 'tar obostha', 'ওই লিড',
  'তার কি হলো', 'তার অবস্থা', 'aro bolo', 'আরো বলো', 'more details',
  'details bolo', 'বিস্তারিত',
];

export function resolveSageContext(
  question: string,
  memory: SageMemory | null | undefined,
): SageIntent | null {
  if (!memory) return null;
  const text = normalizeSageText(question);
  if (!text) return null;
  const isFollowUp = FOLLOW_UP_MARKERS.some((m) => text.includes(m));
  if (!isFollowUp) return null;
  if (memory.lastSearchTerm) {
    return { kind: 'data', intent: 'lead-search', searchTerm: memory.lastSearchTerm };
  }
  if (memory.lastIntent && memory.lastIntent !== 'lead-search') {
    return { kind: 'data', intent: memory.lastIntent as SageDataIntent };
  }
  return null;
}

export function updateSageMemory(
  memory: SageMemory | null | undefined,
  intent: SageIntent,
): SageMemory {
  const prev: SageMemory = memory && Array.isArray(memory.recentTopics)
    ? memory
    : { recentTopics: [] };
  const next: SageMemory = { ...prev, recentTopics: [...prev.recentTopics] };
  if (intent.kind === 'data') {
    next.lastIntent = intent.intent;
    if (intent.intent === 'lead-search' && intent.searchTerm) {
      next.lastSearchTerm = intent.searchTerm;
    }
    next.recentTopics = [intent.intent, ...next.recentTopics.filter((t) => t !== intent.intent)].slice(0, 8);
  } else if (intent.kind === 'kb') {
    next.lastTopicId = intent.entry.id;
    next.recentTopics = [intent.entry.id, ...next.recentTopics.filter((t) => t !== intent.entry.id)].slice(0, 8);
  }
  return next;
}

export function sanitizeSageMemory(raw: unknown): SageMemory {
  if (!raw || typeof raw !== 'object') return { recentTopics: [] };
  const m = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 120) : undefined);
  return {
    lastIntent: str(m.lastIntent),
    lastTopicId: str(m.lastTopicId),
    lastSearchTerm: str(m.lastSearchTerm),
    recentTopics: Array.isArray(m.recentTopics)
      ? m.recentTopics.filter((t): t is string => typeof t === 'string').slice(0, 8)
      : [],
  };
}
