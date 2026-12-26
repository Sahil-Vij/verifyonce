import type { FactType } from "../platform/catalogue.ts";
import type { Facts } from "./received.ts";

/** The one loan the demo lender offers: ₹1,00,000 over 12 months at 18% a year. Money is in paise. */
const AMOUNT = 10_000_000;
const MONTHS = 12;
const ANNUAL_RATE = 0.18;
const monthlyRate = ANNUAL_RATE / 12;
const EMI = Math.round((AMOUNT * monthlyRate) / (1 - (1 + monthlyRate) ** -MONTHS));

const APPROVE_UP_TO = 0.4;
const DECLINE_OVER = 0.6;
/** ₹10,000 in paise. */
const MIN_BALANCE = 1_000_000n;

export type LoanDecision = {
  outcome: "approve" | "refer" | "decline" | "cannot_decide";
  reasons: string[];
  /** dti is the share of monthly income the repayments would take, or null when there's no income to compare with. */
  loan: { amount: string; months: number; annualRate: number; emi: string; dti: number | null };
};

/**
 * Income decides first: too little of it is a decline whatever the balance. After that anything short of
 * a clear yes goes to a person, including someone who chose not to share their balance.
 */
export function decideLoan(facts: Facts, declined: readonly FactType[] = []): LoanDecision {
  const result = (outcome: LoanDecision["outcome"], reasons: string[], dti: number | null = null): LoanDecision => ({
    outcome,
    reasons,
    loan: {
      amount: String(AMOUNT),
      months: MONTHS,
      annualRate: ANNUAL_RATE,
      emi: String(EMI),
      dti: dti === null ? null : Math.round(dti * 1000) / 1000,
    },
  });

  const rawIncome = facts.INCOME?.gross_annual_income;
  if (typeof rawIncome !== "string" || !/^\d+$/.test(rawIncome)) {
    return result("cannot_decide", [facts.INCOME ? "Income could not be read" : "Income not received"]);
  }
  const income = Number(rawIncome);
  if (income === 0) return result("decline", ["No income to repay from"]);

  const dti = (EMI * 12) / income;
  const share = `Repayments would take ${(dti * 100).toFixed(1)}% of monthly income`;
  if (dti > DECLINE_OVER) return result("decline", [share], dti);

  const reasons: string[] = [];
  if (dti > APPROVE_UP_TO) reasons.push(share);
  const balance = balanceProblem(facts, declined);
  if (balance) reasons.push(balance);
  return result(reasons.length ? "refer" : "approve", reasons, dti);
}

function balanceProblem(facts: Facts, declined: readonly FactType[]): string | null {
  if (!facts.BANK_SUMMARY) return declined.includes("BANK_SUMMARY") ? "Balance not shared" : "Balance not received";
  const raw = facts.BANK_SUMMARY.avg_monthly_balance_6m;
  // An overdrawn account averages below zero.
  if (typeof raw !== "string" || !/^-?\d+$/.test(raw)) return "Balance could not be read";
  return BigInt(raw) < MIN_BALANCE ? "Average balance below ₹10,000" : null;
}
