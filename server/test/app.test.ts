import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { skipWithoutDb } from "./db.ts";
import { startTestApp, type TestApp } from "./harness.ts";

describe("app", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  before(async () => {
    app = await startTestApp();
  });
  after(async () => {
    await app?.close();
  });

  test("health check answers", async () => {
    const res = await fetch(`${app.url}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok" });
  });

  test("unknown routes are a JSON 404", async () => {
    const res = await fetch(`${app.url}/nope`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: "not_found" });
  });

  test("malformed JSON is a 400", async () => {
    const res = await fetch(`${app.url}/api/health`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "invalid_json" });
  });
});
