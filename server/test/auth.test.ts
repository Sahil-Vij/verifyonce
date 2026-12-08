import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { skipWithoutDb } from "./db.ts";
import { startTestApp, type TestApp } from "./harness.ts";

const CM_COOKIE = "vo_cm_refresh";

describe("sign-in for people and org staff", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  before(async () => {
    app = await startTestApp();
  });
  after(async () => {
    await app?.close();
  });

  const post = (path: string, body?: unknown, cookie?: string) =>
    fetch(`${app.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const signup = (email: string, handle: string, password = "password-123") =>
    post("/cm/api/auth/signup", { email, password, handle });
  const cookieFrom = (res: Response, name = CM_COOKIE) =>
    res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(";")[0];
  const get = (path: string, token: string) => fetch(`${app.url}${path}`, { headers: { authorization: `Bearer ${token}` } });

  test("signing up returns a token, the person, and a refresh cookie scoped to the auth routes", async () => {
    const res = await signup("  Asha@Example.com ", "Asha.K");
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.deepEqual({ ...body.user, id: undefined }, { id: undefined, email: "asha@example.com", handle: "asha.k" });
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith(`${CM_COOKIE}=`))!;
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\/cm\/api\/auth/);
    assert.deepEqual(await (await get("/cm/api/me", body.accessToken)).json(), body.user);
  });

  test("the password is stored as a scrypt hash", async () => {
    await signup("hash@example.com", "hashy", "plain text pw");
    const { rows } = await app.env.pools.cm.query("SELECT password_hash FROM people WHERE email = 'hash@example.com'");
    assert.match(rows[0].password_hash, /^scrypt\$/);
    assert.doesNotMatch(rows[0].password_hash, /plain text pw/);
  });

  test("an email can only sign up once, whatever its case", async () => {
    assert.equal((await signup("dup@example.com", "dup.one")).status, 201);
    const res = await signup("DUP@example.com", "dup.two");
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: "email_taken" });
  });

  test("handle is unique ignoring case", async () => {
    assert.equal((await signup("h1@example.com", "meera")).status, 201);
    const res = await signup("h2@example.com", "MEERA");
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: "handle_taken" });
  });

  test("sign-up checks the email, password and handle", async () => {
    const cases: Array<[unknown, string]> = [
      [{ email: "no-at-sign", password: "password1", handle: "okay" }, "invalid_email"],
      [{ email: "a@example.com", password: "short", handle: "okay" }, "invalid_password"],
      [{ email: "a@example.com", password: "x".repeat(129), handle: "okay" }, "invalid_password"],
      [{ email: "a@example.com", password: "password1" }, "invalid_handle"],
      [{ email: "a@example.com", password: "password1", handle: "ab" }, "invalid_handle"],
      [{ email: "a@example.com", password: "password1", handle: "has space" }, "invalid_handle"],
      [{ email: "a@example.com", password: "password1", handle: "x".repeat(31) }, "invalid_handle"],
    ];
    for (const [body, error] of cases) {
      const res = await post("/cm/api/auth/signup", body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.deepEqual(await res.json(), { error });
    }
  });

  test("login works with the right password and gives one answer for everything else", async () => {
    await signup("login@example.com", "logan");
    const ok = await post("/cm/api/auth/login", { email: "LOGIN@example.com", password: "password-123" });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).user.handle, "logan");
    for (const body of [
      { email: "login@example.com", password: "wrong password" },
      { email: "nobody@example.com", password: "password-123" },
      { email: "login@example.com", password: "short" },
    ]) {
      const res = await post("/cm/api/auth/login", body);
      assert.equal(res.status, 401);
      assert.deepEqual(await res.json(), { error: "invalid_credentials" });
    }
  });

  test("an unknown email takes about as long as a wrong password", async () => {
    await signup("timing@example.com", "timing");
    const time = async (email: string) => {
      const start = performance.now();
      await post("/cm/api/auth/login", { email, password: "wrong password" });
      return performance.now() - start;
    };
    await time("timing@example.com");
    const known = await time("timing@example.com");
    const unknown = await time("nobody-here@example.com");
    assert.ok(unknown > known / 3, `unknown ${unknown.toFixed(1)} ms vs known ${known.toFixed(1)} ms`);
  });

  test("refresh swaps the cookie and issues a working token", async () => {
    const cookie = cookieFrom(await signup("refresh@example.com", "refresher"))!;
    const res = await post("/cm/api/auth/refresh", undefined, cookie);
    assert.equal(res.status, 200);
    assert.notEqual(cookieFrom(res), cookie);
    assert.equal((await get("/cm/api/me", (await res.json()).accessToken)).status, 200);
  });

  test("reusing a swapped refresh token ends the whole session", async () => {
    const first = cookieFrom(await signup("stolen@example.com", "stolen"))!;
    const second = cookieFrom(await post("/cm/api/auth/refresh", undefined, first))!;
    assert.equal((await post("/cm/api/auth/refresh", undefined, first)).status, 401);
    assert.equal((await post("/cm/api/auth/refresh", undefined, second)).status, 401);
  });

  test("logout ends the session", async () => {
    const cookie = cookieFrom(await signup("bye@example.com", "byebye"))!;
    assert.equal((await post("/cm/api/auth/logout", undefined, cookie)).status, 204);
    assert.equal((await post("/cm/api/auth/refresh", undefined, cookie)).status, 401);
  });

  test("seeded staff can sign in to their org portal", async () => {
    const res = await post("/orgs/housing-scheme/api/auth/login", { email: "staff@housing.example", password: "demo-password-1" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.user.email, "staff@housing.example");
    assert.match(cookieFrom(res, "vo_org_housing_refresh")!, /^vo_org_housing_refresh=/);
    assert.equal((await get("/orgs/housing-scheme/api/me", body.accessToken)).status, 200);
  });

  test("there is no sign-up for org staff", async () => {
    const res = await post("/orgs/quicklend/api/auth/signup", { email: "x@example.com", password: "password-123", handle: "xyz" });
    assert.equal(res.status, 404);
  });

  test("org token is refused by cm, and by the other org", async () => {
    const res = await post("/orgs/quicklend/api/auth/login", { email: "staff@quicklend.example", password: "demo-password-1" });
    const { accessToken } = await res.json();
    assert.equal((await get("/cm/api/me", accessToken)).status, 401);
    assert.equal((await get("/cm/api/links", accessToken)).status, 401);
    assert.equal((await get("/orgs/housing-scheme/api/me", accessToken)).status, 401);
  });

  test("a person's token is refused by an org portal", async () => {
    const { accessToken } = await (await signup("cross@example.com", "crossing")).json();
    assert.equal((await get("/orgs/housing-scheme/api/me", accessToken)).status, 401);
  });

  test("the test-only person header no longer works", async () => {
    const res = await fetch(`${app.url}/cm/api/links`, { headers: { "x-test-person": "1" } });
    assert.equal(res.status, 401);
  });

  test("the org about route shows the demo login", async () => {
    const body = await (await fetch(`${app.url}/orgs/quicklend/api/about`)).json();
    assert.deepEqual(body.demoLogin, { email: "staff@quicklend.example", name: "QuickLend underwriter", password: "demo-password-1" });
  });
});
