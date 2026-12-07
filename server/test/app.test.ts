import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../src/app.ts";
import { createTestEnv, skipWithoutDb, type TestEnv } from "./db.ts";

describe("app", { skip: skipWithoutDb }, () => {
  let env: TestEnv;
  let server: Server;
  let url: string;
  before(async () => {
    env = await createTestEnv();
    server = createApp({ pools: env.pools }).listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server?.close();
    await env?.drop();
  });

  test("health check answers", async () => {
    const res = await fetch(`${url}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok" });
  });

  test("unknown routes are a JSON 404", async () => {
    const res = await fetch(`${url}/nope`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: "not_found" });
  });
});
