import express, { type ErrorRequestHandler, type RequestHandler, type Router } from "express";
import type pg from "pg";
import type { Directory } from "./platform/directory.ts";
import { jwks, type SigningKeys } from "./platform/keys.ts";
import type { RoleId } from "./platform/roles.ts";
import { createLinksRouter } from "./cm/links.ts";
import { createSourceRouter } from "./sources/routes.ts";
import { createSender, createVerifier, type RequireSigned, type Sender } from "./platform/signing.ts";

export type AppDeps = {
  pools: Record<RoleId, pg.Pool>;
  directory: Directory;
  keys: SigningKeys;
  now: () => number;
  requireSigned: RequireSigned;
  send: Sender;
};

export type AppOptions = {
  pools: Record<RoleId, pg.Pool>;
  directory: Directory;
  keys: SigningKeys;
  now?: () => number;
  /**
   * Tests only, until person sign-in lands: take the person's id from an `x-test-person` header.
   * Off by default, so it can't be switched on by an environment variable in production.
   */
  testPersonHeader?: boolean;
  /** Tests add routes here; they're mounted before the 404 handler. */
  extend?: (router: Router, deps: AppDeps) => void;
};

export function createApp({ pools, directory, keys, now = Date.now, extend, testPersonHeader = false }: AppOptions) {
  const deps: AppDeps = {
    pools,
    directory,
    keys,
    now,
    requireSigned: createVerifier({ directory, pools, now }),
    send: createSender(directory, keys),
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

  const identifyPerson: RequestHandler = (req, res, next) => {
    const id = testPersonHeader ? req.get("x-test-person") : undefined;
    if (!id || !/^\d{1,18}$/.test(id)) return void res.status(401).json({ error: "unauthenticated" });
    res.locals.personId = id;
    next();
  };
  app.use("/cm/api/links", createLinksRouter(deps, identifyPerson));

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
