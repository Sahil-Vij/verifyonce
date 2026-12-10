import { jwtVerify, SignJWT } from "jose";
import { cmKeySet, type ConsentArtefact } from "./artefact.ts";
import type { FactType } from "./catalogue.ts";
import type { Directory } from "./directory.ts";
import type { SigningKey } from "./keys.ts";

/**
 * The consent manager's go-ahead for one source to release one item in one fetch session. A source
 * releases nothing without it, so a revoke or an exhausted consent takes effect at the next fetch
 * even though the source never asks the person.
 */
export type GrantClaims = {
  sid: string;
  consentId: string;
  itemIndex: number;
  source: string;
  linkRef: string;
  factType: FactType;
  fields: string[];
  dataRange: ConsentArtefact["dataRange"];
};

export const GRANT_TYPE = "vo-grant+jwt";
export const GRANT_TTL_SECONDS = 60;

export async function signGrant(claims: GrantClaims, key: SigningKey, cmId: string, now: number): Promise<string> {
  const iat = Math.floor(now / 1000);
  return new SignJWT({ ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: key.kid, typ: GRANT_TYPE })
    .setIssuer(cmId)
    .setAudience(claims.source)
    .setIssuedAt(iat)
    .setExpirationTime(iat + GRANT_TTL_SECONDS)
    .sign(key.privateKey);
}

/** Checks a grant came from the consent manager, is for this source and hasn't expired. */
export async function verifyGrant(jwt: string, directory: Directory, sourceId: string, currentDate?: Date): Promise<GrantClaims> {
  const { payload } = await jwtVerify(jwt, cmKeySet(directory), {
    algorithms: ["EdDSA"],
    typ: GRANT_TYPE,
    issuer: directory.byRole("cm").id,
    audience: sourceId,
    currentDate,
    clockTolerance: 0,
  });
  return payload as unknown as GrantClaims;
}
