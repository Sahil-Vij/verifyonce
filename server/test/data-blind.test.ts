import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { PEOPLE } from "../src/sources/seed/people.ts";
import { skipWithoutDb } from "./db.ts";
import { flows } from "./flows.ts";
import { startTestApp, type TestApp } from "./harness.ts";

/** Every row a participant holds, as text, with the insides of any signed tokens decoded too. */
async function everythingIn(app: TestApp, role: "cm" | "org_housing"): Promise<string> {
  const pool = app.env.pools[role];
  const { rows: tables } = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = $1", [`${app.env.prefix}${role}`]);
  assert.ok(tables.length > 0, `no tables found for ${role}`);
  const parts: string[] = [];
  for (const { tablename } of tables) {
    const { rows } = await pool.query(`SELECT to_jsonb(t)::text AS row FROM "${tablename}" t`);
    parts.push(...rows.map((r) => r.row as string));
  }
  const raw = parts.join("\n");
  // A value inside a JWS is base64, so a plain text search would walk straight past it.
  const decoded = [...raw.matchAll(/eyJ[\w-]+\.([\w-]+)\.[\w-]+/g)].map((m) => Buffer.from(m[1]!, "base64url").toString());
  return [raw, ...decoded].join("\n");
}

describe("the consent manager is data-blind", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  before(async () => {
    app = await startTestApp();
  });
  after(async () => {
    await app?.close();
  });

  test("after a full fetch it holds no released value and no raw identifier", async () => {
    const f = flows(app);
    const { consentId, person } = await f.approvedConsent({ bank: "shared" });
    const res = await f.call("POST", `/orgs/housing-scheme/api/consents/${consentId}/fetch`, {}, await f.housingStaff());
    assert.deepEqual(res.body.received, ["INCOME", "ADDRESS", "BANK_SUMMARY"], JSON.stringify(res.body));

    const { rows } = await app.env.pools.org_housing.query("SELECT fact_type, data FROM received WHERE consent_id = $1", [consentId]);
    const data = Object.fromEntries(rows.map((r) => [r.fact_type, r.data]));
    const released = [data.INCOME.gross_annual_income, data.ADDRESS.city, data.ADDRESS.pincode, data.BANK_SUMMARY.avg_monthly_balance_6m];
    const seeded = PEOPLE[person - 1]!;
    const identifiers = [seeded.panLike, seeded.addressId, seeded.accountNo!];

    // The same search does find the values at the org, so an empty result at the consent manager means something.
    const org = await everythingIn(app, "org_housing");
    for (const value of released) assert.ok(org.includes(value), `expected ${value} at the org`);

    const cm = await everythingIn(app, "cm");
    assert.ok(cm.includes("gross_annual_income"), "the scan should see inside the signed artefact");
    for (const value of [...released, ...identifiers]) assert.ok(!cm.includes(value), `the consent manager holds ${value}`);
  });
});
