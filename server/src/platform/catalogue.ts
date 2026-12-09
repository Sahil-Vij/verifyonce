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

export const FACT_TYPES = Object.keys(Object.assign({}, ...Object.values(CATALOGUE))) as FactType[];

/** Every field that some source can release for a fact type. */
export function fieldsFor(factType: string): readonly string[] {
  return Object.values(CATALOGUE).flatMap((types) => types[factType as FactType] ?? []);
}

/** The sources that can answer a fact type, in directory order. */
export function sourcesFor(factType: string): string[] {
  return Object.entries(CATALOGUE)
    .filter(([, types]) => factType in types)
    .map(([source]) => source);
}

/** Plain words for the consent screen. */
export const FACT_LABELS: Record<FactType, string> = {
  INCOME: "Income",
  ADDRESS: "Address",
  IDENTITY: "Identity",
  BANK_SUMMARY: "Bank account summary",
  BANK_TRANSACTIONS: "Bank transactions",
};

export const FIELD_LABELS: Record<string, string> = {
  assessment_year: "Assessment year",
  gross_annual_income: "Gross annual income",
  filing_status: "Whether the return was filed",
  verified_on: "Date the return was verified",
  line1: "Street address",
  city: "City",
  state: "State",
  pincode: "PIN code",
  since: "Living there since",
  name: "Full name",
  date_of_birth: "Date of birth",
  id_last4: "Last 4 digits of the ID",
  account_type: "Account type",
  current_balance: "Current balance",
  avg_monthly_balance_6m: "Average monthly balance (6 months)",
  date: "Date",
  amount: "Amount",
  type: "Money in or out",
  narration: "Description",
};
