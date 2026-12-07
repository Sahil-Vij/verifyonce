import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { canonicalJson } from "../src/platform/canonical.ts";
import { buildSignedRequest } from "../src/platform/signing.ts";
import { skipWithoutDb } from "./db.ts";
import { startTestApp, type TestApp } from "./harness.ts";

describe("signed requests between participants", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  before(async () => {
    app = await startTestApp((router, { requireSigned }) => {
      router.post("/sources/bank/test-echo", requireSigned("src_bank", { from: ["org"] }), (req, res) => {
        res.json({ caller: res.locals.caller.id, body: req.body });
      });
      router.get("/orgs/quicklend/test-cm-only", requireSigned("org_quicklend", { from: ["cm"] }), (_req, res) => {
        res.json({ ok: true });
      });
    });
  });
  after(async () => {
    await app?.close();
  });

  test("a signed request from an org reaches a source", async () => {
    const res = await app.send("org_quicklend", "src:bank", "POST", "/test-echo", { hello: "world" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { caller: "org:quicklend", body: { hello: "world" } });
  });

  test("an unsigned request is rejected", async () => {
    const res = await fetch(`${app.url}/sources/bank/test-echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "bad_signature" });
  });

  test("a tampered body is rejected", async () => {
    const { url, init } = await buildSignedRequest(app.directory, app.keys, "org_quicklend", "src:bank", "POST", "/test-echo", { amount: "100" });
    const res = await fetch(url, { ...init, body: JSON.stringify({ amount: "999" }) });
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "bad_signature" });
  });

  test("a request signed for another path is rejected", async () => {
    const { init } = await buildSignedRequest(app.directory, app.keys, "org_quicklend", "src:bank", "POST", "/other", {});
    const res = await fetch(`${app.url}/sources/bank/test-echo`, init);
    assert.equal(res.status, 401);
  });

  test("a request older than 5 minutes is rejected", async () => {
    const { url, init } = await buildSignedRequest(app.directory, app.keys, "org_quicklend", "src:bank", "POST", "/test-echo", {}, {
      ts: Math.floor(Date.now() / 1000) - 301,
    });
    const res = await fetch(url, init);
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "stale_request" });
  });

  test("the same request twice is rejected the second time", async () => {
    const { url, init } = await buildSignedRequest(app.directory, app.keys, "org_quicklend", "src:bank", "POST", "/test-echo", { once: true });
    assert.equal((await fetch(url, init)).status, 200);
    const again = await fetch(url, init);
    assert.equal(again.status, 401);
    assert.deepEqual(await again.json(), { error: "replayed_request" });
  });

  test("a request signed for another participant is rejected", async () => {
    // Signed for the housing scheme, then sent to the bank.
    const { init } = await buildSignedRequest(app.directory, app.keys, "org_quicklend", "org:housing-scheme", "POST", "/test-echo", {});
    const res = await fetch(`${app.url}/sources/bank/test-echo`, init);
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "wrong_audience" });
  });

  test("a request signed with someone else's key is rejected", async () => {
    // Claims to be QuickLend but is signed with the housing scheme's key.
    const { url, init } = await buildSignedRequest(app.directory, app.keys, "org_quicklend", "src:bank", "POST", "/test-echo", {}, {
      signWith: "org_housing",
    });
    const res = await fetch(url, init);
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "bad_signature" });
  });

  test("a caller of the wrong kind is refused", async () => {
    const res = await app.send("src_bank", "org:quicklend", "GET", "/test-cm-only");
    assert.equal(res.status, 403);
    assert.deepEqual(res.body, { error: "caller_not_allowed" });
    const ok = await app.send("cm", "org:quicklend", "GET", "/test-cm-only");
    assert.equal(ok.status, 200);
  });

  test("old nonces are cleared", async () => {
    await app.send("org_quicklend", "src:bank", "POST", "/test-echo", {});
    await app.env.pools.src_bank.query("UPDATE seen_nonces SET seen_at = now() - interval '11 minutes'");
    await app.send("org_quicklend", "src:bank", "POST", "/test-echo", {});
    const { rows } = await app.env.pools.src_bank.query("SELECT count(*)::int AS n FROM seen_nonces");
    assert.equal(rows[0].n, 1);
  });

  test("jwks.json serves the public key only", async () => {
    for (const p of app.directory.participants) {
      const res = await fetch(`${app.url}${p.path}/.well-known/jwks.json`);
      assert.equal(res.status, 200);
      const { keys } = (await res.json()) as { keys: Array<Record<string, unknown>> };
      assert.equal(keys.length, 1);
      assert.equal(keys[0]!.kty, "OKP");
      assert.equal(keys[0]!.crv, "Ed25519");
      assert.equal(keys[0]!.kid, app.keys[p.roleId].kid);
      assert.equal("d" in keys[0]!, false);
    }
  });
});

describe("canonicalJson", () => {
  test("sorts keys, drops undefined and writes BigInt as a string", () => {
    assert.equal(canonicalJson({ b: 1n, a: "é", c: undefined, d: [2, { z: 1, y: null }] }), '{"a":"é","b":"1","d":[2,{"y":null,"z":1}]}');
  });

  test("refuses numbers JSON can't round-trip", () => {
    assert.throws(() => canonicalJson({ x: Number.NaN }));
    assert.throws(() => canonicalJson({ x: Infinity }));
  });
});
