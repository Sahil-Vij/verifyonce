import type pg from "pg";
import { hashPassword } from "../platform/auth/password.ts";
import type { Participant } from "../platform/directory.ts";

/** Demo credentials, printed on each org's sign-in page. */
export const DEMO_STAFF_PASSWORD = "demo-password-1";
export const DEMO_STAFF: Record<string, { email: string; name: string }> = {
  "org:housing-scheme": { email: "staff@housing.example", name: "Housing scheme officer" },
  "org:quicklend": { email: "staff@quicklend.example", name: "QuickLend underwriter" },
};

/** Creates the org's demo staff account if it isn't there yet. */
export async function seedStaff(pool: pg.Pool, org: Participant): Promise<void> {
  const staff = DEMO_STAFF[org.id];
  if (!staff) return;
  const existing = await pool.query("SELECT 1 FROM staff WHERE email = $1", [staff.email]);
  if (existing.rowCount) return;
  await pool.query(
    "INSERT INTO staff (email, name, password_hash) VALUES ($1, $2, $3) ON CONFLICT (lower(email)) DO NOTHING",
    [staff.email, staff.name, await hashPassword(DEMO_STAFF_PASSWORD)],
  );
}
