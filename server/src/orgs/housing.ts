import type { Facts } from "./received.ts";

/** ₹3,00,000 in paise. Income arrives in paise as a string, so compare as BigInt. */
const INCOME_LIMIT = 30_000_000n;
const STATE = "Maharashtra";

export type HousingDecision = { outcome: "eligible" | "not_eligible" | "cannot_decide"; reasons: string[] };

/**
 * The scheme's rule: income at or under ₹3,00,000 and living in Maharashtra. If anything it needs is
 * missing or unreadable it says so instead of deciding, so a person is never turned down by a gap.
 */
export function decideHousing(facts: Facts): HousingDecision {
  const missing: string[] = [];
  const rawIncome = facts.INCOME?.gross_annual_income;
  const state = facts.ADDRESS?.state;
  if (typeof rawIncome !== "string" || !/^\d+$/.test(rawIncome)) missing.push(facts.INCOME ? "Income could not be read" : "Income not received");
  if (typeof state !== "string" || !state) missing.push(facts.ADDRESS ? "State could not be read" : "Address not received");
  if (missing.length) return { outcome: "cannot_decide", reasons: missing };

  const reasons: string[] = [];
  if (BigInt(rawIncome as string) > INCOME_LIMIT) reasons.push("Income above ₹3,00,000");
  if ((state as string).trim().toLowerCase() !== STATE.toLowerCase()) reasons.push(`Lives outside ${STATE}`);
  return { outcome: reasons.length ? "not_eligible" : "eligible", reasons };
}
