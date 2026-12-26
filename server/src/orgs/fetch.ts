import express, { type RequestHandler, type Router } from "express";
import type { AppDeps } from "../app.ts";
import { verifyArtefact, type ConsentArtefact } from "../platform/artefact.ts";
import type { FactType } from "../platform/catalogue.ts";
import type { Participant } from "../platform/directory.ts";
import { releaseAad, verifyRelease } from "../platform/release.ts";
import { newRecipient, open, type Recipient } from "../platform/seal.ts";
import type { SignedResponse } from "../platform/signing.ts";

const DAY_MS = 86_400_000;

class FetchError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export type FetchResult = {
  sessionId: string;
  received: FactType[];
  failed: Array<{ factType: FactType; error: string }>;
  declined: FactType[];
};

/**
 * Fetches everything a consent covers, straight from the sources, and stores it. Opening the session
 * uses up one fetch, so anything that can be checked first is. After that the sources are independent:
 * if one refuses, what the others sent is still kept.
 */
export async function fetchConsent(deps: AppDeps, org: Participant, consentId: string): Promise<FetchResult> {
  const consentPath = `/consents/${encodeURIComponent(consentId)}`;
  const consent = await askConsentManager(deps, org, "GET", consentPath);
  const jws: string = consent.body.artefact;
  let artefact: ConsentArtefact;
  try {
    artefact = await verifyArtefact(jws, deps.directory);
  } catch {
    throw new FetchError(502, "bad_artefact");
  }
  if (artefact.consentId !== consentId || artefact.dataConsumer.id !== org.id) throw new FetchError(502, "bad_artefact");

  const declined = artefact.declinedItems.map((i) => i.factType);
  await deps.pools[org.roleId].query("INSERT INTO fetched_consents (consent_id, declined) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
    consentId,
    JSON.stringify(declined),
  ]);

  const session = await askConsentManager(deps, org, "POST", `${consentPath}/fetch-sessions`);
  const sessionId: string = session.body.sessionId;

  // The private key only ever lives here, in memory. Once this returns nobody can open the replies again.
  const recipient = newRecipient();
  const outcomes = await Promise.all(
    artefact.items.map(async (item, itemIndex) => {
      const result = await fetchItem(deps, org, { jws, artefact, sessionId, itemIndex, recipient });
      if ("error" in result) return { factType: item.factType, error: result.error };
      const receivedAt = deps.now();
      await deps.pools[org.roleId].query(
        `INSERT INTO received (consent_id, session_id, item_index, source_id, fact_type, data, received_at, delete_after)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          consentId,
          sessionId,
          itemIndex,
          item.source,
          item.factType,
          JSON.stringify(result.data),
          new Date(receivedAt),
          new Date(receivedAt + artefact.dataLife.value * DAY_MS),
        ],
      );
      return { factType: item.factType, error: null };
    }),
  );
  return {
    sessionId,
    received: outcomes.filter((o) => o.error === null).map((o) => o.factType),
    failed: outcomes.flatMap((o) => (o.error === null ? [] : [{ factType: o.factType, error: o.error }])),
    declined,
  };
}

async function askConsentManager(deps: AppDeps, org: Participant, method: string, path: string): Promise<SignedResponse> {
  let reply: SignedResponse;
  try {
    reply = await deps.send(org.roleId, deps.directory.byRole("cm").id, method, path);
  } catch {
    throw new FetchError(502, "consent_manager_unavailable");
  }
  // Its refusals (revoked, expired, used up, not ours) are the answer staff need, so pass them on.
  if ([403, 404, 409].includes(reply.status)) throw new FetchError(reply.status, reply.body?.error ?? "consent_refused");
  if (reply.status >= 300) throw new FetchError(502, "consent_manager_error");
  return reply;
}

/** Whether a source sent only what the person agreed to: the fields and, for transactions, the dates. */
export function withinConsent(
  data: Record<string, unknown>,
  item: { factType: FactType; fields: readonly string[] },
  range: ConsentArtefact["dataRange"],
): boolean {
  const agreed = (record: object) => Object.keys(record).every((field) => item.fields.includes(field));
  if (item.factType !== "BANK_TRANSACTIONS") return agreed(data);
  if (!range || !Array.isArray(data.rows) || Object.keys(data).some((key) => key !== "rows" && key !== "truncated")) return false;
  return data.rows.every((row) => {
    if (typeof row !== "object" || row === null || !agreed(row)) return false;
    // YYYY-MM-DD sorts as text. Without the date field there's nothing to check it against.
    return !item.fields.includes("date") || (row.date >= range.from && row.date <= range.to);
  });
}

type ItemFetch = { jws: string; artefact: ConsentArtefact; sessionId: string; itemIndex: number; recipient: Recipient };

/** Asks one source for one item, then checks the answer is what was asked for before trusting it. */
async function fetchItem(
  deps: AppDeps,
  org: Participant,
  { jws, artefact, sessionId, itemIndex, recipient }: ItemFetch,
): Promise<{ data: Record<string, unknown> } | { error: string }> {
  const item = artefact.items[itemIndex]!;
  let reply: SignedResponse;
  try {
    reply = await deps.send(org.roleId, item.source, "POST", "/fetch", {
      artefact: jws,
      sessionId,
      itemIndex,
      recipientPublicKey: Buffer.from(recipient.publicKey).toString("base64url"),
      recipientNonce: Buffer.from(recipient.nonce).toString("base64url"),
    });
  } catch {
    return { error: "source_unavailable" };
  }
  if (reply.status !== 200) return { error: reply.body?.error ?? "source_error" };

  try {
    const release = await verifyRelease(reply.body.release, deps.directory, item.source);
    if (release.factType !== item.factType) return { error: "bad_release" };
    // The aad names the consent, session and item, so a reply meant for another one won't open.
    const plain = open(release.sealed, recipient.privateKey, recipient.nonce, releaseAad(artefact.consentId, sessionId, itemIndex));
    const data = JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>;
    // A source that sends more than the person agreed to is refused, not trimmed.
    if (!withinConsent(data, item, artefact.dataRange)) return { error: "bad_release" };
    return { data };
  } catch {
    return { error: "bad_release" };
  }
}

/** POST /orgs/<id>/api/consents/:cid/fetch, for signed-in staff. Says what arrived, not what it says. */
export function createOrgFetchRouter(deps: AppDeps, org: Participant, requireAuth: RequestHandler): Router {
  const router = express.Router();
  router.post("/:cid/fetch", requireAuth, async (req, res) => {
    try {
      res.json(await fetchConsent(deps, org, req.params.cid as string));
    } catch (err) {
      if (!(err instanceof FetchError)) throw err;
      res.status(err.status).json({ error: err.code });
    }
  });
  return router;
}
