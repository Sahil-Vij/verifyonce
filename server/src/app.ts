import express, { type ErrorRequestHandler, type Router } from "express";
import type pg from "pg";
import type { Directory } from "./platform/directory.ts";
import { jwks, type SigningKeys } from "./platform/keys.ts";
import type { RoleId } from "./platform/roles.ts";
import { createAuditRouter } from "./cm/audit.ts";
import { createApprovalRouter, createConsentRouter } from "./cm/consents.ts";
import { createEventsFeedRouter } from "./cm/events-feed.ts";
import { sweepOnRequest } from "./cm/expiry.ts";
import { createLinksRouter } from "./cm/links.ts";
import { createMyConsentsRouter } from "./cm/my-consents.ts";
import { deliverAfterResponse } from "./cm/outbox.ts";
import { createSessionRouter } from "./cm/sessions.ts";
import { createConsentRequestRouter, createPersonRequestsRouter } from "./cm/requests.ts";
import { createOrgRouter } from "./orgs/routes.ts";
import { createAuth } from "./platform/auth/routes.ts";
import { createSourceRouter } from "./sources/routes.ts";
import { createSender, createVerifier, type RequireSigned, type Sender } from "./platform/signing.ts";

export type AppDeps = {
  pools: Record<RoleId, pg.Pool>;
  directory: Directory;
  keys: SigningKeys;
  now: () => number;
  requireSigned: RequireSigned;
  send: Sender;
  auth: AuthConfig;
};

export type AuthConfig = { jwtSecret: string; secureCookies: boolean };

export type AppOptions = {
  pools: Record<RoleId, pg.Pool>;
  directory: Directory;
  keys: SigningKeys;
  now?: () => number;
  auth: AuthConfig;
  /** Tests add routes here; they're mounted before the 404 handler. */
  extend?: (router: Router, deps: AppDeps) => void;
};

export function createApp({ pools, directory, keys, auth, now = Date.now, extend }: AppOptions) {
  const deps: AppDeps = {
    pools,
    directory,
    keys,
    now,
    requireSigned: createVerifier({ directory, pools, now }),
    send: createSender(directory, keys),
    auth,
  };

  const app = express();
  app.disable("x-powered-by");
  // Keep the exact bytes: signatures cover a hash of the body as sent, not as re-serialised.
  app.use(
    express.json({
      limit: "100kb",
      verify: (req, _res, buf) => {
        (req as { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Each participant publishes its public key where the others can fetch it.
  for (const participant of directory.participants) {
    app.get(`${participant.path}/.well-known/jwks.json`, (_req, res) => {
      res.set("cache-control", "public, max-age=300").json(jwks(keys[participant.roleId]));
    });
  }

  for (const participant of directory.participants) {
    if (participant.kind === "source") app.use(participant.path, createSourceRouter(deps, participant));
  }

  // People sign in at the consent manager; each org has its own staff sign-in.
  const personAuth = createAuth({
    pool: pools.cm,
    ...auth,
    table: "people",
    cookieName: "vo_cm_refresh",
    cookiePath: "/cm/api/auth",
    audience: "cm",
  });
  app.use("/cm", sweepOnRequest(pools.cm, now));
  app.use("/cm", deliverAfterResponse({ pool: pools.cm, directory, send: createSender(directory, keys, 2000) }, now));
  app.use("/cm/api/auth", personAuth.router);
  app.get("/cm/api/me", personAuth.requireAuth, personAuth.me);
  app.use("/cm/api/links", createLinksRouter(deps, personAuth.requireAuth));
  app.use("/cm/api/requests", createPersonRequestsRouter(deps, personAuth.requireAuth));
  app.use("/cm/api/requests", createApprovalRouter(deps, personAuth.requireAuth));
  app.use("/cm/api/consents", createMyConsentsRouter(deps, personAuth.requireAuth));
  app.use("/cm", createConsentRequestRouter(deps));
  app.use("/cm", createConsentRouter(deps));
  app.use("/cm", createSessionRouter(deps));
  app.use("/cm", createEventsFeedRouter(deps));
  app.use("/cm", createAuditRouter(pools.cm, now));
  for (const participant of directory.participants) {
    if (participant.kind === "org") app.use(participant.path, createOrgRouter(deps, participant));
  }

  if (extend) {
    const router = express.Router();
    extend(router, deps);
    app.use(router);
  }

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if ((err as { type?: string }).type === "entity.parse.failed") {
      res.status(400).json({ error: "invalid_json" });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "internal_error" });
  };
  app.use(onError);

  return app;
}
