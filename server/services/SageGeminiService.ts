/**
 * SageGeminiService.ts — Gemini brain for LeadFlow Sage
 * (Mahadi, 2026-12-10).
 * ------------------------------------------------------------------
 * Gemini understands free-form questions and composes warm,
 * clear answers — but ONLY from facts we hand it: the
 * deterministic KB/data answer (role-scoped numbers) and matched
 * KB entries. Grounding is a hard rule in the system prompt and
 * in code: no key / quota / timeout / error → null, and the
 * caller falls back to the deterministic Sage answer. The user
 * never sees a raw AI error.
 *
 * Key handling: GEMINI_API_KEY is read server-side only, sent in
 * the x-goog-api-key header, never logged, never in the client
 * bundle. Cost guard: short context, capped output, per-user
 * rate limit.
 */

export interface SageGeminiInput {
  question: string;
  lang: 'en' | 'bn';
  /** Deterministic answer text (exact numbers) Gemini must stay true to. */
  groundedAnswer: string;
  /** Matched KB topics text, already scoped to LeadFlow. */
  kbContext: string;
  /** Optional image for Gemini vision (Mahadi 2026-12-10):
   *  base64 bytes + mime type. Only set when the user attached
   *  an image in the Sage composer. */
  image?: { mimeType: string; dataBase64: string };
}

type FetchFn = typeof fetch;

const DEFAULT_MODEL = 'gemini-2.0-flash';
const TIMEOUT_MS = 8000;
const MAX_OUTPUT_TOKENS = 600;

/* Per-user rate limit: 30 Gemini compositions per rolling hour. */
export const SAGE_GEMINI_RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const rateBuckets = new Map<string, number[]>();

export function sageGeminiRateAllowed(userId: string, now: number = Date.now()): boolean {
  const key = String(userId || 'anon');
  const hits = (rateBuckets.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= SAGE_GEMINI_RATE_LIMIT) {
    rateBuckets.set(key, hits);
    return false;
  }
  hits.push(now);
  rateBuckets.set(key, hits);
  return true;
}

export function resetSageGeminiRateLimitForTests(): void {
  rateBuckets.clear();
}

export function buildSageGeminiPrompt(input: SageGeminiInput): string {
  const langLine = input.lang === 'bn'
    ? 'Answer in Bangla (Bangla script), simple and warm.'
    : 'Answer in simple, warm English. If the user wrote roman Bangla, reply in roman Bangla.';
  return [
    'You are Sage, the assistant inside LeadFlow (Shanta Life Insurance lead management app).',
    langLine,
    'HARD RULES:',
    '1. Use ONLY the facts in GROUNDED ANSWER and KNOWLEDGE below. Never invent a number, feature, name, date or premium.',
    '2. If the facts do not answer the question, say so honestly and suggest what the user can ask instead. Ask one short clarifying question when the request is unclear.',
    '3. Premium calculation: never calculate. Guide to PremiumPulse / Agent Hub calculator.',
    '4. Keep it short (under 120 words), friendly, one clear next step. No markdown headings.',
    '5. Keep every number from the grounded answer exactly as given.',
    '6. If an image is attached, describe only what is clearly visible in it and answer the question from it. Never guess personal data (names, numbers) that is not clearly readable.',
    '',
    `USER QUESTION: ${input.question.slice(0, 500)}`,
    '',
    `GROUNDED ANSWER:\n${input.groundedAnswer.slice(0, 2000)}`,
    '',
    `KNOWLEDGE:\n${input.kbContext.slice(0, 3000) || '(none matched)'}`,
  ].join('\n');
}

/**
 * Compose with Gemini. Returns null on any failure (no key,
 * quota, network, empty) — caller keeps the deterministic answer.
 * `fetchFn` is injectable so tests mock Gemini; no live calls in CI.
 */
export async function composeWithGemini(
  input: SageGeminiInput,
  opts: { fetchFn?: FetchFn; apiKey?: string; model?: string } = {},
): Promise<string | null> {
  const apiKey = opts.apiKey ?? process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  const model = opts.model || process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const fetchFn = opts.fetchFn || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: buildSageGeminiPrompt(input) },
              ...(input.image
                ? [{ inlineData: { mimeType: input.image.mimeType, data: input.image.dataBase64 } }]
                : []),
            ],
          }],
          generationConfig: { temperature: 0.4, maxOutputTokens: MAX_OUTPUT_TOKENS },
        }),
        signal: controller.signal,
      },
    );
    if (!res.ok) return null;
    const payload: any = await res.json().catch(() => null);
    const text = payload?.candidates?.[0]?.content?.parts
      ?.map((p: any) => String(p?.text || ''))
      .join('')
      .trim();
    if (!text || text.length < 2) return null;
    return text.slice(0, 3000);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
