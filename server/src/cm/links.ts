import express, { type RequestHandler, type Router } from "express";
import type { AppDeps } from "../app.ts";
import { writeAudit } from "./audit.ts";
import { inTransaction } from "./transaction.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isText = (v: unknown, max = 64): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;

/**
 * Linking a person to a source. The identifier the person types is forwarded to the source and never
 * stored here: the consent manager keeps only the opaque link reference and a masked hint.
 */
export function createLinksRouter(deps: AppDeps, identify: RequestHandler): Router {
  const pool = deps.pools.cm;
  const router = express.Router();
  router.use(identify);

  const sourceName = (id: string) => deps.directory.byId(id)?.name ?? id;

  async function callSource(sourceId: string, subpath: string, body: unknown) {
    try {
      return await deps.send("cm", sourceId, "POST", subpath, body);
    } catch {
      return { status: 502, body: { error: "source_unavailable" } };
    }
  }

  router.post("/start", async (req, res) => {
    const personId = res.locals.userId as bigint;
    const { sourceId, externalId } = req.body ?? {};
    if (!isText(sourceId) || deps.directory.byId(sourceId)?.kind !== "source" || !isText(externalId)) {
      return void res.status(400).json({ error: "invalid_request" });
    }
    const active = await pool.query(
      "SELECT 1 FROM links WHERE person_id = $1 AND source_id = $2 AND unlinked_at IS NULL",
      [personId, sourceId],
    );
    if (active.rowCount) return void res.status(409).json({ error: "already_linked" });

    const reply = await callSource(sourceId, "/link/start", { externalId });
    if (reply.status !== 200) return void res.status(reply.status).json({ error: reply.body?.error ?? "source_error" });

    // Unconfirmed attempts are only useful for a few minutes; tidy old ones while we're here.
    await pool.query("DELETE FROM link_attempts WHERE created_at < now() - interval '1 hour'");
    const { rows } = await pool.query(
      "INSERT INTO link_attempts (person_id, source_id, source_attempt_id) VALUES ($1, $2, $3) RETURNING id",
      [personId, sourceId, reply.body.linkAttemptId],
    );
    res.json({ attemptId: rows[0].id, sourceId, simulatedCode: reply.body.simulatedCode });
  });

  router.post("/confirm", async (req, res) => {
    const personId = res.locals.userId as bigint;
    const { attemptId, code } = req.body ?? {};
    if (!isText(attemptId) || !isText(code, 12)) return void res.status(400).json({ error: "invalid_request" });
    const attempt = UUID.test(attemptId)
      ? (await pool.query("SELECT source_id, source_attempt_id FROM link_attempts WHERE id = $1 AND person_id = $2", [attemptId, personId])).rows[0]
      : undefined;
    if (!attempt) return void res.status(404).json({ error: "unknown_attempt" });

    const reply = await callSource(attempt.source_id, "/link/confirm", { linkAttemptId: attempt.source_attempt_id, code });
    if (reply.status !== 200) return void res.status(reply.status).json({ error: reply.body?.error ?? "source_error" });

    try {
      const linkId = await inTransaction(pool, async (client) => {
        const { rows } = await client.query(
          "INSERT INTO links (person_id, source_id, link_ref, hint) VALUES ($1, $2, $3, $4) RETURNING id",
          [personId, attempt.source_id, reply.body.linkRef, reply.body.hint],
        );
        await client.query("DELETE FROM link_attempts WHERE id = $1", [attemptId]);
        await writeAudit(client, { personId, actor: "person", action: "SOURCE_LINKED", detail: { sourceId: attempt.source_id } });
        return String(rows[0].id);
      });
      res.status(201).json({ id: linkId, sourceId: attempt.source_id, sourceName: sourceName(attempt.source_id), hint: reply.body.hint });
    } catch (err) {
      if ((err as { code?: string }).code !== "23505") throw err;
      // Two confirms raced for the same source: keep the first link and withdraw the new one at the source.
      await callSource(attempt.source_id, "/link/revoke", { linkRef: reply.body.linkRef });
      res.status(409).json({ error: "already_linked" });
    }
  });

  router.get("/", async (_req, res) => {
    const { rows } = await pool.query(
      "SELECT id, source_id, hint, created_at FROM links WHERE person_id = $1 AND unlinked_at IS NULL ORDER BY created_at",
      [res.locals.userId],
    );
    res.json({
      links: rows.map((r) => ({ id: String(r.id), sourceId: r.source_id, sourceName: sourceName(r.source_id), hint: r.hint, linkedAt: r.created_at })),
    });
  });

  router.delete("/:id", async (req, res) => {
    if (!/^\d{1,18}$/.test(req.params.id)) return void res.status(404).json({ error: "not_found" });
    const personId = res.locals.userId as bigint;
    const { rows } = await pool.query(
      "SELECT source_id, link_ref FROM links WHERE id = $1 AND person_id = $2 AND unlinked_at IS NULL",
      [req.params.id, personId],
    );
    const link = rows[0];
    if (!link) return void res.status(404).json({ error: "not_found" });
    // The source must stop honouring the reference before we call it unlinked.
    const reply = await callSource(link.source_id, "/link/revoke", { linkRef: link.link_ref });
    if (reply.status !== 204) return void res.status(502).json({ error: "source_unavailable" });
    await inTransaction(pool, async (client) => {
      // A double click gets here twice. Only the one that changes the row is logged.
      const changed = await client.query("UPDATE links SET unlinked_at = now() WHERE id = $1 AND unlinked_at IS NULL", [req.params.id]);
      if (changed.rowCount) await writeAudit(client, { personId, actor: "person", action: "SOURCE_UNLINKED", detail: { sourceId: link.source_id } });
    });
    res.status(204).end();
  });

  return router;
}
