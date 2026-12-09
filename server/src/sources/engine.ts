import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type pg from "pg";

export const CODE_TTL_MS = 5 * 60_000;
export const MAX_CODE_ATTEMPTS = 5;

export class SourceError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function hashCode(attemptId: string, code: string): string {
  return createHash("sha256").update(`${attemptId}:${code}`).digest("hex");
}

/** Shows only the last four digits: FAKEP1234F → XXXXX1234X, ACCT-90000001 → XXXX-XXXX0001. */
export function maskIdentifier(externalId: string): string {
  let digitsLeft = 4;
  const out = [...externalId].reverse().map((ch) => {
    if (/\d/.test(ch) && digitsLeft > 0) {
      digitsLeft--;
      return ch;
    }
    return /[A-Za-z0-9]/.test(ch) ? "X" : ch;
  });
  return out.reverse().join("");
}

/**
 * Starts proving that a person owns an identifier. A real source would text the code to the phone
 * it has on file; this simulated one hands it back so the screen can show it.
 */
export async function startLink(pool: pg.Pool, externalId: string, now: number) {
  const subject = await pool.query("SELECT id FROM subjects WHERE external_id = $1", [externalId]);
  if (subject.rowCount === 0) throw new SourceError(404, "unknown_subject");
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { rows } = await pool.query(
    "INSERT INTO link_codes (subject_id, code_hash, expires_at) VALUES ($1, '', $2) RETURNING id",
    [subject.rows[0].id, new Date(now + CODE_TTL_MS)],
  );
  const linkAttemptId: string = rows[0].id;
  await pool.query("UPDATE link_codes SET code_hash = $2 WHERE id = $1", [linkAttemptId, hashCode(linkAttemptId, code)]);
  return { linkAttemptId, simulatedCode: code };
}

/** Checks the code and, if it matches, issues the opaque link reference the consent manager keeps. */
export async function confirmLink(pool: pg.Pool, linkAttemptId: string, code: string, now: number) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT c.id, c.subject_id, c.code_hash, c.expires_at, c.attempts, c.used_at, s.external_id
         FROM link_codes c JOIN subjects s ON s.id = c.subject_id
        WHERE c.id = $1 FOR UPDATE OF c`,
      [linkAttemptId],
    );
    const attempt = rows[0];
    if (!attempt || attempt.used_at) throw new SourceError(404, "unknown_attempt");
    if (attempt.attempts >= MAX_CODE_ATTEMPTS) throw new SourceError(429, "too_many_attempts");
    if ((attempt.expires_at as Date).getTime() <= now) throw new SourceError(410, "code_expired");

    const expected = Buffer.from(attempt.code_hash, "hex");
    const given = Buffer.from(hashCode(linkAttemptId, code), "hex");
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      await client.query("UPDATE link_codes SET attempts = attempts + 1 WHERE id = $1", [linkAttemptId]);
      await client.query("COMMIT");
      throw new SourceError(400, "wrong_code");
    }

    const linkRef = `lnk_${randomBytes(18).toString("base64url")}`;
    await client.query("UPDATE link_codes SET used_at = now() WHERE id = $1", [linkAttemptId]);
    await client.query("INSERT INTO links (link_ref, subject_id) VALUES ($1, $2)", [linkRef, attempt.subject_id]);
    await client.query("COMMIT");
    return { linkRef, hint: maskIdentifier(attempt.external_id) };
  } catch (err) {
    // wrong_code has already committed its attempt count; rolling back an idle client is harmless.
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** The person unlinked: every later fetch with this reference is refused. */
export async function revokeLink(pool: pg.Pool, linkRef: string) {
  await pool.query("UPDATE links SET revoked_at = now() WHERE link_ref = $1 AND revoked_at IS NULL", [linkRef]);
}
