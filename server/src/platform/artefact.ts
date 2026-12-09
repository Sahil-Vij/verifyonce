import { CompactSign, compactVerify, createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import type { FactType } from "./catalogue.ts";
import type { Directory } from "./directory.ts";
import type { SigningKey } from "./keys.ts";

/** The signed consent, cut down from ReBIT's consent artefact. See docs/design.md. */
export type ConsentArtefact = {
  ver: "1.0";
  consentId: string;
  createdAt: string;
  consentStart: string;
  consentExpiry: string;
  dataConsumer: { id: string };
  customer: { id: string };
  purpose: { code: string; text: string };
  fetchType: "ONETIME" | "ON_DEMAND";
  maxFetches: number;
  dataLife: { unit: "DAY"; value: number };
  items: Array<{ source: string; linkRef: string; factType: FactType; fields: string[]; required: boolean }>;
  declinedItems: Array<{ factType: FactType }>;
  dataRange: { from: string; to: string } | null;
};

export const ARTEFACT_TYPE = "vo-consent+jws";

export async function signArtefact(artefact: ConsentArtefact, key: SigningKey): Promise<string> {
  return new CompactSign(new TextEncoder().encode(JSON.stringify(artefact)))
    .setProtectedHeader({ alg: "EdDSA", kid: key.kid, typ: ARTEFACT_TYPE })
    .sign(key.privateKey);
}

const cmKeySets = new WeakMap<Directory, JWTVerifyGetKey>();

/**
 * Checks a consent was signed by the consent manager, against its published keys, and returns what it
 * says. This proves what was agreed, not that it still holds: whether it's revoked or used up is a live
 * question for the consent manager.
 */
export async function verifyArtefact(jws: string, directory: Directory): Promise<ConsentArtefact> {
  let keySet = cmKeySets.get(directory);
  if (!keySet) {
    keySet = createRemoteJWKSet(new URL(directory.urlOf("cm", "/.well-known/jwks.json")));
    cmKeySets.set(directory, keySet);
  }
  const { payload, protectedHeader } = await compactVerify(jws, keySet, { algorithms: ["EdDSA"] });
  if (protectedHeader.typ !== ARTEFACT_TYPE) throw new Error("not a consent artefact");
  return JSON.parse(new TextDecoder().decode(payload)) as ConsentArtefact;
}
