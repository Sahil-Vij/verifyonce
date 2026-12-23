import express, { type Router } from "express";
import type { AppDeps } from "../app.ts";
import { createAuth } from "../platform/auth/routes.ts";
import type { Participant } from "../platform/directory.ts";
import { createOrgFetchRouter } from "./fetch.ts";
import { createHousingRouter } from "./housing.ts";
import { createOrgRequestsRouter } from "./requests.ts";
import { DEMO_STAFF, DEMO_STAFF_PASSWORD } from "./staff.ts";

/** One organisation's portal API. The same engine serves every org in the directory. */
export function createOrgRouter(deps: AppDeps, org: Participant): Router {
  const auth = createAuth({
    pool: deps.pools[org.roleId],
    jwtSecret: deps.auth.jwtSecret,
    secureCookies: deps.auth.secureCookies,
    table: "staff",
    cookieName: `vo_${org.roleId}_refresh`,
    cookiePath: `${org.path}/api/auth`,
    audience: org.id,
  });
  const router = express.Router();
  // Public, for the sign-in page: who this org is and the demo account to try it with.
  router.get("/api/about", (_req, res) => {
    res.json({ id: org.id, name: org.name, purposes: org.purposes ?? [], demoLogin: { ...DEMO_STAFF[org.id], password: DEMO_STAFF_PASSWORD } });
  });
  router.use("/api/auth", auth.router);
  router.get("/api/me", auth.requireAuth, auth.me);
  router.use("/api/requests", createOrgRequestsRouter(deps, org, auth.requireAuth));
  router.use("/api/consents", createOrgFetchRouter(deps, org, auth.requireAuth));
  // Each org decides with its own rules. Only the housing scheme has them so far; the lender's come with #12.
  if (org.id === "org:housing-scheme") router.use("/api/consents", createHousingRouter(deps, org, auth.requireAuth));
  return router;
}
