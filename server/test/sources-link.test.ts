import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { seedSource } from "../src/sources/seed/people.ts";
import { skipWithoutDb } from "./db.ts";
import { startTestApp, type TestApp } from "./harness.ts";

describe("simulated sources and linking", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let personId: string;

  before(async () => {
    app = await startTestApp();
    const { rows } = await app.env.pools.cm.query("INSERT INTO people (handle) VALUES ('asha') RETURNING id");
    personId = String(rows[0].id);
  });
  after(async () => {
    await app?.close();
  });

  async function cm(method: string, path: string, body?: unknown, who = personId) {
    const res = await fetch(`${app.url}/cm/api${path}`, {
      method,
      headers: { "content-type": "application/json", "x-test-person": who },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  async function newPerson(handle: string): Promise<string> {
    const { rows } = await app.env.pools.cm.query("INSERT INTO people (handle) VALUES ($1) RETURNING id", [handle]);
    return String(rows[0].id);
  }

  test("linking with the shown code returns a link ref and a masked hint", async () => {
    const start = await cm("POST", "/links/start", { sourceId: "src:income-tax", externalId: "FAKEP1234F" });
    assert.equal(start.status, 200);
    assert.match(start.body.simulatedCode, /^\d{6}$/);

    const confirm = await cm("POST", "/links/confirm", { attemptId: start.body.attemptId, code: start.body.simulatedCode });
    assert.equal(confirm.status, 201);
    assert.equal(confirm.body.hint, "XXXXX1234X");
    assert.equal(confirm.body.sourceId, "src:income-tax");

    const list = await cm("GET", "/links");
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.body.links.map((l: { sourceId: string; sourceName: string; hint: string }) => [l.sourceId, l.sourceName, l.hint]),
      [["src:income-tax", "Income Tax Department (simulated)", "XXXXX1234X"]],
    );

    const { rows } = await app.env.pools.src_income_tax.query("SELECT link_ref FROM links WHERE revoked_at IS NULL");
    assert.equal(rows.length, 1);
    assert.match(rows[0].link_ref, /^lnk_[A-Za-z0-9_-]{20,}$/);
  });

  test("cm never stores the raw identifier", async () => {
    const tables = ["people", "links", "link_attempts"];
    for (const table of tables) {
      const { rows } = await app.env.pools.cm.query(`SELECT row_to_json(t)::text AS j FROM ${table} t`);
      for (const { j } of rows) assert.ok(!j.includes("FAKEP1234F"), `${table} holds the identifier: ${j}`);
    }
  });

  test("an unknown identifier is refused", async () => {
    const start = await cm("POST", "/links/start", { sourceId: "src:bank", externalId: "ACCT-00000000" });
    assert.equal(start.status, 404);
    assert.equal(start.body.error, "unknown_subject");
  });

  test("person 7 has no bank account", async () => {
    const start = await cm("POST", "/links/start", { sourceId: "src:bank", externalId: "ACCT-90000007" });
    assert.equal(start.status, 404);
  });

  test("wrong code 5 times locks the attempt", async () => {
    const who = await newPerson("bhavna");
    const start = await cm("POST", "/links/start", { sourceId: "src:address-registry", externalId: "ADDR-0002" }, who);
    assert.equal(start.status, 200);
    const wrong = start.body.simulatedCode === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      const res = await cm("POST", "/links/confirm", { attemptId: start.body.attemptId, code: wrong }, who);
      assert.equal(res.status, 400);
      assert.equal(res.body.error, "wrong_code");
    }
    const sixth = await cm("POST", "/links/confirm", { attemptId: start.body.attemptId, code: start.body.simulatedCode }, who);
    assert.equal(sixth.status, 429);
    assert.equal(sixth.body.error, "too_many_attempts");
  });

  test("expired code is refused", async () => {
    const who = await newPerson("chirag");
    const start = await cm("POST", "/links/start", { sourceId: "src:address-registry", externalId: "ADDR-0003" }, who);
    await app.env.pools.src_address.query("UPDATE link_codes SET expires_at = now() - interval '1 second'");
    const res = await cm("POST", "/links/confirm", { attemptId: start.body.attemptId, code: start.body.simulatedCode }, who);
    assert.equal(res.status, 410);
    assert.equal(res.body.error, "code_expired");
  });

  test("another person cannot confirm someone else's attempt", async () => {
    const owner = await newPerson("devika");
    const other = await newPerson("eshan");
    const start = await cm("POST", "/links/start", { sourceId: "src:bank", externalId: "ACCT-90000004" }, owner);
    const res = await cm("POST", "/links/confirm", { attemptId: start.body.attemptId, code: start.body.simulatedCode }, other);
    assert.equal(res.status, 404);
  });

  test("linking the same source twice is refused while the first link is active", async () => {
    const start = await cm("POST", "/links/start", { sourceId: "src:income-tax", externalId: "FAKEP1234F" });
    assert.equal(start.status, 409);
    assert.equal(start.body.error, "already_linked");
  });

  test("unlinking revokes the link at the source", async () => {
    const list = await cm("GET", "/links");
    const link = list.body.links[0];
    const del = await cm("DELETE", `/links/${link.id}`);
    assert.equal(del.status, 204);
    assert.deepEqual((await cm("GET", "/links")).body.links, []);
    const { rows } = await app.env.pools.src_income_tax.query("SELECT revoked_at FROM links");
    assert.ok(rows.every((r: { revoked_at: Date | null }) => r.revoked_at !== null));
    assert.equal((await cm("DELETE", `/links/${link.id}`)).status, 404);
  });

  test("sources refuse link calls that are not from the consent manager", async () => {
    const res = await app.send("org_housing", "src:income-tax", "POST", "/link/start", { externalId: "FAKEP1234F" });
    assert.equal(res.status, 403);
  });

  test("seed is idempotent and consistent", async () => {
    await seedSource(app.env.pools.src_address, "src_address");
    await seedSource(app.env.pools.src_bank, "src_bank");
    const count = async (pool: typeof app.env.pools.cm) => Number((await pool.query("SELECT count(*) FROM subjects")).rows[0].count);
    assert.equal(await count(app.env.pools.src_income_tax), 20);
    assert.equal(await count(app.env.pools.src_address), 20);
    assert.equal(await count(app.env.pools.src_bank), 19);
    const name = async (pool: typeof app.env.pools.cm, id: string) =>
      (await pool.query("SELECT name FROM subjects WHERE external_id = $1", [id])).rows[0].name;
    const n1 = await name(app.env.pools.src_address, "ADDR-0001");
    assert.equal(await name(app.env.pools.src_bank, "ACCT-90000001"), n1);
    assert.equal(await name(app.env.pools.src_income_tax, "FAKEP1234F"), n1);
    const identity = (await app.env.pools.src_address.query(
      "SELECT r.data FROM records r JOIN subjects s ON s.id = r.subject_id WHERE s.external_id = 'ADDR-0001' AND r.fact_type = 'IDENTITY'",
    )).rows[0].data;
    assert.equal(identity.name, n1);
  });

  test("the about page lists the demo identifiers and says it is simulated", async () => {
    const res = await fetch(`${app.url}/sources/income-tax/about`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.simulated, true);
    assert.deepEqual(body.factTypes, ["INCOME"]);
    assert.equal(body.demoIdentifiers.length, 20);
    assert.equal(body.demoIdentifiers[0].externalId, "FAKEP1234F");
  });
});
