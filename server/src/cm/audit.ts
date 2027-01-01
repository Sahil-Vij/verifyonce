import express, { type Router } from "express";
import type pg from "pg";

export type AuditEntry = {
  personId: bigint;
  consentId?: string;
  /** The participant id that acted, or "person". Expiry is recorded as "cm". */
  actor: string;
  action:
    | "SOURCE_LINKED"
    | "SOURCE_UNLINKED"
    | "REQUEST_RECEIVED"
    | "CONSENT_APPROVED"
    | "CONSENT_REJECTED"
    | "FETCH_GRANTED"
    | "CONSENT_REVOKED"
    | "CONSENT_EXPIRED";
  detail: Record<string, unknown>;
};

/**
 * Records an event in the caller's transaction, so it's written exactly when the change it describes is.
 * A trigger numbers the entry and chains it to the one before, which makes writers take turns until
 * they commit. If the transaction also queues news for an org, write this first.
 */
export async function writeAudit(client: pg.PoolClient, entry: AuditEntry): Promise<void> {
  await client.query(
    "INSERT INTO audit_log (person_id, consent_id, actor, action, detail) VALUES ($1, $2, $3, $4, $5)",
    [entry.personId, entry.consentId ?? null, entry.actor, entry.action, JSON.stringify(entry.detail)],
  );
}

export type ChainCheck =
  | { ok: true; count: number; head: string | null }
  | { ok: false; brokenAt: bigint };

/**
 * Recomputes every hash and reports the first entry that doesn't fit. A removed entry shows up at the
 * one after it. Removing the newest entries, or rewriting the whole chain, still looks fine from in
 * here. Comparing `count` and `head` with a copy kept somewhere else is what catches that.
 */
export async function verifyChain(db: pg.Pool | pg.PoolClient): Promise<ChainCheck> {
  const { rows } = await db.query<{ count: bigint; head: string | null; broken_at: bigint | null }>(
    `SELECT count(*) AS count,
            encode((SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1), 'hex') AS head,
            min(id) FILTER (WHERE NOT fits) AS broken_at
       FROM (SELECT id, hash,
                    prev_hash = lag(hash, 1, audit_genesis()) OVER (ORDER BY id)
                      AND hash = audit_hash(prev_hash, id, at, person_id, consent_id, actor, action, detail) AS fits
               FROM audit_log) entries`,
  );
  const { count, head, broken_at } = rows[0]!;
  return broken_at === null ? { ok: true, count: Number(count), head } : { ok: false, brokenAt: broken_at };
}

const KEEP_ANSWER_MS = 10_000;

/** GET /cm/audit/verify, open to anyone. The answer holds no personal data and can be 10 seconds old. */
export function createAuditRouter(pool: pg.Pool, now: () => number): Router {
  const router = express.Router();
  // A check reads the whole log. Keeping its answer for a while means asking often can't keep the database busy.
  let last: { answer: Promise<ChainCheck>; until: number } | undefined;

  function check(): Promise<ChainCheck> {
    if (last && now() < last.until) return last.answer;
    const current = { answer: verifyChain(pool), until: Infinity };
    last = current;
    current.answer.then(
      () => (current.until = now() + KEEP_ANSWER_MS),
      () => (last = undefined), // A failed check isn't kept, so the next caller tries again.
    );
    return current.answer;
  }

  router.get("/audit/verify", async (_req, res) => {
    const result = await check();
    res.set("cache-control", "no-store").json(result.ok ? result : { ok: false, brokenAt: String(result.brokenAt) });
  });
  return router;
}
