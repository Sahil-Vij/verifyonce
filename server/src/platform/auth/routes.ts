import { Router, type CookieOptions, type RequestHandler, type Response } from "express";
import type pg from "pg";
import { hashPassword, verifyPassword } from "./password.ts";
import { endSession, rotateSession, startSession } from "./sessions.ts";
import { REFRESH_TOKEN_DAYS, signAccessToken, verifyAccessToken } from "./tokens.ts";

export type AuthOptions = {
  /** The signing-in party's own pool. Its schema holds the user table and `refresh_tokens`. */
  pool: pg.Pool;
  jwtSecret: string;
  /** Send the refresh cookie over HTTPS only. On everywhere except local development. */
  secureCookies: boolean;
  /** People sign up at the consent manager; org staff accounts are seeded. */
  table: "people" | "staff";
  cookieName: string;
  /** Where the auth router is mounted, e.g. "/cm/api/auth". The cookie is only sent there. */
  cookiePath: string;
  /** "cm" or the org id. Tokens carry it and are refused by every other party. */
  audience: string;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HANDLE = /^[a-z0-9.]{3,30}$/;
const PASSWORD_MIN = 8;
// scrypt is slow by design; a cap stops someone posting a megabyte password to burn CPU.
const PASSWORD_MAX = 128;

type User = { id: bigint; email: string; handle?: string; name?: string };

function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of header?.split(";") ?? []) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

type Credentials = { email: string; password: string } | { error: string };

function parseCredentials(body: unknown): Credentials {
  const { email, password } = (body ?? {}) as Record<string, unknown>;
  if (typeof email !== "string" || email.length > 254 || !EMAIL.test(email.trim())) return { error: "invalid_email" };
  if (typeof password !== "string" || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    return { error: "invalid_password" };
  }
  return { email: email.trim().toLowerCase(), password };
}

export function createAuth({ pool, jwtSecret, secureCookies, table, cookieName, cookiePath, audience }: AuthOptions) {
  const cookie: CookieOptions = { httpOnly: true, secure: secureCookies, sameSite: "strict", path: cookiePath };
  const profile = table === "people" ? "id, email, handle" : "id, email, name";
  const publicUser = (u: User) =>
    table === "people" ? { id: String(u.id), email: u.email, handle: u.handle } : { id: String(u.id), email: u.email, name: u.name };

  // Hashed once, so a login for an unknown email costs the same as one with a wrong password
  // and response times don't reveal which emails have accounts.
  const dummyHash = hashPassword("not-a-real-password");

  async function signIn(res: Response, status: number, user: User) {
    const refresh = await startSession(pool, user.id);
    res.cookie(cookieName, refresh, { ...cookie, maxAge: REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000 });
    res.status(status).json({ accessToken: await signAccessToken(user.id, jwtSecret, audience), user: publicUser(user) });
  }

  const router = Router();

  if (table === "people") {
    router.post("/signup", async (req, res) => {
      const input = parseCredentials(req.body);
      if ("error" in input) return void res.status(400).json({ error: input.error });
      const rawHandle = (req.body as { handle?: unknown }).handle;
      const handle = typeof rawHandle === "string" ? rawHandle.trim().toLowerCase() : "";
      if (!HANDLE.test(handle)) return void res.status(400).json({ error: "invalid_handle" });
      const passwordHash = await hashPassword(input.password);
      try {
        const { rows } = await pool.query<User>(
          `INSERT INTO people (email, handle, password_hash) VALUES ($1, $2, $3) RETURNING ${profile}`,
          [input.email, handle, passwordHash],
        );
        await signIn(res, 201, rows[0]!);
      } catch (err) {
        const { code, constraint } = err as { code?: string; constraint?: string };
        if (code !== "23505") throw err;
        res.status(409).json({ error: constraint === "people_handle_lower" ? "handle_taken" : "email_taken" });
      }
    });
  }

  router.post("/login", async (req, res) => {
    const input = parseCredentials(req.body);
    // Same answer for a malformed and a wrong password, so the rules aren't a hint about the account.
    if ("error" in input) return void res.status(401).json({ error: "invalid_credentials" });
    const { rows } = await pool.query<User & { password_hash: string }>(
      `SELECT ${profile}, password_hash FROM ${table} WHERE email = $1`,
      [input.email],
    );
    const user = rows[0];
    const ok = await verifyPassword(input.password, user?.password_hash ?? (await dummyHash));
    if (!user || !ok) return void res.status(401).json({ error: "invalid_credentials" });
    await signIn(res, 200, user);
  });

  router.post("/refresh", async (req, res) => {
    const token = readCookie(req.get("cookie"), cookieName);
    const rotation = token ? await rotateSession(pool, token) : ({ error: "invalid" } as const);
    if ("error" in rotation) {
      res.clearCookie(cookieName, cookie);
      return void res.status(401).json({ error: "invalid_refresh_token" });
    }
    res.cookie(cookieName, rotation.token, { ...cookie, maxAge: REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000 });
    res.json({ accessToken: await signAccessToken(rotation.userId, jwtSecret, audience) });
  });

  router.post("/logout", async (req, res) => {
    const token = readCookie(req.get("cookie"), cookieName);
    if (token) await endSession(pool, token);
    res.clearCookie(cookieName, cookie);
    res.status(204).end();
  });

  /** Lets a request through only with a valid access token for this party, and puts the user id in `res.locals.userId`. */
  const requireAuth: RequestHandler = async (req, res, next) => {
    const match = /^Bearer (\S+)$/.exec(req.get("authorization") ?? "");
    const userId = match ? await verifyAccessToken(match[1]!, jwtSecret, audience) : null;
    if (userId === null) return void res.status(401).json({ error: "unauthorized" });
    res.locals.userId = userId;
    next();
  };

  /** `GET /me`: who the token belongs to. */
  const me: RequestHandler = async (_req, res) => {
    const { rows } = await pool.query<User>(`SELECT ${profile} FROM ${table} WHERE id = $1`, [res.locals.userId]);
    if (!rows[0]) return void res.status(401).json({ error: "unauthorized" });
    res.json(publicUser(rows[0]));
  };

  return { router, requireAuth, me };
}
