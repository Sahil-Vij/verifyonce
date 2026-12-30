import express, { type Router } from "express";
import type { AppDeps } from "../app.ts";
import type { Participant } from "../platform/directory.ts";
import { toEvent } from "./outbox.ts";

const MAX_LIMIT = 100;

/** A query value as a whole number, the fallback when it's left out, or null when it isn't one. */
function wholeNumber(value: unknown, fallback: string): string | null {
  if (value === undefined) return fallback;
  return typeof value === "string" && /^\d{1,18}$/.test(value) ? value : null;
}

/**
 * GET /cm/events?after=<id>&limit=<n>: everything that has happened to this org's requests, oldest first,
 * whether or not the notification arrived. An org that was down asks again with `next` until it gets no events.
 */
export function createEventsFeedRouter(deps: AppDeps): Router {
  const router = express.Router();
  router.get("/events", deps.requireSigned("cm", { from: ["org"] }), async (req, res) => {
    const org = res.locals.caller as Participant;
    const after = wholeNumber(req.query.after, "0");
    const limit = Number(wholeNumber(req.query.limit, String(MAX_LIMIT)));
    if (after === null || limit < 1 || limit > MAX_LIMIT) return void res.status(400).json({ error: "invalid_request" });
    const { rows } = await deps.pools.cm.query(
      "SELECT id, org_id, type, request_id, consent_id, created_at FROM outbox WHERE org_id = $1 AND id > $2 ORDER BY id LIMIT $3",
      [org.id, after, limit],
    );
    const events = rows.map(toEvent);
    res.json({ events, next: events.at(-1)?.id ?? after });
  });
  return router;
}
