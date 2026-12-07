import { createHash, randomBytes } from "node:crypto";
import type { RequestHandler } from "express";
import { CompactSign, compactVerify, createRemoteJWKSet, decodeJwt, type JWTVerifyGetKey } from "jose";
import type pg from "pg";
import type { Directory, Participant } from "./directory.ts";
import type { SigningKeys } from "./keys.ts";
import type { RoleId } from "./roles.ts";

/**
 * Every request between participants carries a compact JWS in this header. Its payload pins the
 * request down: who sent it (iss), who it is for (aud), the method and path, a hash of the exact body
 * bytes, when it was made, and a random nonce. A copy can't be sent to someone else, changed, or
 * replayed later.
 */
export const SIGNATURE_HEADER = "vo-signature";
export const MAX_SKEW_SECONDS = 300;
const NONCE_TTL_SECONDS = 2 * MAX_SKEW_SECONDS;

export type RequestClaims = { iss: string; aud: string; m: string; p: string; bh: string; ts: number; n: string };

export function bodyHash(raw: Uint8Array | undefined): string {
  return createHash("sha256").update(raw ?? new Uint8Array()).digest("base64url");
}

type Overrides = Partial<Pick<RequestClaims, "ts" | "n">> & { signWith?: RoleId };

/** The URL and fetch options for a signed request. Tests use the overrides to forge bad ones. */
export async function buildSignedRequest(
  directory: Directory,
  keys: SigningKeys,
  from: RoleId,
  toId: string,
  method: string,
  subpath: string,
  body?: unknown,
  overrides: Overrides = {},
): Promise<{ url: string; init: RequestInit }> {
  const url = directory.urlOf(toId, subpath);
  const raw = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const { pathname, search } = new URL(url);
  const claims: RequestClaims = {
    iss: directory.byRole(from).id,
    aud: toId,
    m: method.toUpperCase(),
    p: pathname + search,
    bh: bodyHash(raw),
    ts: overrides.ts ?? Math.floor(Date.now() / 1000),
    n: overrides.n ?? randomBytes(16).toString("base64url"),
  };
  const key = keys[overrides.signWith ?? from];
  const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify(claims)))
    .setProtectedHeader({ alg: "EdDSA", kid: key.kid, typ: "vo-request+jws" })
    .sign(key.privateKey);
  const headers: Record<string, string> = { [SIGNATURE_HEADER]: jws };
  if (raw) headers["content-type"] = "application/json";
  return { url, init: { method: claims.m, headers, body: raw } };
}

export type SignedResponse = { status: number; body: any };
export type Sender = (from: RoleId, toId: string, method: string, subpath: string, body?: unknown) => Promise<SignedResponse>;

export function createSender(directory: Directory, keys: SigningKeys, timeoutMs = 5000): Sender {
  return async (from, toId, method, subpath, body) => {
    const { url, init } = await buildSignedRequest(directory, keys, from, toId, method, subpath, body);
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { error: "invalid_response", text: text.slice(0, 200) };
      }
    }
    return { status: res.status, body: parsed };
  };
}

export type VerifierOptions = {
  directory: Directory;
  pools: Record<RoleId, pg.Pool>;
  now: () => number;
};

export type RequireSigned = (roleId: RoleId, opts?: { from?: Array<Participant["kind"]> }) => RequestHandler;

/**
 * Middleware factory: requireSigned("src_bank", { from: ["org"] }) lets through only requests signed by
 * an org, addressed to the bank, fresh and not seen before. Sets res.locals.caller to the sender.
 */
export function createVerifier({ directory, pools, now }: VerifierOptions): RequireSigned {
  const keySets = new Map<string, JWTVerifyGetKey>();
  const keySetFor = (id: string) => {
    let set = keySets.get(id);
    if (!set) {
      set = createRemoteJWKSet(new URL(directory.urlOf(id, "/.well-known/jwks.json")));
      keySets.set(id, set);
    }
    return set;
  };

  return (roleId, opts = {}) => {
    const self = directory.byRole(roleId);
    return async (req, res, next) => {
      const deny = (status: number, error: string) => void res.status(status).json({ error });
      const jws = req.get(SIGNATURE_HEADER);
      if (!jws) return deny(401, "bad_signature");

      // Read the claimed sender first, to know whose key to check against. Nothing is trusted until verified.
      let caller: Participant | undefined;
      try {
        caller = directory.byId(String(decodeJwt(jws).iss));
      } catch {
        return deny(401, "bad_signature");
      }
      if (!caller) return deny(401, "bad_signature");

      let claims: RequestClaims;
      try {
        const { payload } = await compactVerify(jws, keySetFor(caller.id), { algorithms: ["EdDSA"] });
        claims = JSON.parse(new TextDecoder().decode(payload)) as RequestClaims;
      } catch {
        return deny(401, "bad_signature");
      }
      if (claims.iss !== caller.id) return deny(401, "bad_signature");
      if (claims.aud !== self.id) return deny(401, "wrong_audience");
      const raw = (req as { rawBody?: Buffer }).rawBody;
      if (claims.m !== req.method || claims.p !== req.originalUrl || claims.bh !== bodyHash(raw)) {
        return deny(401, "bad_signature");
      }
      const nowSeconds = Math.floor(now() / 1000);
      if (typeof claims.ts !== "number" || Math.abs(nowSeconds - claims.ts) > MAX_SKEW_SECONDS) {
        return deny(401, "stale_request");
      }
      if (opts.from && !opts.from.includes(caller.kind)) return deny(403, "caller_not_allowed");

      const pool = pools[roleId];
      await pool.query("DELETE FROM seen_nonces WHERE seen_at < to_timestamp($1)", [nowSeconds - NONCE_TTL_SECONDS]);
      const inserted = await pool.query(
        "INSERT INTO seen_nonces (nonce, seen_at) VALUES ($1, to_timestamp($2)) ON CONFLICT DO NOTHING",
        [`${caller.id} ${claims.n}`, nowSeconds],
      );
      if (inserted.rowCount === 0) return deny(401, "replayed_request");

      res.locals.caller = caller;
      next();
    };
  };
}
