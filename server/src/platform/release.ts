import { CompactSign, compactVerify, createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import type { FactType } from "./catalogue.ts";
import type { Directory } from "./directory.ts";
import type { SigningKey } from "./keys.ts";
import type { Sealed } from "./seal.ts";

/**
 * What a source sends back for one item: the sealed data plus enough to say which consent, session and
 * item it answers. The source signs it, so the org knows who released it and that nothing was swapped.
 */
export type Release = {
  source: string;
  consentId: string;
  sessionId: string;
  itemIndex: number;
  factType: FactType;
  sealed: Sealed;
};

export const RELEASE_TYPE = "vo-release+jws";

/** Ties the ciphertext to its place in the fetch, so a sealed item can't be replayed as another one. */
export const releaseAad = (consentId: string, sessionId: string, itemIndex: number) => `${consentId}|${sessionId}|${itemIndex}`;

export async function signRelease(release: Release, key: SigningKey): Promise<string> {
  return new CompactSign(new TextEncoder().encode(JSON.stringify(release)))
    .setProtectedHeader({ alg: "EdDSA", kid: key.kid, typ: RELEASE_TYPE })
    .sign(key.privateKey);
}

const keySets = new WeakMap<Directory, Map<string, JWTVerifyGetKey>>();

/** Checks a release was signed by the source we asked, against its published keys. */
export async function verifyRelease(jws: string, directory: Directory, sourceId: string): Promise<Release> {
  let perSource = keySets.get(directory);
  if (!perSource) keySets.set(directory, (perSource = new Map()));
  let keySet = perSource.get(sourceId);
  if (!keySet) perSource.set(sourceId, (keySet = createRemoteJWKSet(new URL(directory.urlOf(sourceId, "/.well-known/jwks.json")))));

  const { payload, protectedHeader } = await compactVerify(jws, keySet, { algorithms: ["EdDSA"] });
  if (protectedHeader.typ !== RELEASE_TYPE) throw new Error("not a release");
  const release = JSON.parse(new TextDecoder().decode(payload)) as Release;
  if (release.source !== sourceId) throw new Error("release is from a different source");
  return release;
}
