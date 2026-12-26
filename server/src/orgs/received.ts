import express, { type RequestHandler, type Router } from "express";
import type { AppDeps } from "../app.ts";
import type { FactType } from "../platform/catalogue.ts";
import type { Participant } from "../platform/directory.ts";

export type Facts = Partial<Record<FactType, Record<string, unknown>>>;
/** An org's own rule. declined lists what the person chose not to share, as opposed to what never arrived. */
export type Decide = (facts: Facts, declined: readonly FactType[]) => { outcome: string; reasons: string[] };

/** GET /orgs/<id>/api/consents/:cid: the latest data received under a consent, and the org's decision on it. */
export function createReceivedRouter(deps: AppDeps, org: Participant, requireAuth: RequestHandler, decide: Decide): Router {
  const pool = deps.pools[org.roleId];
  const router = express.Router();
  router.get("/:cid", requireAuth, async (req, res) => {
    // An on-demand consent can be fetched more than once; the newest copy of each fact is the one that counts.
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (fact_type) fact_type, source_id, item_index, data, received_at, delete_after
         FROM received WHERE consent_id = $1
        ORDER BY fact_type, received_at DESC`,
      [req.params.cid],
    );
    if (!rows.length) return void res.status(404).json({ error: "nothing_received" });
    rows.sort((a, b) => a.item_index - b.item_index);
    const consent = await pool.query("SELECT declined FROM fetched_consents WHERE consent_id = $1", [req.params.cid]);
    const declined: FactType[] = consent.rows[0]?.declined ?? [];
    res.json({
      consentId: req.params.cid,
      received: rows.map((r) => ({
        factType: r.fact_type,
        sourceId: r.source_id,
        data: r.data,
        receivedAt: r.received_at.toISOString(),
        deleteAfter: r.delete_after.toISOString(),
      })),
      declined,
      decision: decide(Object.fromEntries(rows.map((r) => [r.fact_type, r.data])), declined),
    });
  });
  return router;
}
