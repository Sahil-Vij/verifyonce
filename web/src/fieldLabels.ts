// What an organisation can ask for, in plain words. Mirrors the server's catalogue
// (server/src/platform/catalogue.ts); the server checks every field name, so a drift shows up as
// an "unknown field" error, not as data released by mistake.

export type FactType = "INCOME" | "ADDRESS" | "IDENTITY" | "BANK_SUMMARY" | "BANK_TRANSACTIONS";

export const FACTS: ReadonlyArray<{ factType: FactType; label: string; source: string; fields: ReadonlyArray<{ name: string; label: string }> }> = [
  {
    factType: "INCOME",
    label: "Income",
    source: "Income Tax Department",
    fields: [
      { name: "assessment_year", label: "Assessment year" },
      { name: "gross_annual_income", label: "Gross annual income" },
      { name: "filing_status", label: "Whether the return was filed" },
      { name: "verified_on", label: "Date the return was verified" },
    ],
  },
  {
    factType: "ADDRESS",
    label: "Address",
    source: "Address Registry",
    fields: [
      { name: "line1", label: "Street address" },
      { name: "city", label: "City" },
      { name: "state", label: "State" },
      { name: "pincode", label: "PIN code" },
      { name: "since", label: "Living there since" },
    ],
  },
  {
    factType: "IDENTITY",
    label: "Identity",
    source: "Address Registry",
    fields: [
      { name: "name", label: "Full name" },
      { name: "date_of_birth", label: "Date of birth" },
      { name: "id_last4", label: "Last 4 digits of the ID" },
    ],
  },
  {
    factType: "BANK_SUMMARY",
    label: "Bank account summary",
    source: "Bank",
    fields: [
      { name: "account_type", label: "Account type" },
      { name: "current_balance", label: "Current balance" },
      { name: "avg_monthly_balance_6m", label: "Average monthly balance (6 months)" },
    ],
  },
  {
    factType: "BANK_TRANSACTIONS",
    label: "Bank transactions",
    source: "Bank",
    fields: [
      { name: "date", label: "Date" },
      { name: "amount", label: "Amount" },
      { name: "type", label: "Money in or out" },
      { name: "narration", label: "Description" },
    ],
  },
];

export const PURPOSE_TEXT: Record<string, string> = {
  BENEFIT_ELIGIBILITY: "Check eligibility for a government scheme",
  LOAN_UNDERWRITING: "Assess a loan application",
};
