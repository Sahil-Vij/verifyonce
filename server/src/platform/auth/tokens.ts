import { createHash, randomBytes } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";

export const ACCESS_TOKEN_SECONDS = 15 * 60;
export const REFRESH_TOKEN_DAYS = 30;
const ISSUER = "verifyonce";

const key = (secret: string) => new TextEncoder().encode(secret);

/**
 * A short-lived HS256 JWT whose subject is the user id. The audience says which party issued it
 * ("cm", or an org id), so a token from one sign-in is refused everywhere else.
 */
export function signAccessToken(userId: bigint, secret: string, audience: string, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setIssuer(ISSUER)
    .setAudience(audience)
    .setIssuedAt(iat)
    .setExpirationTime(iat + ACCESS_TOKEN_SECONDS)
    .sign(key(secret));
}

/** Returns the user id, or null for a token that is malformed, forged, expired, or meant for someone else. */
export async function verifyAccessToken(token: string, secret: string, audience: string, now = Date.now()): Promise<bigint | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      algorithms: ["HS256"],
      issuer: ISSUER,
      audience,
      currentDate: new Date(now),
    });
    if (!payload.sub || !/^\d+$/.test(payload.sub)) return null;
    return BigInt(payload.sub);
  } catch {
    return null;
  }
}

/** An opaque random token for the cookie, and the hash that is stored in its place. */
export function newRefreshToken(): { token: string; hash: Buffer } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashRefreshToken(token) };
}

export function hashRefreshToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}
