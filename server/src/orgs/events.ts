import type { RequestHandler } from "express";
import type pg from "pg";

/**
 * News can arrive twice or out of order, so each kind says which statuses it may replace. An approval
 * that turns up after the revoke changes nothing.
 */
const CHANGES: Record<string, { to: string; from: string[] }> = {
  "consent.approved": { to: "APPROVED", from: ["PENDING"] },
  "consent.rejected": { to: "REJECTED", from: ["PENDING"] },
  "consent.revoked": { to: "REVOKED", from: ["PENDING", "APPROVED"] },
  "consent.expired": { to: "EXPIRED", from: ["PENDING", "APPROVED"] },
};

/** Where the consent manager tells this org what happened to its requests. */
export function createEventsHandler(pool: pg.Pool): RequestHandler {
  return async (req, res) => {
    const { type, requestId, consentId = null } = req.body ?? {};
    const change = typeof type === "string" && Object.hasOwn(CHANGES, type) ? CHANGES[type] : undefined;
    if (!change || typeof requestId !== "string") return void res.status(400).json({ error: "invalid_event" });
    const { rowCount } = await pool.query(
      `UPDATE requests SET status = CASE WHEN status = ANY($3) THEN $2 ELSE status END, consent_id = coalesce(consent_id, $4)
        WHERE request_id = $1`,
      [requestId, change.to, change.from, consentId],
    );
    // Not saved here yet. Refusing it means the consent manager will send it again.
    if (!rowCount) return void res.status(404).json({ error: "unknown_request" });
    res.status(204).end();
  };
}
