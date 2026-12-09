import express, { type RequestHandler, type Router } from "express";
import type { AppDeps } from "../app.ts";
import { signArtefact } from "../platform/artefact.ts";
import type { Participant } from "../platform/directory.ts";
import { buildArtefact, parseChoices, type LiveLink, type StoredRequest } from "./artefact.ts";
import { newId } from "./ids.ts";

/** The person's answer: POST /cm/api/requests/:id/approve and /reject. */
export function createApprovalRouter(deps: AppDeps, identify: RequestHandler): Router {
  const pool = deps.pools.cm;
  const router = express.Router();
  router.use(identify);

  /**
   * Runs fn with the person's request row locked, so two tabs answering at once are decided one
   * after the other: the second sees the first's answer and gets 409.
   */
  async function withPendingRequest(
    personId: bigint,
    requestId: string,
    res: express.Response,
    fn: (client: import("pg").PoolClient, request: StoredRequest) => Promise<void>,
  ) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<StoredRequest & { status: string }>(
        "SELECT * FROM consent_requests WHERE id = $1 AND person_id = $2 FOR UPDATE",
        [requestId, personId],
      );
      if (!rows[0]) {
        await client.query("ROLLBACK");
        return void res.status(404).json({ error: "not_found" });
      }
      if (rows[0].status !== "PENDING") {
        await client.query("ROLLBACK");
        return void res.status(409).json({ error: "request_not_pending" });
      }
      await fn(client, rows[0]);
      if (!res.headersSent) throw new Error("approval handler sent no response");
      await client.query(res.statusCode < 300 ? "COMMIT" : "ROLLBACK");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  router.post("/:id/approve", async (req, res) => {
    const personId = res.locals.userId as bigint;
    await withPendingRequest(personId, req.params.id, res, async (client, request) => {
      const choices = parseChoices(req.body?.choices, request.items.length);
      if (!choices) return void res.status(400).json({ error: "invalid_request", detail: "choices must list each item at most once" });
      const links = await client.query<LiveLink>(
        "SELECT id::text, source_id, link_ref FROM links WHERE person_id = $1 AND unlinked_at IS NULL ORDER BY id",
        [personId],
      );
      const consentId = newId("c", deps.now());
      const artefact = buildArtefact(request, choices, links.rows, { consentId, customerId: `cm:person:p_${personId}` }, deps.now());
      if ("error" in artefact) return void res.status(400).json(artefact);

      const jws = await signArtefact(artefact, deps.keys.cm);
      await client.query(
        `INSERT INTO consents (id, request_id, artefact_jws, org_id, person_id, consent_start, consent_expiry, max_fetches)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [consentId, request.id, jws, request.org_id, personId, artefact.consentStart, artefact.consentExpiry, artefact.maxFetches],
      );
      await client.query("UPDATE consent_requests SET status = 'APPROVED', decided_at = now() WHERE id = $1", [request.id]);
      res.status(201).json({ consentId });
    });
  });

  router.post("/:id/reject", async (req, res) => {
    await withPendingRequest(res.locals.userId as bigint, req.params.id, res, async (client, request) => {
      await client.query("UPDATE consent_requests SET status = 'REJECTED', decided_at = now() WHERE id = $1", [request.id]);
      res.status(204).end();
    });
  });
  return router;
}

/** GET /cm/consents/:id: the signed artefact and its live status, for the org it was issued to. */
export function createConsentRouter(deps: AppDeps): Router {
  const router = express.Router();
  router.get("/consents/:id", deps.requireSigned("cm", { from: ["org"] }), async (req, res) => {
    const org = res.locals.caller as Participant;
    const { rows } = await deps.pools.cm.query("SELECT org_id, status, artefact_jws FROM consents WHERE id = $1", [req.params.id]);
    if (!rows[0]) return void res.status(404).json({ error: "not_found" });
    if (rows[0].org_id !== org.id) return void res.status(403).json({ error: "not_your_consent" });
    res.json({ status: rows[0].status, artefact: rows[0].artefact_jws });
  });
  return router;
}
