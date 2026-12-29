import express, { type RequestHandler, type Router } from "express";
import { decodeJwt } from "jose";
import type { AppDeps } from "../app.ts";
import type { ConsentArtefact } from "../platform/artefact.ts";
import { FACT_LABELS, FIELD_LABELS } from "../platform/catalogue.ts";
import { writeAudit } from "./audit.ts";
import { writeOutbox } from "./outbox.ts";
import { inTransaction } from "./transaction.ts";

const DAY_MS = 86_400_000;

type ConsentRow = {
  id: string;
  request_id: string;
  org_id: string;
  artefact_jws: string;
  status: string;
  fetch_count: number;
  max_fetches: number;
  consent_expiry: Date;
  revoked_at: Date | null;
  created_at: Date;
  last_received_at: Date | null;
};

/** The person's own consents: GET /cm/api/consents?state=active|past and POST /cm/api/consents/:id/revoke. */
export function createMyConsentsRouter(deps: AppDeps, identify: RequestHandler): Router {
  const pool = deps.pools.cm;
  const router = express.Router();
  router.use(identify);

  router.get("/", async (req, res) => {
    const state = req.query.state ?? "active";
    if (state !== "active" && state !== "past") return void res.status(400).json({ error: "invalid_state" });
    // Compares the date as well as the status, so a consent that ran out seconds ago is already past.
    const active = "c.status = 'ACTIVE' AND c.consent_expiry > $2";
    const { rows } = await pool.query<ConsentRow>(
      `SELECT c.*, CASE WHEN c.status = 'ACTIVE' AND c.consent_expiry <= $2 THEN 'EXPIRED' ELSE c.status END AS status,
              (SELECT max(a.at) FROM audit_log a WHERE a.consent_id = c.id AND a.action = 'FETCH_GRANTED') AS last_received_at
         FROM consents c
        WHERE c.person_id = $1 AND ${state === "active" ? active : `NOT (${active})`}
        ORDER BY c.created_at DESC, c.id DESC LIMIT 100`,
      [res.locals.userId, new Date(deps.now())],
    );
    res.json({ consents: rows.map(summary) });
  });

  function summary(row: ConsentRow) {
    // The artefact is the consent manager's own signed record, so its contents are trusted here.
    const artefact = decodeJwt(row.artefact_jws) as unknown as ConsentArtefact;
    const received = row.last_received_at;
    return {
      id: row.id,
      requestId: row.request_id,
      orgId: row.org_id,
      orgName: deps.directory.byId(row.org_id)?.name ?? row.org_id,
      purpose: artefact.purpose,
      status: row.status,
      items: artefact.items.map((item) => ({
        factType: item.factType,
        label: FACT_LABELS[item.factType],
        fields: item.fields.map((name) => ({ name, label: FIELD_LABELS[name] ?? name })),
      })),
      declinedItems: artefact.declinedItems.map((item) => ({ factType: item.factType, label: FACT_LABELS[item.factType] })),
      fetchCount: row.fetch_count,
      maxFetches: row.max_fetches,
      approvedAt: row.created_at.toISOString(),
      expiresAt: row.consent_expiry.toISOString(),
      revokedAt: row.revoked_at?.toISOString() ?? null,
      lastReceivedAt: received?.toISOString() ?? null,
      // How long the org may keep what it last received. Revoking doesn't shorten it.
      deleteBy: received ? new Date(received.getTime() + artefact.dataLife.value * DAY_MS).toISOString() : null,
    };
  }

  // Safe to repeat: a consent that has already ended keeps its status, and nothing more is logged.
  router.post("/:id/revoke", async (req, res) => {
    const personId = res.locals.userId as bigint;
    const consentId = req.params.id as string;
    const now = new Date(deps.now());
    const status = await inTransaction(pool, async (client) => {
      // Waits for a grant being written (it holds FOR SHARE), and any grant after this commit is refused.
      const { rows } = await client.query<{ status: string; consent_expiry: Date; org_id: string; request_id: string }>(
        "SELECT status, consent_expiry, org_id, request_id FROM consents WHERE id = $1 AND person_id = $2 FOR UPDATE",
        [consentId, personId],
      );
      const consent = rows[0];
      if (!consent) return null;
      if (consent.status !== "ACTIVE") return consent.status;
      const news = { orgId: consent.org_id, requestId: consent.request_id, consentId };
      if (consent.consent_expiry <= now) {
        await client.query("UPDATE consents SET status = 'EXPIRED' WHERE id = $1", [consentId]);
        await writeAudit(client, { personId, consentId, actor: "cm", action: "CONSENT_EXPIRED", detail: {} });
        await writeOutbox(client, { ...news, type: "consent.expired" }, now);
        return "EXPIRED";
      }
      await client.query("UPDATE consents SET status = 'REVOKED', revoked_at = $2 WHERE id = $1", [consentId, now]);
      await writeAudit(client, { personId, consentId, actor: "person", action: "CONSENT_REVOKED", detail: {} });
      await writeOutbox(client, { ...news, type: "consent.revoked" }, now);
      return "REVOKED";
    });
    if (status === null) return void res.status(404).json({ error: "not_found" });
    res.json({ status });
  });

  return router;
}
