import express, { type RequestHandler, type Router } from "express";
import type { AppDeps } from "../app.ts";
import type { Participant } from "../platform/directory.ts";

/** ₹3,00,000 in paise. Income arrives in paise as a string, so compare as BigInt. */
const INCOME_LIMIT = 30_000_000n;
const STATE = "Maharashtra";

type Facts = { INCOME?: Record<string, unknown>; ADDRESS?: Record<string, unknown> };
export type HousingDecision = { outcome: "eligible" | "not_eligible" | "cannot_decide"; reasons: string[] };

/**
 * The scheme's rule: income at or under ₹3,00,000 and living in Maharashtra. If anything it needs is
 * missing or unreadable it says so instead of deciding, so a person is never turned down by a gap.
 */
export function decideHousing(facts: Facts): HousingDecision {
  const missing: string[] = [];
  const rawIncome = facts.INCOME?.gross_annual_income;
  const state = facts.ADDRESS?.state;
  if (typeof rawIncome !== "string" || !/^\d+$/.test(rawIncome)) missing.push(facts.INCOME ? "Income could not be read" : "Income not received");
  if (typeof state !== "string" || !state) missing.push(facts.ADDRESS ? "State could not be read" : "Address not received");
  if (missing.length) return { outcome: "cannot_decide", reasons: missing };

  const reasons: string[] = [];
  if (BigInt(rawIncome as string) > INCOME_LIMIT) reasons.push("Income above ₹3,00,000");
  if ((state as string).trim().toLowerCase() !== STATE.toLowerCase()) reasons.push(`Lives outside ${STATE}`);
  return { outcome: reasons.length ? "not_eligible" : "eligible", reasons };
}

/** GET /orgs/housing-scheme/api/consents/:cid: the latest data received under a consent, and the decision. */
export function createHousingRouter(deps: AppDeps, org: Participant, requireAuth: RequestHandler): Router {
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
    const facts = Object.fromEntries(rows.map((r) => [r.fact_type, r.data]));
    res.json({
      consentId: req.params.cid,
      received: rows.map((r) => ({
        factType: r.fact_type,
        sourceId: r.source_id,
        data: r.data,
        receivedAt: r.received_at.toISOString(),
        deleteAfter: r.delete_after.toISOString(),
      })),
      decision: decideHousing(facts),
    });
  });
  return router;
}
