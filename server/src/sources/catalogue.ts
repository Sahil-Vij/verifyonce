/** What each source can release: its fact types (AA calls them FI types) and their fields. */
export type FactType = "INCOME" | "ADDRESS" | "IDENTITY" | "BANK_SUMMARY" | "BANK_TRANSACTIONS";

export const CATALOGUE: Record<string, Partial<Record<FactType, readonly string[]>>> = {
  "src:income-tax": {
    INCOME: ["assessment_year", "gross_annual_income", "filing_status", "verified_on"],
  },
  "src:address-registry": {
    ADDRESS: ["line1", "city", "state", "pincode", "since"],
    IDENTITY: ["name", "date_of_birth", "id_last4"],
  },
  "src:bank": {
    BANK_SUMMARY: ["account_type", "current_balance", "avg_monthly_balance_6m"],
    // Released as a list of rows within the consent's date range.
    BANK_TRANSACTIONS: ["date", "amount", "type", "narration"],
  },
};
