import { randomBytes } from "node:crypto";
import express, { type RequestHandler, type Router } from "express";
import type { AppDeps } from "../app.ts";
import { FACT_LABELS, FIELD_LABELS, sourcesFor, type FactType } from "../platform/catalogue.ts";
import type { Participant } from "../platform/directory.ts";
import { PURPOSES, type PurposeCode } from "./purposes.ts";
import { validateConsentRequest, type RequestItem } from "./validate-request.ts";

/** Sortable by creation time, unguessable after that: "cr_" + base36 milliseconds + 16 hex chars. */
export function newRequestId(now: number): string {
  return `cr_${now.toString(36).padStart(10, "0")}${randomBytes(8).toString("hex")}`;
}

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

    const id = newRequestId(deps.now());
    await deps.pools.cm.query(
      `INSERT INTO consent_requests
         (id, org_id, person_id, purpose_code, items, fetch_type, max_fetches, duration_days, data_life_days, data_range)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, org.id, person.rows[0].id, r.purposeCode, JSON.stringify(r.items), r.fetchType, r.maxFetches, r.durationDays, r.dataLifeDays, r.dataRange && JSON.stringify(r.dataRange)],
    );
    res.status(201).json({ requestId: id, personHandle: person.rows[0].handle });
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
    const { rows } = await pool.query<RequestRow>("SELECT * FROM consent_requests WHERE id = $1 AND person_id = $2", [req.params.id, personId]);
    const row = rows[0];
    if (!row) return void res.status(404).json({ error: "not_found" });

    // For each item, the person's own linked sources that can answer it, so the consent screen can
    // offer a choice, or say which source to link first.
    const links = await pool.query("SELECT source_id, hint FROM links WHERE person_id = $1 AND unlinked_at IS NULL", [personId]);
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
          .map((l) => ({ sourceId: l.source_id, sourceName: deps.directory.byId(l.source_id)?.name ?? l.source_id, hint: l.hint })),
      };
    });
    res.json({
      ...summary(row),
      fetchType: row.fetch_type,
      maxFetches: row.max_fetches,
      durationDays: row.duration_days,
      dataLifeDays: row.data_life_days,
      dataRange: row.data_range,
      items,
    });
  });
  return router;
}
