import express, { type RequestHandler, type Router } from "express";
import type { AppDeps } from "../app.ts";
import { signArtefact } from "../platform/artefact.ts";
import type { Participant } from "../platform/directory.ts";
import { writeAudit } from "./audit.ts";
import { buildArtefact, parseChoices, type LiveLink, type StoredRequest } from "./artefact.ts";
import { newId } from "./ids.ts";
import { writeOutbox } from "./outbox.ts";

/** The person's answer: POST /cm/api/requests/:id/approve and /reject. */
export function createApprovalRouter(deps: AppDeps, identify: RequestHandler): Router {
  const pool = deps.pools.cm;
  const router = express.Router();
  router.use(identify);

  type Reply = { status: number; body?: unknown };

  /**
   * Runs fn with the person's request row locked, so two tabs answering at once are decided one
   * after the other: the second sees the first's answer and gets 409. The reply is sent only after
   * the commit, so a client that acts on it at once (an org reading the new consent) finds it there.
   */
  async function withPendingRequest(
    personId: bigint,
    requestId: string,
    res: express.Response,
    fn: (client: import("pg").PoolClient, request: StoredRequest) => Promise<Reply>,
  ) {
    const client = await pool.connect();
    let reply: Reply;
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<StoredRequest & { status: string }>(
        "SELECT * FROM consent_requests WHERE id = $1 AND person_id = $2 FOR UPDATE",
        [requestId, personId],
      );
      if (!rows[0]) reply = { status: 404, body: { error: "not_found" } };
      else if (rows[0].status !== "PENDING") reply = { status: 409, body: { error: "request_not_pending" } };
      else reply = await fn(client, rows[0]);
      await client.query(reply.status < 300 ? "COMMIT" : "ROLLBACK");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    if (reply.body === undefined) res.status(reply.status).end();
    else res.status(reply.status).json(reply.body);
  }

  router.post("/:id/approve", async (req, res) => {
    const personId = res.locals.userId as bigint;
    await withPendingRequest(personId, req.params.id, res, async (client, request) => {
      const choices = parseChoices(req.body?.choices, request.items.length);
      if (!choices) return { status: 400, body: { error: "invalid_request", detail: "choices must list each item at most once" } };
      const links = await client.query<LiveLink>(
        "SELECT id::text, source_id, link_ref FROM links WHERE person_id = $1 AND unlinked_at IS NULL ORDER BY id",
        [personId],
      );
      const consentId = newId("c", deps.now());
      const artefact = buildArtefact(request, choices, links.rows, { consentId, customerId: `cm:person:p_${personId}` }, deps.now());
      if ("error" in artefact) return { status: 400, body: artefact };

      const jws = await signArtefact(artefact, deps.keys.cm);
      await client.query(
        `INSERT INTO consents (id, request_id, artefact_jws, org_id, person_id, consent_start, consent_expiry, max_fetches)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [consentId, request.id, jws, request.org_id, personId, artefact.consentStart, artefact.consentExpiry, artefact.maxFetches],
      );
      await client.query("UPDATE consent_requests SET status = 'APPROVED', decided_at = now() WHERE id = $1", [request.id]);
      await writeAudit(client, {
        personId,
        consentId,
        actor: "person",
        action: "CONSENT_APPROVED",
        detail: {
          requestId: request.id,
          orgId: request.org_id,
          items: artefact.items.map(({ source, factType, fields }) => ({ source, factType, fields })),
          declinedItems: artefact.declinedItems,
        },
      });
      await writeOutbox(client, { orgId: request.org_id, type: "consent.approved", requestId: request.id, consentId }, new Date(deps.now()));
      return { status: 201, body: { consentId } };
    });
  });

  router.post("/:id/reject", async (req, res) => {
    const personId = res.locals.userId as bigint;
    await withPendingRequest(personId, req.params.id, res, async (client, request) => {
      await client.query("UPDATE consent_requests SET status = 'REJECTED', decided_at = now() WHERE id = $1", [request.id]);
      await writeAudit(client, { personId, actor: "person", action: "CONSENT_REJECTED", detail: { requestId: request.id, orgId: request.org_id } });
      await writeOutbox(client, { orgId: request.org_id, type: "consent.rejected", requestId: request.id, consentId: null }, new Date(deps.now()));
      return { status: 204 };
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
