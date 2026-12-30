import type { RequestHandler } from "express";
import type pg from "pg";
import type { Directory } from "../platform/directory.ts";
import type { Sender } from "../platform/signing.ts";

export type OutboxEvent = {
  orgId: string;
  type: "consent.approved" | "consent.rejected" | "consent.revoked" | "consent.expired";
  requestId: string;
  consentId: string | null;
};

/**
 * Queues news for an org in the caller's transaction, so it's saved exactly when the change is. Writers
 * take turns until they commit, so ids become visible in order. Otherwise event 6 could show up before
 * event 5, and an org reading "everything after 6" would never see 5. Call it last in a transaction.
 */
export async function writeOutbox(client: pg.PoolClient, event: OutboxEvent, now: Date): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('cm.outbox'))");
  await client.query(
    `INSERT INTO outbox (org_id, type, request_id, consent_id, created_at, next_attempt_at)
     VALUES ($1, $2, $3, $4, $5, $5)`,
    [event.orgId, event.type, event.requestId, event.consentId, now],
  );
}

type OutboxRow = { id: bigint; org_id: string; type: string; request_id: string; consent_id: string | null; created_at: Date };

/** An event as an org sees it, the same in a notification and in the feed. */
export const toEvent = (row: OutboxRow) => ({
  id: String(row.id),
  type: row.type,
  requestId: row.request_id,
  consentId: row.consent_id,
  at: row.created_at.toISOString(),
});

export type OutboxDeps = { pool: pg.Pool; directory: Directory; send: Sender };

/**
 * Sends the notifications that are due and returns how many arrived. Taking a row also books its next
 * try (10s, 20s, 40s, up to an hour), and that commits before anything is sent. So no lock is held while
 * an org is slow to answer, and a crash halfway only means the row is sent again. An org can therefore
 * hear the same news twice, or out of order, and has to cope with both.
 */
export async function deliverDue({ pool, directory, send }: OutboxDeps, now: Date, limit = 5): Promise<number> {
  const { rows } = await pool.query<OutboxRow>(
    `UPDATE outbox SET attempts = attempts + 1,
            next_attempt_at = $1::timestamptz + least(10 * 2 ^ least(attempts, 9), 3600) * interval '1 second'
      WHERE id IN (SELECT id FROM outbox WHERE delivered_at IS NULL AND next_attempt_at <= $1
                   ORDER BY next_attempt_at, id LIMIT $2 FOR UPDATE SKIP LOCKED)
      RETURNING id, org_id, type, request_id, consent_id, created_at`,
    [now, limit],
  );
  const arrived = await Promise.all(
    rows.map(async (row) => {
      const path = directory.byId(row.org_id)?.webhookPath;
      if (!path) return false;
      const reply = await send("cm", row.org_id, "POST", path, toEvent(row)).catch(() => null);
      if (!reply || reply.status >= 300) return false;
      await pool.query("UPDATE outbox SET delivered_at = $2 WHERE id = $1", [row.id, now]);
      return true;
    }),
  );
  return arrived.filter(Boolean).length;
}

/** Delivers once a response has gone out, so nobody waits for an org. Later requests pick up the retries. */
export function deliverAfterResponse(deps: OutboxDeps, now: () => number): RequestHandler {
  return (_req, res, next) => {
    res.on("finish", () => {
      deliverDue(deps, new Date(now())).catch((err) => console.error("outbox delivery failed", err));
    });
    next();
  };
}
