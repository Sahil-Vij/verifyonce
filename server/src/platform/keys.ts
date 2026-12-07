import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, type JWK } from "jose";
import { ROLE_IDS, type RoleId } from "./roles.ts";

export type SigningKey = { privateKey: CryptoKey; publicJwk: JWK; kid: string };
export type SigningKeys = Record<RoleId, SigningKey>;

/** Each participant's private key lives in its own variable, e.g. KEY_SRC_BANK, as a JWK in JSON. */
export function keyEnvName(roleId: RoleId): string {
  return `KEY_${roleId.toUpperCase()}`;
}

export async function loadSigningKeys(env: Record<string, string | undefined>): Promise<SigningKeys> {
  const keys = {} as SigningKeys;
  for (const roleId of ROLE_IDS) {
    const name = keyEnvName(roleId);
    const raw = env[name];
    if (!raw) throw new Error(`${name} is missing. Run \`npm run keys\` to generate keys into .env.`);
    let jwk: JWK;
    try {
      jwk = JSON.parse(raw) as JWK;
    } catch {
      throw new Error(`${name} is not valid JSON`);
    }
    if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || !jwk.d) throw new Error(`${name} must be an Ed25519 private JWK`);
    const privateKey = (await importJWK({ ...jwk, alg: "EdDSA" }, "EdDSA")) as CryptoKey;
    const publicJwk: JWK = { kty: jwk.kty, crv: jwk.crv, x: jwk.x };
    // A thumbprint ties the kid to the key itself, so rotating a key changes its kid without bookkeeping.
    const kid = (await calculateJwkThumbprint(publicJwk)).slice(0, 16);
    keys[roleId] = { privateKey, publicJwk, kid };
  }
  return keys;
}

/** A fresh Ed25519 key per participant, as the environment variables loadSigningKeys reads. */
export async function generateSigningKeys(): Promise<Record<string, string>> {
  const env: Record<string, string> = {};
  for (const roleId of ROLE_IDS) {
    const { privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
    const { kty, crv, x, d } = await exportJWK(privateKey);
    env[keyEnvName(roleId)] = JSON.stringify({ kty, crv, x, d });
  }
  return env;
}

export function jwks(key: SigningKey) {
  return { keys: [{ ...key.publicJwk, kid: key.kid, alg: "EdDSA", use: "sig" }] };
}
