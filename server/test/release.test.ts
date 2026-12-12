import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { verifyRelease } from "../src/platform/release.ts";
import { newRecipient, open } from "../src/platform/seal.ts";
import { skipWithoutDb } from "./db.ts";
import { flows } from "./flows.ts";
import { startTestApp, type TestApp } from "./harness.ts";

type OrgRole = "org_housing" | "org_quicklend";

describe("source release", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let f: ReturnType<typeof flows>;

  before(async () => {
    app = await startTestApp();
    f = flows(app);
  });
  after(async () => {
    await app?.close();
  });

  async function artefactOf(consentId: string): Promise<string> {
    const { rows } = await app.env.pools.cm.query("SELECT artefact_jws FROM consents WHERE id = $1", [consentId]);
    return rows[0].artefact_jws;
  }

  async function openSession(consentId: string, from: OrgRole = "org_housing"): Promise<string> {
    const res = await app.send(from, "cm", "POST", `/consents/${consentId}/fetch-sessions`);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.sessionId;
  }

  /** Asks a source for one item, the way the org's fetch will. */
  async function fetchItem(opts: { consentId: string; sessionId: string; itemIndex: number; source: string; from?: OrgRole; artefact?: string }) {
    const recipient = newRecipient();
    const res = await app.send(opts.from ?? "org_housing", opts.source, "POST", "/fetch", {
      artefact: opts.artefact ?? (await artefactOf(opts.consentId)),
      sessionId: opts.sessionId,
      itemIndex: opts.itemIndex,
      recipientPublicKey: Buffer.from(recipient.publicKey).toString("base64url"),
      recipientNonce: Buffer.from(recipient.nonce).toString("base64url"),
    });
    return { ...res, recipient };
  }

  test("org receives only the approved fields, sealed to its key", async () => {
    const { consentId } = await f.approvedConsent();
    const sessionId = await openSession(consentId);
    const res = await fetchItem({ consentId, sessionId, itemIndex: 0, source: "src:income-tax" });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const release = await verifyRelease(res.body.release, app.directory, "src:income-tax");
    assert.deepEqual(
      { consentId: release.consentId, sessionId: release.sessionId, itemIndex: release.itemIndex, factType: release.factType },
      { consentId, sessionId, itemIndex: 0, factType: "INCOME" },
    );
    const plain = open(release.sealed, res.recipient.privateKey, res.recipient.nonce, `${consentId}|${sessionId}|0`);
    const data = JSON.parse(new TextDecoder().decode(plain));
    assert.deepEqual(Object.keys(data).sort(), ["assessment_year", "gross_annual_income"]);
    assert.match(data.gross_annual_income, /^\d+$/);
  });

  test("declined optional item is not released", async () => {
    const { consentId } = await f.approvedConsent({ bank: "declined" });
    const sessionId = await openSession(consentId);
    // Index 2 was the bank summary the person unticked, so the artefact only has items 0 and 1.
    const res = await fetchItem({ consentId, sessionId, itemIndex: 2, source: "src:bank" });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "item_not_in_consent");
  });

  test("a source refuses an item that belongs to another source", async () => {
    const { consentId } = await f.approvedConsent();
    const sessionId = await openSession(consentId);
    const res = await fetchItem({ consentId, sessionId, itemIndex: 1, source: "src:income-tax" });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "item_not_in_consent");
  });

  test("quicklend presenting housing's artefact is refused", async () => {
    const { consentId } = await f.approvedConsent();
    const sessionId = await openSession(consentId);
    const res = await fetchItem({ consentId, sessionId, itemIndex: 0, source: "src:income-tax", from: "org_quicklend" });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "not_your_consent");
  });

  test("an artefact not signed by the consent manager is refused", async () => {
    const { consentId } = await f.approvedConsent();
    const sessionId = await openSession(consentId);
    const real = await artefactOf(consentId);
    const [header, payload, signature] = real.split(".");
    const forged = JSON.parse(Buffer.from(payload!, "base64url").toString());
    forged.items[0].fields.push("filing_status");
    const tampered = [header, Buffer.from(JSON.stringify(forged)).toString("base64url"), signature].join(".");
    const res = await fetchItem({ consentId, sessionId, itemIndex: 0, source: "src:income-tax", artefact: tampered });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, "bad_artefact");
  });

  test("a revoked consent stops the release at the grant", async () => {
    const { consentId } = await f.approvedConsent({ maxFetches: 2 });
    const sessionId = await openSession(consentId);
    // The person's revoke screen comes later; mark it revoked the way that will.
    await app.env.pools.cm.query("UPDATE consents SET status = 'REVOKED', revoked_at = now() WHERE id = $1", [consentId]);
    const res = await fetchItem({ consentId, sessionId, itemIndex: 0, source: "src:income-tax" });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, "consent_revoked");
  });

  test("unlinked source refuses even with an active consent", async () => {
    const { consentId } = await f.approvedConsent();
    const sessionId = await openSession(consentId);
    // Revoke at the source directly, as if the person had unlinked there.
    await app.env.pools.src_income_tax.query("UPDATE links SET revoked_at = now()");
    const res = await fetchItem({ consentId, sessionId, itemIndex: 0, source: "src:income-tax" });
    assert.equal(res.status, 410);
    assert.equal(res.body.error, "link_revoked");
  });

  test("source logs field names, not values", async () => {
    const { consentId } = await f.approvedConsent();
    const sessionId = await openSession(consentId);
    const res = await fetchItem({ consentId, sessionId, itemIndex: 1, source: "src:address-registry" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const release = await verifyRelease(res.body.release, app.directory, "src:address-registry");
    const data = JSON.parse(new TextDecoder().decode(open(release.sealed, res.recipient.privateKey, res.recipient.nonce, `${consentId}|${sessionId}|1`)));

    const { rows } = await app.env.pools.src_address.query("SELECT fields, to_jsonb(r)::text AS logged FROM releases r WHERE consent_id = $1", [
      consentId,
    ]);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].fields, ["city", "state", "pincode"]);
    const logged: string = rows[0].logged;
    for (const value of Object.values(data)) assert.ok(!logged.includes(String(value)), `release log contains ${value}`);
  });
});
