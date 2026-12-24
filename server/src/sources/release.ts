import type pg from "pg";
import type { AppDeps } from "../app.ts";
import { verifyArtefact, type ConsentArtefact } from "../platform/artefact.ts";
import type { Participant } from "../platform/directory.ts";
import { verifyGrant, type GrantClaims } from "../platform/grant.ts";
import { releaseAad, signRelease } from "../platform/release.ts";
import { seal } from "../platform/seal.ts";
import { SourceError } from "./engine.ts";

export type FetchBody = {
  artefact: string;
  sessionId: string;
  itemIndex: number;
  recipientPublicKey: string;
  recipientNonce: string;
};

export function parseFetchBody(body: unknown): FetchBody | null {
  const b = body as Partial<FetchBody> | undefined;
  const text = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max;
  if (!b || !text(b.artefact, 20_000) || !text(b.sessionId, 64) || !text(b.recipientPublicKey, 64) || !text(b.recipientNonce, 64)) return null;
  if (!Number.isInteger(b.itemIndex) || (b.itemIndex as number) < 0) return null;
  return b as FetchBody;
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** The most transactions one release carries. */
export const MAX_TRANSACTIONS = 500;

/** A person's transactions from the first agreed date to the last, both included, newest first. */
async function transactionsBetween(pool: pg.Pool, subjectId: unknown, fields: readonly string[], range: { from: string; to: string }) {
  // Dates and amounts leave as text: a DATE would pick up a time zone and a BIGINT can't go in JSON.
  // One row over the limit is enough to know there were more.
  const { rows } = await pool.query(
    `SELECT to_char(date, 'YYYY-MM-DD') AS date, amount::text AS amount, type, narration
       FROM bank_transactions
      WHERE subject_id = $1 AND date BETWEEN $2::date AND $3::date
      ORDER BY bank_transactions.date DESC, id DESC
      LIMIT $4`,
    [subjectId, range.from, range.to, MAX_TRANSACTIONS + 1],
  );
  return { rows: rows.slice(0, MAX_TRANSACTIONS).map((row) => pick(row, fields)), truncated: rows.length > MAX_TRANSACTIONS };
}

const pick = (record: Record<string, unknown>, fields: readonly string[]) =>
  Object.fromEntries(fields.map((field) => [field, record[field] ?? null]));

/**
 * Releases one item to the org that holds the consent. The artefact says what was agreed; the grant
 * from the consent manager says it still holds right now. The source needs both, then sends only the
 * fields the grant names, sealed so only the org can read them.
 */
export async function releaseItem(deps: AppDeps, source: Participant, caller: Participant, body: FetchBody): Promise<string> {
  let artefact: ConsentArtefact;
  try {
    artefact = await verifyArtefact(body.artefact, deps.directory);
  } catch {
    throw new SourceError(400, "bad_artefact");
  }
  if (artefact.dataConsumer.id !== caller.id) throw new SourceError(403, "not_your_consent");
  const item = artefact.items[body.itemIndex];
  if (!item || item.source !== source.id) throw new SourceError(403, "item_not_in_consent");

  // Ask the consent manager. A revoke, expiry or used-up consent stops the release here.
  const cm = deps.directory.byRole("cm").id;
  const reply = await deps.send(source.roleId, cm, "POST", `/fetch-sessions/${encodeURIComponent(body.sessionId)}/grant`, {
    itemIndex: body.itemIndex,
  });
  if (reply.status !== 200) throw new SourceError(reply.status === 404 ? 404 : 409, reply.body?.error ?? "grant_refused");
  let grant: GrantClaims;
  try {
    grant = await verifyGrant(reply.body.grant, deps.directory, source.id, new Date(deps.now()));
  } catch {
    throw new SourceError(502, "bad_grant");
  }
  // The grant must be for exactly the item the org asked about, as the artefact describes it.
  const matches =
    grant.sid === body.sessionId &&
    grant.consentId === artefact.consentId &&
    grant.itemIndex === body.itemIndex &&
    grant.linkRef === item.linkRef &&
    grant.factType === item.factType &&
    sameList(grant.fields, item.fields) &&
    grant.dataRange?.from === artefact.dataRange?.from &&
    grant.dataRange?.to === artefact.dataRange?.to;
  if (!matches) throw new SourceError(502, "bad_grant");

  const pool = deps.pools[source.roleId];
  const link = await pool.query("SELECT subject_id, revoked_at FROM links WHERE link_ref = $1", [grant.linkRef]);
  if (!link.rows[0] || link.rows[0].revoked_at) throw new SourceError(410, "link_revoked");
  const subjectId = link.rows[0].subject_id;
  let released: Record<string, unknown>;
  if (grant.factType === "BANK_TRANSACTIONS") {
    if (!grant.dataRange) throw new SourceError(502, "bad_grant");
    released = await transactionsBetween(pool, subjectId, grant.fields, grant.dataRange);
  } else {
    const record = await pool.query("SELECT data FROM records WHERE subject_id = $1 AND fact_type = $2", [subjectId, grant.factType]);
    if (!record.rows[0]) throw new SourceError(404, "no_record");
    released = pick(record.rows[0].data, grant.fields);
  }
  let sealed;
  try {
    sealed = seal(
      new TextEncoder().encode(JSON.stringify(released)),
      Buffer.from(body.recipientPublicKey, "base64url"),
      Buffer.from(body.recipientNonce, "base64url"),
      releaseAad(artefact.consentId, body.sessionId, body.itemIndex),
    );
  } catch {
    throw new SourceError(400, "invalid_request");
  }

  // Field names only. The values went to the org and nowhere else.
  await pool.query(
    "INSERT INTO releases (consent_id, session_id, item_index, fact_type, fields) VALUES ($1, $2, $3, $4, $5)",
    [artefact.consentId, body.sessionId, body.itemIndex, grant.factType, grant.fields],
  );
  return signRelease(
    { source: source.id, consentId: artefact.consentId, sessionId: body.sessionId, itemIndex: body.itemIndex, factType: grant.factType, sealed },
    deps.keys[source.roleId],
  );
}
