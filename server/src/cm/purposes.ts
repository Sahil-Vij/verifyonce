/** The fixed list of reasons an organisation may give. The directory says which org may use which. */
export const PURPOSES = {
  BENEFIT_ELIGIBILITY: "Check eligibility for a government scheme",
  LOAN_UNDERWRITING: "Assess a loan application",
} as const;

export type PurposeCode = keyof typeof PURPOSES;

export const isPurpose = (code: unknown): code is PurposeCode => typeof code === "string" && Object.hasOwn(PURPOSES, code);
