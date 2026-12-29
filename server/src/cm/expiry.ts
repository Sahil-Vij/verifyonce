import type { RequestHandler } from "express";
import type pg from "pg";
import { writeAudit } from "./audit.ts";
import { writeOutbox } from "./outbox.ts";
import { inTransaction } from "./transaction.ts";

const SWEEP_EVERY_MS = 60_000;
const BATCH = 500;

/**
 * Marks active consents past their end date as EXPIRED and returns how many. Nothing depends on this
 * for safety, since every fetch checks the date itself. It keeps the stored status and the log right.
 */
export async function sweepExpired(pool: pg.Pool, now: Date): Promise<number> {
  let total = 0;
  for (;;) {
    const swept = await inTransaction(pool, async (client) => {
      // SKIP LOCKED: a consent being revoked or fetched right now is left for the next sweep.
      const { rows } = await client.query<{ id: string; person_id: bigint; org_id: string; request_id: string }>(
        `UPDATE consents SET status = 'EXPIRED'
          WHERE id IN (SELECT id FROM consents WHERE status = 'ACTIVE' AND consent_expiry <= $1
                       ORDER BY consent_expiry LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
          RETURNING id, person_id, org_id, request_id`,
        [now],
      );
      for (const row of rows) {
        await writeAudit(client, { personId: row.person_id, consentId: row.id, actor: "cm", action: "CONSENT_EXPIRED", detail: {} });
        await writeOutbox(client, { orgId: row.org_id, type: "consent.expired", requestId: row.request_id, consentId: row.id }, now);
      }
      return rows.length;
    });
    total += swept;
    if (swept < BATCH) return total;
  }
}

/** Runs the sweep behind requests, at most once a minute, so there's no cron job. The request doesn't wait for it. */
export function sweepOnRequest(pool: pg.Pool, now: () => number): RequestHandler {
  let last = -Infinity;
  return (_req, _res, next) => {
    if (now() - last >= SWEEP_EVERY_MS) {
      last = now();
      sweepExpired(pool, new Date(last)).catch((err) => console.error("expiry sweep failed", err));
    }
    next();
  };
}
