/**
 * sageChatUx — pure chat-UX helpers for Sage (Mahadi, 2026-12-10,
 * Agent Hub Sage parity).
 * ------------------------------------------------------------------
 *  - Bold renders bold: `**text**` becomes a bold segment, the
 *    star marks never reach the screen.
 *  - Chat starts with language selection; after choosing, the
 *    options hide and guided categories show (categories stay
 *    hidden until the language is picked).
 *  - Composer accepts image/video attachments with a size cap;
 *    Sage acknowledges honestly (image understanding only when
 *    Gemini vision actually ran server-side).
 */

export interface SageTextSegment {
  text: string;
  bold: boolean;
}

/** Split `**bold**` markdown into segments. Unclosed `**` stays
 *  literal text without the stars only when it pairs; a lone
 *  trailing `**` is dropped so star marks never show. */
export function sageBoldSegments(text: string): SageTextSegment[] {
  const source = String(text || '');
  const segments: SageTextSegment[] = [];
  const pattern = /\*\*([^*]+)\*\*/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    if (match.index > last) {
      segments.push({ text: source.slice(last, match.index).replace(/\*\*/g, ''), bold: false });
    }
    segments.push({ text: match[1], bold: true });
    last = match.index + match[0].length;
  }
  if (last < source.length) {
    segments.push({ text: source.slice(last).replace(/\*\*/g, ''), bold: false });
  }
  return segments.filter((s) => s.text.length > 0);
}

export type SageChatLang = 'en' | 'bn';

export interface SageCategory {
  id: string;
  label: Record<SageChatLang, string>;
  questions: Array<Record<SageChatLang, string>>;
}

/** Guided categories shown after language selection. */
export const SAGE_CATEGORIES: SageCategory[] = [
  {
    id: 'my-work',
    label: { en: 'My work', bn: 'আমার কাজ' },
    questions: [
      { en: 'How many leads do I have?', bn: 'আমার কয়টা লিড আছে?' },
      { en: 'What follow-ups are due today?', bn: 'আজকে কোন ফলো-আপগুলো আছে?' },
      { en: 'Show my overdue follow-ups', bn: 'আমার ওভারডিউ ফলো-আপ দেখাও' },
    ],
  },
  {
    id: 'target-team',
    label: { en: 'Target & team', bn: 'টার্গেট ও টিম' },
    questions: [
      { en: 'What is my target this month?', bn: 'এই মাসে আমার টার্গেট কত?' },
      { en: 'Show my team summary', bn: 'আমার টিমের সারাংশ দেখাও' },
      { en: 'Compare this month with last month', bn: 'এই মাস আর গত মাসের তুলনা করো' },
    ],
  },
  {
    id: 'how-to',
    label: { en: 'How LeadFlow works', bn: 'LeadFlow কিভাবে কাজ করে' },
    questions: [
      { en: 'How do I add a new lead?', bn: 'নতুন লিড কিভাবে যোগ করবো?' },
      { en: 'How does the Follow-up Queue work?', bn: 'ফলো-আপ কিউ কিভাবে কাজ করে?' },
      { en: 'How do I convert a lead?', bn: 'লিড কনভার্ট কিভাবে করবো?' },
    ],
  },
  {
    id: 'reports',
    label: { en: 'Reports & files', bn: 'রিপোর্ট ও ফাইল' },
    questions: [
      { en: 'Overdue follow-ups Excel dao', bn: 'ওভারডিউ ফলো-আপ Excel dao' },
      { en: 'Show top performers', bn: 'টপ পারফর্মার দেখাও' },
    ],
  },
];

// 6 MB: base64 inside JSON stays under the API's 10 MB body limit.
export const SAGE_ATTACHMENT_MAX_BYTES = 6 * 1024 * 1024;
export const SAGE_ATTACHMENT_ACCEPT = 'image/*,video/*';

export interface SageAttachmentCheck {
  ok: boolean;
  kind: 'image' | 'video' | null;
  error?: Record<SageChatLang, string>;
}

export function checkSageAttachment(file: { type: string; size: number }): SageAttachmentCheck {
  const kind = file.type.startsWith('image/')
    ? 'image'
    : file.type.startsWith('video/')
      ? 'video'
      : null;
  if (!kind) {
    return {
      ok: false,
      kind: null,
      error: {
        en: 'Only image or video files can be attached.',
        bn: 'শুধু ছবি বা ভিডিও ফাইল যোগ করা যাবে।',
      },
    };
  }
  if (file.size > SAGE_ATTACHMENT_MAX_BYTES) {
    return {
      ok: false,
      kind,
      error: {
        en: 'File is too large — maximum 6 MB.',
        bn: 'ফাইলটি অনেক বড় — সর্বোচ্চ 6 MB।',
      },
    };
  }
  return { ok: true, kind };
}

/** Honest acknowledgement when vision did not run. */
export function sageAttachmentAck(
  lang: SageChatLang,
  fileName: string,
  kind: 'image' | 'video',
): string {
  const safeName = String(fileName || '').slice(0, 80);
  if (kind === 'video') {
    return lang === 'bn'
      ? `ভিডিওটি পেয়েছি (${safeName})। আমি ভিডিও দেখতে পারি না — ভিডিওতে যা আছে লিখে জানালে সাহায্য করতে পারবো।`
      : `I received your video (${safeName}). I cannot watch videos — tell me in words what it shows and I will help.`;
  }
  return lang === 'bn'
    ? `ছবিটি পেয়েছি (${safeName})। এখন ছবি পড়তে পারছি না — ছবিতে যা আছে লিখে জানালে সাহায্য করতে পারবো।`
    : `I received your image (${safeName}). I could not read it just now — tell me in words what it shows and I will help.`;
}
