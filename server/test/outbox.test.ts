import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { sweepExpired } from "../src/cm/expiry.ts";
import { deliverDue, writeOutbox } from "../src/cm/outbox.ts";
import type { Sender } from "../src/platform/signing.ts";
import { skipWithoutDb } from "./db.ts";
import { flows } from "./flows.ts";
import { startTestApp, type TestApp } from "./harness.ts";

const HOUR = 3_600_000;

describe("telling orgs about their consents", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let f: ReturnType<typeof flows>;

  before(async () => {
    app = await startTestApp();
    f = flows(app);
  });
  after(async () => {
    await app?.close();
  });

  const cm = () => app.env.pools.cm;
  const events = async (requestId: string) =>
    (await cm().query("SELECT * FROM outbox WHERE request_id = $1 ORDER BY id", [requestId])).rows;
  const orgRow = async (requestId: string) =>
    (await app.env.pools.org_housing.query("SELECT status, consent_id FROM requests WHERE request_id = $1", [requestId])).rows[0];
  const notify = (body: unknown, from: "cm" | "org_quicklend" = "cm") => app.send(from, "org:housing-scheme", "POST", "/events", body);
  const revoke = (c: { consentId: string; token: string }) => f.call("POST", `/cm/api/consents/${c.consentId}/revoke`, undefined, c.token);

  async function until(check: () => Promise<boolean>) {
    for (const end = Date.now() + 4000; Date.now() < end; ) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail("timed out waiting");
  }

  test("the org hears about an approval and then a revoke without asking", async () => {
    const c = await f.approvedConsent({ maxFetches: 3 });
    await until(async () => (await orgRow(c.requestId)).status === "APPROVED");
    assert.equal((await orgRow(c.requestId)).consent_id, c.consentId);
    await revoke(c);
    await until(async () => (await orgRow(c.requestId)).status === "REVOKED");
    await until(async () => (await events(c.requestId)).every((e) => e.delivered_at));
    assert.deepEqual((await events(c.requestId)).map((e) => e.type), ["consent.approved", "consent.revoked"]);
  });

  test("revoking twice tells the org once", async () => {
    const c = await f.approvedConsent({ maxFetches: 3 });
    await Promise.all([revoke(c), revoke(c)]);
    assert.equal((await events(c.requestId)).filter((e) => e.type === "consent.revoked").length, 1);
  });

  test("expiry tells the org too", async () => {
    const c = await f.approvedConsent({ maxFetches: 3 });
    await cm().query("UPDATE consents SET consent_expiry = now() - interval '1 day' WHERE id = $1", [c.consentId]);
    await sweepExpired(cm(), new Date());
    assert.equal((await events(c.requestId)).at(-1).type, "consent.expired");
  });

  test("answering is not slowed down by an org that hangs", async () => {
    const c = await f.approvedConsent({ maxFetches: 3 });
    await until(async () => (await orgRow(c.requestId)).status === "APPROVED");
    // Holding the org's row makes its webhook wait.
    const org = await app.env.pools.org_housing.connect();
    try {
      await org.query("BEGIN");
      await org.query("SELECT 1 FROM requests WHERE request_id = $1 FOR UPDATE", [c.requestId]);
      const started = Date.now();
      assert.equal((await revoke(c)).status, 200);
      assert.ok(Date.now() - started < 1000);
      assert.equal((await orgRow(c.requestId)).status, "APPROVED");
      await org.query("COMMIT");
    } finally {
      org.release();
    }
    await until(async () => (await orgRow(c.requestId)).status === "REVOKED");
  });

  describe("retries", () => {
    let now: number;
    let id: string;
    const deliver = (send: Sender) => deliverDue({ pool: cm(), directory: app.directory, send }, new Date(now));
    const refuse: Sender = async () => ({ status: 500, body: null });
    const accept: Sender = async () => ({ status: 204, body: null });
    const row = async () => (await cm().query("SELECT * FROM outbox WHERE id = $1", [id])).rows[0];

    beforeEach(async () => {
      const c = await f.approvedConsent({ maxFetches: 3 });
      await until(async () => (await events(c.requestId)).every((e) => e.delivered_at));
      // A day ahead of the app's own clock, so only these tests ever see the row as due.
      now = Date.now() + 24 * HOUR;
      await cm().query("UPDATE outbox SET delivered_at = now()");
      const { rows } = await cm().query(
        `INSERT INTO outbox (org_id, type, request_id, consent_id, created_at, next_attempt_at)
         VALUES ('org:housing-scheme', 'consent.revoked', $1, $2, $3, $3) RETURNING id`,
        [c.requestId, c.consentId, new Date(now)],
      );
      id = String(rows[0].id);
    });

    test("wait twice as long each time, up to an hour", async () => {
      const waits: number[] = [];
      for (let i = 0; i < 11; i++) {
        assert.equal(await deliver(refuse), 0);
        const next = (await row()).next_attempt_at.getTime();
        waits.push((next - now) / 1000);
        now = next;
      }
      assert.deepEqual(waits, [10, 20, 40, 80, 160, 320, 640, 1280, 2560, 3600, 3600]);
      assert.equal(await deliver(accept), 1);
      assert.ok((await row()).delivered_at);
    });

    test("an org that can't be reached is tried again later", async () => {
      assert.equal(await deliver(() => Promise.reject(new Error("connection refused"))), 0);
      assert.equal(await deliver(accept), 0, "not due yet");
      now += 10_000;
      assert.equal(await deliver(accept), 1);
    });

    test("two deliveries at once send it once", async () => {
      let sent = 0;
      const count: Sender = async () => (sent++, { status: 204, body: null });
      const delivered = await Promise.all([deliver(count), deliver(count)]);
      assert.equal(sent, 1);
      assert.deepEqual(delivered.sort(), [0, 1]);
    });
  });

  test("events are saved in id order, so a reader can't step over one", async () => {
    const { requestId, consentId } = await f.approvedConsent({ maxFetches: 3 });
    const event = { orgId: "org:housing-scheme", type: "consent.revoked", requestId, consentId } as const;
    const [first, second] = await Promise.all([cm().connect(), cm().connect()]);
    try {
      await first.query("BEGIN");
      await second.query("BEGIN");
      await writeOutbox(first, event, new Date());
      let written = false;
      const waiting = writeOutbox(second, event, new Date()).then(() => (written = true));
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(written, false, "the second waits for the first to commit");
      await first.query("COMMIT");
      await waiting;
      await second.query("COMMIT");
    } finally {
      // Closed rather than reused, so a failed assertion can't leave a transaction open in the pool.
      first.release(true);
      second.release(true);
    }
  });

  describe("the events feed", () => {
    const feed = (query = "", from: "org_housing" | "org_quicklend" = "org_housing") => app.send(from, "cm", "GET", `/events${query}`);
    const latest = async () => String((await cm().query("SELECT coalesce(max(id), 0) AS id FROM outbox")).rows[0].id);

    test("returns every event, delivered or not", async () => {
      const start = await latest();
      const c = await f.approvedConsent({ maxFetches: 3 });
      await revoke(c);
      await until(async () => (await events(c.requestId)).every((e) => e.delivered_at));
      await cm().query("UPDATE outbox SET delivered_at = NULL, attempts = 9, next_attempt_at = now() + interval '1 hour' WHERE request_id = $1", [c.requestId]);
      const { status, body } = await feed(`?after=${start}`);
      assert.equal(status, 200);
      assert.deepEqual(body.events.map((e: any) => [e.type, e.requestId, e.consentId]), [
        ["consent.approved", c.requestId, c.consentId],
        ["consent.revoked", c.requestId, c.consentId],
      ]);
      assert.equal(body.next, body.events[1].id);
    });

    test("pages through with after and limit", async () => {
      const start = await latest();
      const c = await f.approvedConsent({ maxFetches: 3 });
      await revoke(c);
      const one = (await feed(`?after=${start}&limit=1`)).body;
      const two = (await feed(`?after=${one.next}&limit=1`)).body;
      assert.deepEqual([one, two].map((page) => page.events.map((e: any) => e.type)), [["consent.approved"], ["consent.revoked"]]);
      assert.deepEqual((await feed(`?after=${two.next}`)).body, { events: [], next: two.next });
    });

    test("an org only sees its own", async () => {
      const start = await latest();
      await f.approvedConsent({ maxFetches: 3 });
      assert.deepEqual((await feed(`?after=${start}`, "org_quicklend")).body.events, []);
      assert.equal((await feed(`?after=${start}`)).body.events.length, 1);
    });

    test("needs a signature and sensible numbers", async () => {
      assert.equal((await f.call("GET", "/cm/events")).status, 401);
      for (const query of ["?after=abc", "?after=-1", "?after=1&after=2", "?limit=0", "?limit=101", "?limit=ten"]) {
        assert.equal((await feed(query)).status, 400, query);
      }
      assert.equal((await feed()).status, 200);
    });
  });

  describe("the org's webhook", () => {
    test("a late approval doesn't undo a revoke", async () => {
      const { requestId, consentId } = await f.approvedConsent({ maxFetches: 3 });
      await until(async () => (await orgRow(requestId)).status === "APPROVED");
      assert.equal((await notify({ type: "consent.revoked", requestId, consentId })).status, 204);
      assert.equal((await notify({ type: "consent.approved", requestId, consentId })).status, 204);
      assert.equal((await orgRow(requestId)).status, "REVOKED");
    });

    test("only the consent manager can call it", async () => {
      const { requestId, consentId } = await f.approvedConsent({ maxFetches: 3 });
      const body = { type: "consent.revoked", requestId, consentId };
      assert.equal((await notify(body, "org_quicklend")).status, 403);
      assert.equal((await f.call("POST", "/orgs/housing-scheme/events", body)).status, 401);
    });

    test("an unknown request is refused, so it's sent again", async () => {
      assert.equal((await notify({ type: "consent.approved", requestId: "cr_missing", consentId: "c_1" })).status, 404);
      assert.equal((await notify({ type: "consent.exploded", requestId: "cr_missing" })).status, 400);
    });
  });
});
