import express, { type RequestHandler, type Router } from "express";
import type { AppDeps } from "../app.ts";
import { FACT_LABELS, FIELD_LABELS, sourcesFor, type FactType } from "../platform/catalogue.ts";
import type { Participant } from "../platform/directory.ts";
import { writeAudit } from "./audit.ts";
import { newId } from "./ids.ts";
import { PURPOSES, type PurposeCode } from "./purposes.ts";
import { inTransaction } from "./transaction.ts";
import { validateConsentRequest, type RequestItem } from "./validate-request.ts";


type RequestRow = {
  id: string;
  org_id: string;
  purpose_code: PurposeCode;
  items: RequestItem[];
  fetch_type: string;
  max_fetches: number;
  duration_days: number;
  data_life_days: number;
  data_range: { from: string; to: string } | null;
  status: string;
  created_at: Date;
  consent_id?: string | null;
};

/** POST /cm/consent-requests: an organisation, signed with its own key, asks a person for data. */
export function createConsentRequestRouter(deps: AppDeps): Router {
  const router = express.Router();
  router.post("/consent-requests", deps.requireSigned("cm", { from: ["org"] }), async (req, res) => {
    const org = res.locals.caller as Participant;
    const checked = validateConsentRequest(req.body, org);
    if ("error" in checked) return void res.status(checked.status).json({ error: checked.error, detail: checked.detail });
    const r = checked.value;

    const person = await deps.pools.cm.query("SELECT id, handle FROM people WHERE lower(handle) = $1", [r.personHandle]);
    if (!person.rowCount) return void res.status(404).json({ error: "unknown_person", detail: `no person with handle ${r.personHandle}` });

    const id = newId("cr", deps.now());
    const personId = person.rows[0].id as bigint;
    await inTransaction(deps.pools.cm, async (client) => {
      await client.query(
        `INSERT INTO consent_requests
           (id, org_id, person_id, purpose_code, items, fetch_type, max_fetches, duration_days, data_life_days, data_range)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [id, org.id, personId, r.purposeCode, JSON.stringify(r.items), r.fetchType, r.maxFetches, r.durationDays, r.dataLifeDays, r.dataRange && JSON.stringify(r.dataRange)],
      );
      await writeAudit(client, {
        personId,
        actor: org.id,
        action: "REQUEST_RECEIVED",
        detail: { requestId: id, purposeCode: r.purposeCode, items: r.items.map(({ factType, fields }) => ({ factType, fields })) },
      });
    });
    res.status(201).json({ requestId: id, personHandle: person.rows[0].handle });
  });

  // How the person answered, and the consent if they approved, so the org can go and fetch.
  router.get("/consent-requests/:id", deps.requireSigned("cm", { from: ["org"] }), async (req, res) => {
    const org = res.locals.caller as Participant;
    const { rows } = await deps.pools.cm.query(
      "SELECT r.org_id, r.status, c.id AS consent_id FROM consent_requests r LEFT JOIN consents c ON c.request_id = r.id WHERE r.id = $1",
      [req.params.id],
    );
    if (!rows[0]) return void res.status(404).json({ error: "not_found" });
    if (rows[0].org_id !== org.id) return void res.status(403).json({ error: "not_your_request" });
    res.json({ requestId: req.params.id, status: rows[0].status, consentId: rows[0].consent_id ?? null });
  });
  return router;
}

/** The person's inbox: GET /cm/api/requests and GET /cm/api/requests/:id. */
export function createPersonRequestsRouter(deps: AppDeps, identify: RequestHandler): Router {
  const pool = deps.pools.cm;
  const router = express.Router();
  router.use(identify);

  const summary = (row: RequestRow) => ({
    id: row.id,
    orgId: row.org_id,
    orgName: deps.directory.byId(row.org_id)?.name ?? row.org_id,
    purpose: { code: row.purpose_code, text: PURPOSES[row.purpose_code] },
    status: row.status,
    createdAt: row.created_at.toISOString(),
  });

  router.get("/", async (req, res) => {
    const status = req.query.status ?? "pending";
    if (status !== "pending" && status !== "all") return void res.status(400).json({ error: "invalid_status" });
    const { rows } = await pool.query<RequestRow>(
      `SELECT * FROM consent_requests WHERE person_id = $1 ${status === "pending" ? "AND status = 'PENDING'" : ""}
       ORDER BY created_at DESC, id DESC LIMIT 100`,
      [res.locals.userId],
    );
    res.json({ requests: rows.map(summary) });
  });

  router.get("/:id", async (req, res) => {
    const personId = res.locals.userId as bigint;
    const { rows } = await pool.query<RequestRow>(
      `SELECT r.*, c.id AS consent_id FROM consent_requests r LEFT JOIN consents c ON c.request_id = r.id
       WHERE r.id = $1 AND r.person_id = $2`,
      [req.params.id, personId],
    );
    const row = rows[0];
    if (!row) return void res.status(404).json({ error: "not_found" });

    // For each item, the person's own linked sources that can answer it, so the consent screen can
    // offer a choice, or say which source to link first.
    const links = await pool.query("SELECT id::text, source_id, hint FROM links WHERE person_id = $1 AND unlinked_at IS NULL ORDER BY id", [personId]);
    const items = row.items.map((item) => {
      const availableFrom = sourcesFor(item.factType);
      return {
        factType: item.factType,
        label: FACT_LABELS[item.factType as FactType],
        required: item.required,
        fields: item.fields.map((name) => ({ name, label: FIELD_LABELS[name] ?? name })),
        availableFrom,
        sources: links.rows
          .filter((l) => availableFrom.includes(l.source_id))
          .map((l) => ({ linkId: l.id, sourceId: l.source_id, sourceName: deps.directory.byId(l.source_id)?.name ?? l.source_id, hint: l.hint })),
      };
    });
    res.json({
      ...summary(row),
      fetchType: row.fetch_type,
      maxFetches: row.max_fetches,
      durationDays: row.duration_days,
      dataLifeDays: row.data_life_days,
      dataRange: row.data_range,
      consentId: row.consent_id ?? null,
      items,
    });
  });
  return router;
}
