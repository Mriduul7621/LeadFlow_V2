import { query } from "../connection.js";

/**
 * 073 — Sage knowledge base (Mahadi, 2026-12-10).
 * ------------------------------------------------------------------
 * Sage's KB is app-wise and lives in LeadFlow as Markdown. The seed
 * MD ships in the repo (src/modules/sage/knowledge/leadflow-kb.md);
 * when an Admin uploads a new MD, the document lands here and Sage
 * answers from the new rules immediately (latest row wins).
 * Deleting the uploaded copy falls back to the seed.
 *
 * Additive only, idempotent: one new empty table, RLS enabled
 * (070 standing rule). Preview boot runs this against production —
 * no existing row or behaviour changes.
 *
 * Registration note: no legacy-adoption sentinel (like 061-072),
 * so runMigrations.ts excludes it from the adoption id list.
 */
export async function up(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS sage_kb_documents (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      version INTEGER NOT NULL,
      effective_date DATE,
      content_md TEXT NOT NULL,
      topic_count INTEGER NOT NULL DEFAULT 0,
      uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`ALTER TABLE sage_kb_documents ENABLE ROW LEVEL SECURITY`);
}
