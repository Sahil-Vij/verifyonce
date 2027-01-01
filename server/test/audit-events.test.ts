import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { verifyChain } from "../src/cm/audit.ts";
import { skipWithoutDb } from "./db.ts";
import { flows } from "./flows.ts";
import { signUpPerson, startTestApp, type TestApp } from "./harness.ts";

describe("what goes into the audit log", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let f: ReturnType<typeof flows>;

  const entries = async (handle: string) =>
    (
      await app.env.pools.cm.query(
        "SELECT a.consent_id, a.actor, a.action, a.detail FROM audit_log a JOIN people p ON p.id = a.person_id WHERE p.handle = $1 ORDER BY a.id",
        [handle],
      )
    ).rows;
  const actions = async (handle: string) => (await entries(handle)).map((e) => `${e.actor} ${e.action}`);

  /** A housing request for income, for someone who may not have linked it yet. */
  async function requestIncome(personHandle: string): Promise<string> {
    const res = await f.call(
      "POST",
      "/orgs/housing-scheme/api/requests",
      {
        personHandle,
        purposeCode: "BENEFIT_ELIGIBILITY",
        items: [{ factType: "INCOME", fields: ["gross_annual_income"], required: true }],
        fetchType: "ONETIME",
        maxFetches: 1,
        durationDays: 30,
        dataLifeDays: 14,
      },
      await f.housingStaff(),
    );
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.requestId;
  }

  before(async () => {
    app = await startTestApp();
    f = flows(app);
  });
  after(async () => {
    await app?.close();
  });

  test("linking, being asked and approving are each written down", async () => {
    const { handle, requestId, consentId } = await f.approvedConsent({ bank: "declined" });
    const income = { factType: "INCOME", fields: ["assessment_year", "gross_annual_income"] };
    const address = { factType: "ADDRESS", fields: ["city", "state", "pincode"] };
    const bank = { factType: "BANK_SUMMARY", fields: ["avg_monthly_balance_6m"] };
    const linked = (sourceId: string) => ({ consent_id: null, actor: "person", action: "SOURCE_LINKED", detail: { sourceId } });
    assert.deepEqual(await entries(handle), [
      linked("src:income-tax"),
      linked("src:address-registry"),
      linked("src:bank"),
      {
        consent_id: null,
        actor: "org:housing-scheme",
        action: "REQUEST_RECEIVED",
        detail: { requestId, purposeCode: "BENEFIT_ELIGIBILITY", items: [income, address, bank] },
      },
      {
        consent_id: consentId,
        actor: "person",
        action: "CONSENT_APPROVED",
        detail: {
          requestId,
          orgId: "org:housing-scheme",
          items: [
            { source: "src:income-tax", ...income },
            { source: "src:address-registry", ...address },
          ],
          declinedItems: [{ factType: "BANK_SUMMARY" }],
        },
      },
    ]);
    assert.equal((await verifyChain(app.env.pools.cm)).ok, true);
  });

  test("a rejection is logged once, and a refused approval isn't logged", async () => {
    const token = await signUpPerson(app, "rejecter");
    const requestId = await requestIncome("rejecter");
    // Income isn't linked, so this approval fails.
    assert.equal((await f.call("POST", `/cm/api/requests/${requestId}/approve`, { choices: [] }, token)).status, 400);
    assert.equal((await f.call("POST", `/cm/api/requests/${requestId}/reject`, undefined, token)).status, 204);
    assert.equal((await f.call("POST", `/cm/api/requests/${requestId}/reject`, undefined, token)).status, 409);
    assert.deepEqual(await actions("rejecter"), ["org:housing-scheme REQUEST_RECEIVED", "person CONSENT_REJECTED"]);
    assert.deepEqual((await entries("rejecter"))[1].detail, { requestId, orgId: "org:housing-scheme" });
  });

  test("unlinking twice at once is logged once", async () => {
    const token = await signUpPerson(app, "unlinker");
    const id = await f.link(token, "src:income-tax", "FAKEP1250F");
    await Promise.all([f.call("DELETE", `/cm/api/links/${id}`, undefined, token), f.call("DELETE", `/cm/api/links/${id}`, undefined, token)]);
    assert.deepEqual(await actions("unlinker"), ["person SOURCE_LINKED", "person SOURCE_UNLINKED"]);
  });
});
