import express, { type Router } from "express";
import { decodeJwt } from "jose";
import type pg from "pg";
import type { AppDeps } from "../app.ts";
import type { ConsentArtefact } from "../platform/artefact.ts";
import type { Participant } from "../platform/directory.ts";
import { signGrant } from "../platform/grant.ts";
import { writeAudit } from "./audit.ts";
import { newId } from "./ids.ts";

export const SESSION_TTL_MS = 5 * 60_000;

type ConsentState = {
  status: "ACTIVE" | "REVOKED" | "EXPIRED" | "EXHAUSTED";
  revoked_at: Date | null;
  consent_start: Date;
  consent_expiry: Date;
  fetch_count: number;
  max_fetches: number;
};

/** Why a consent can't be used right now, or null if it can. Exhausted only matters for new sessions. */
function blocked(c: ConsentState, now: Date, opening: boolean): string | null {
  if (c.revoked_at || c.status === "REVOKED") return "consent_revoked";
  if (c.status === "EXPIRED" || now >= c.consent_expiry) return "consent_expired";
  if (now < c.consent_start) return "consent_not_active";
  if (opening && (c.status === "EXHAUSTED" || c.fetch_count >= c.max_fetches)) return "consent_exhausted";
  if (c.status !== "ACTIVE" && c.status !== "EXHAUSTED") return "consent_not_active";
  return null;
}

async function inTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

class Refusal {
  readonly status: number;
  readonly error: string;
  constructor(status: number, error: string) {
    this.status = status;
    this.error = error;
  }
}

/**
 * Fetching, as the consent manager sees it. An org opens a session, which uses up one fetch. Each
 * source then asks for a grant for its own item in that session, and only releases data against it.
 */
export function createSessionRouter(deps: AppDeps): Router {
  const pool = deps.pools.cm;
  const router = express.Router();

  router.post("/consents/:id/fetch-sessions", deps.requireSigned("cm", { from: ["org"] }), async (req, res) => {
    const org = res.locals.caller as Participant;
    const now = new Date(deps.now());
    const result = await inTransaction(pool, async (client) => {
      // One statement checks the consent is usable and counts the fetch, so two orgs' workers racing
      // for the last fetch can't both get it: the second waits for the row and then sees it used up.
      const counted = await client.query(
        `UPDATE consents
            SET fetch_count = fetch_count + 1,
                status = CASE WHEN fetch_count + 1 >= max_fetches THEN 'EXHAUSTED' ELSE status END
          WHERE id = $1 AND org_id = $2 AND status = 'ACTIVE' AND revoked_at IS NULL
            AND $3 >= consent_start AND $3 < consent_expiry AND fetch_count < max_fetches
          RETURNING id`,
        [req.params.id, org.id, now],
      );
      if (counted.rowCount === 0) {
        const { rows } = await client.query<ConsentState>("SELECT * FROM consents WHERE id = $1 AND org_id = $2", [req.params.id, org.id]);
        if (!rows[0]) return new Refusal(404, "not_found");
        return new Refusal(409, blocked(rows[0], now, true) ?? "consent_not_active");
      }
      const sessionId = newId("fs", now.getTime());
      const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
      await client.query("INSERT INTO fetch_sessions (id, consent_id, opened_at, expires_at) VALUES ($1, $2, $3, $4)", [
        sessionId,
        req.params.id,
        now,
        expiresAt,
      ]);
      return { sessionId, expiresAt: expiresAt.toISOString() };
    });
    if (result instanceof Refusal) return void res.status(result.status).json({ error: result.error });
    res.status(201).json(result);
  });

  router.post("/fetch-sessions/:sid/grant", deps.requireSigned("cm", { from: ["source"] }), async (req, res) => {
    const source = res.locals.caller as Participant;
    const sid = req.params.sid as string;
    const itemIndex = req.body?.itemIndex;
    if (!Number.isInteger(itemIndex) || itemIndex < 0) return void res.status(400).json({ error: "invalid_request" });
    const now = new Date(deps.now());

    const result = await inTransaction(pool, async (client) => {
      // FOR SHARE on the consent: a revoke waits until this grant is written, and a grant started
      // after a revoke sees it. Grants for different items in the same session don't block each other.
      const { rows } = await client.query<ConsentState & { consent_id: string; person_id: bigint; expires_at: Date; artefact_jws: string }>(
        `SELECT s.consent_id, s.expires_at, c.person_id, c.status, c.revoked_at, c.consent_start, c.consent_expiry,
                c.fetch_count, c.max_fetches, c.artefact_jws
           FROM fetch_sessions s JOIN consents c ON c.id = s.consent_id
          WHERE s.id = $1
            FOR SHARE OF c`,
        [sid],
      );
      const row = rows[0];
      if (!row) return new Refusal(404, "session_not_found");
      if (now >= row.expires_at) return new Refusal(409, "session_expired");
      const reason = blocked(row, now, false);
      if (reason) return new Refusal(409, reason);

      // The artefact is the consent manager's own signed record, so its contents are trusted here.
      const artefact = decodeJwt(row.artefact_jws) as unknown as ConsentArtefact;
      const item = artefact.items[itemIndex];
      if (!item) return new Refusal(400, "invalid_request");
      if (item.source !== source.id) return new Refusal(403, "not_your_item");

      const inserted = await client.query(
        "INSERT INTO fetch_grants (session_id, item_index, granted_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [sid, itemIndex, now],
      );
      if (inserted.rowCount === 0) return new Refusal(409, "already_granted");

      await writeAudit(client, {
        personId: row.person_id,
        consentId: row.consent_id,
        actor: source.id,
        action: "FETCH_GRANTED",
        detail: { sessionId: sid, itemIndex, factType: item.factType, fields: item.fields },
      });
      const grant = await signGrant(
        {
          sid: sid,
          consentId: row.consent_id,
          itemIndex,
          source: item.source,
          linkRef: item.linkRef,
          factType: item.factType,
          fields: item.fields,
          dataRange: artefact.dataRange,
        },
        deps.keys.cm,
        deps.directory.byRole("cm").id,
        now.getTime(),
      );
      return { grant };
    });
    if (result instanceof Refusal) return void res.status(result.status).json({ error: result.error });
    res.json(result);
  });

  return router;
}
