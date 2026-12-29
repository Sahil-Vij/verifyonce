import express, { type RequestHandler, type Router } from "express";
import type { AppDeps } from "../app.ts";
import type { Participant } from "../platform/directory.ts";

const ASK_FIELDS = ["personHandle", "purposeCode", "items", "fetchType", "maxFetches", "durationDays", "dataLifeDays", "dataRange"] as const;

/**
 * The staff side of consent requests. The org checks nothing itself: it signs the request with its own
 * key and forwards it, and the consent manager decides. Only accepted requests are kept here.
 */
export function createOrgRequestsRouter(deps: AppDeps, org: Participant, requireAuth: RequestHandler): Router {
  const pool = deps.pools[org.roleId];
  const router = express.Router();
  router.use(requireAuth);

  router.post("/", async (req, res) => {
    const body = req.body ?? {};
    const ask = Object.fromEntries(ASK_FIELDS.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
    let reply;
    try {
      reply = await deps.send(org.roleId, "cm", "POST", "/consent-requests", ask);
    } catch {
      return void res.status(502).json({ error: "consent_manager_unavailable" });
    }
    if (reply.status !== 201) return void res.status(reply.status).json(reply.body ?? { error: "consent_manager_error" });

    await pool.query(
      `INSERT INTO requests
         (request_id, person_handle, purpose_code, items, fetch_type, max_fetches, duration_days, data_life_days, data_range, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        reply.body.requestId,
        reply.body.personHandle,
        ask.purposeCode,
        JSON.stringify(ask.items),
        ask.fetchType,
        ask.maxFetches,
        ask.durationDays,
        ask.dataLifeDays,
        ask.dataRange == null ? null : JSON.stringify(ask.dataRange),
        res.locals.userId,
      ],
    );
    res.status(201).json({ requestId: reply.body.requestId });
  });

  router.get("/", async (_req, res) => {
    const { rows } = await pool.query("SELECT * FROM requests ORDER BY created_at DESC, request_id DESC LIMIT 100");
    // The consent manager sends word of each answer, but ask about the ones still waiting in case it was missed.
    // If the consent manager can't be reached, the list still loads with what we knew.
    await Promise.all(
      rows
        .filter((r) => r.status === "PENDING")
        .map(async (r) => {
          const reply = await deps.send(org.roleId, "cm", "GET", `/consent-requests/${encodeURIComponent(r.request_id)}`).catch(() => null);
          if (reply?.status !== 200 || reply.body.status === "PENDING") return;
          r.status = reply.body.status;
          r.consent_id = reply.body.consentId;
          await pool.query("UPDATE requests SET status = $2, consent_id = $3 WHERE request_id = $1 AND status = 'PENDING'", [r.request_id, r.status, r.consent_id]);
        }),
    );
    res.json({
      requests: rows.map((r) => ({
        requestId: r.request_id,
        personHandle: r.person_handle,
        purposeCode: r.purpose_code,
        items: r.items,
        fetchType: r.fetch_type,
        maxFetches: r.max_fetches,
        durationDays: r.duration_days,
        dataLifeDays: r.data_life_days,
        dataRange: r.data_range,
        status: r.status,
        consentId: r.consent_id ?? null,
        createdAt: r.created_at.toISOString(),
      })),
    });
  });
  return router;
}
