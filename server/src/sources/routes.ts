import express, { type RequestHandler, type Router } from "express";
import type { AppDeps } from "../app.ts";
import type { Participant } from "../platform/directory.ts";
import { CATALOGUE } from "../platform/catalogue.ts";
import { confirmLink, revokeLink, SourceError, startLink } from "./engine.ts";
import { parseFetchBody, releaseItem } from "./release.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isText = (v: unknown, max = 64): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

function handle(fn: RequestHandler): RequestHandler {
  return async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (err) {
      if (err instanceof SourceError) res.status(err.status).json({ error: err.code });
      else next(err);
    }
  };
}

/** One simulated source. The same engine is mounted once per source in the directory. */
export function createSourceRouter(deps: AppDeps, source: Participant): Router {
  const pool = deps.pools[source.roleId];
  const fromCm = deps.requireSigned(source.roleId, { from: ["cm"] });
  const router = express.Router();

  router.get("/about", async (_req, res) => {
    const { rows } = await pool.query("SELECT external_id, name FROM subjects ORDER BY id");
    res.json({
      id: source.id,
      name: source.name,
      simulated: true,
      notice: "Simulated source. Every person and record here is made up for the demo.",
      factTypes: Object.keys(CATALOGUE[source.id] ?? {}),
      demoIdentifiers: rows.map((r) => ({ externalId: r.external_id, name: r.name })),
    });
  });

  router.post("/link/start", fromCm, handle(async (req, res) => {
    const { externalId } = req.body ?? {};
    if (!isText(externalId)) return void res.status(400).json({ error: "invalid_request" });
    res.json(await startLink(pool, externalId.trim().toUpperCase(), deps.now()));
  }));

  router.post("/link/confirm", fromCm, handle(async (req, res) => {
    const { linkAttemptId, code } = req.body ?? {};
    if (!isText(linkAttemptId) || !isText(code, 12)) return void res.status(400).json({ error: "invalid_request" });
    if (!UUID.test(linkAttemptId)) return void res.status(404).json({ error: "unknown_attempt" });
    res.json(await confirmLink(pool, linkAttemptId, code.trim(), deps.now()));
  }));

  router.post("/link/revoke", fromCm, handle(async (req, res) => {
    const { linkRef } = req.body ?? {};
    if (!isText(linkRef)) return void res.status(400).json({ error: "invalid_request" });
    await revokeLink(pool, linkRef);
    res.status(204).end();
  }));

  router.post("/fetch", deps.requireSigned(source.roleId, { from: ["org"] }), handle(async (req, res) => {
    const body = parseFetchBody(req.body);
    if (!body) return void res.status(400).json({ error: "invalid_request" });
    res.json({ release: await releaseItem(deps, source, res.locals.caller as Participant, body) });
  }));

  return router;
}
