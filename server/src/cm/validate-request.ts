import { fieldsFor, type FactType } from "../platform/catalogue.ts";
import type { Participant } from "../platform/directory.ts";
import { isPurpose, type PurposeCode } from "./purposes.ts";

export type RequestItem = { factType: FactType; fields: string[]; required: boolean };
export type DataRange = { from: string; to: string };

export type ConsentRequestInput = {
  personHandle: string;
  purposeCode: PurposeCode;
  items: RequestItem[];
  fetchType: "ONETIME" | "ON_DEMAND";
  maxFetches: number;
  durationDays: number;
  dataLifeDays: number;
  dataRange: DataRange | null;
};

export type Invalid = { status: number; error: string; detail: string };

const MAX_ITEMS = 5;
const MAX_RANGE_MONTHS = 12;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const isInt = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** "priya", "Priya" and "priya@verifyonce" all name the same person. */
export function normaliseHandle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const handle = raw.trim().toLowerCase().replace(/@verifyonce$/, "");
  return /^[a-z0-9.]{3,30}$/.test(handle) ? handle : null;
}

function parseDay(value: unknown): Date | null {
  if (typeof value !== "string" || !DATE.test(value)) return null;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value) ? day : null;
}

/**
 * Checks a consent request from an organisation. Field names must exist in the catalogue, a request
 * needs at least one required item, and limits on fetches, duration, retention and date range apply.
 * Does not look the person up: that needs the database.
 */
export function validateConsentRequest(body: unknown, org: Participant): { value: ConsentRequestInput } | Invalid {
  const bad = (error: string, detail: string, status = 400): Invalid => ({ status, error, detail });
  const b = (body ?? {}) as Record<string, unknown>;

  if (!isPurpose(b.purposeCode) || !(org.purposes ?? []).includes(b.purposeCode)) {
    return bad("purpose_not_allowed", `${org.id} may not ask for purpose ${String(b.purposeCode)}`, 403);
  }
  const personHandle = normaliseHandle(b.personHandle);
  if (!personHandle) return bad("invalid_request", "personHandle must be a verifyonce handle");

  if (!Array.isArray(b.items) || b.items.length > MAX_ITEMS) return bad("invalid_request", `items must be a list of at most ${MAX_ITEMS}`);
  const items: RequestItem[] = [];
  for (const raw of b.items as Array<Record<string, unknown>>) {
    const { factType, fields, required } = raw ?? {};
    if (typeof factType !== "string" || !Array.isArray(fields) || typeof required !== "boolean") {
      return bad("invalid_request", "each item needs factType, fields and required");
    }
    const known = fieldsFor(factType);
    if (known.length === 0) return bad("unknown_field", `no source releases ${factType}`);
    if (fields.length === 0) return bad("invalid_request", `${factType} asks for no fields`);
    if (new Set(fields).size !== fields.length) return bad("invalid_request", `${factType} lists a field twice`);
    const unknown = fields.find((f) => typeof f !== "string" || !known.includes(f));
    if (unknown !== undefined) return bad("unknown_field", `${factType} has no field ${String(unknown)}`);
    if (items.some((i) => i.factType === factType)) return bad("invalid_request", `${factType} appears twice`);
    items.push({ factType: factType as FactType, fields: fields as string[], required });
  }
  if (!items.some((i) => i.required)) return bad("no_required_item", "at least one item must be required");

  const { fetchType, maxFetches } = b;
  if (fetchType === "ONETIME") {
    if (maxFetches !== 1) return bad("invalid_fetches", "a one-time consent allows exactly 1 fetch");
  } else if (fetchType === "ON_DEMAND") {
    if (!isInt(maxFetches, 1, 10)) return bad("invalid_fetches", "an on-demand consent allows 1 to 10 fetches");
  } else {
    return bad("invalid_fetches", "fetchType must be ONETIME or ON_DEMAND");
  }
  if (!isInt(b.durationDays, 1, 365)) return bad("invalid_duration", "durationDays must be a whole number from 1 to 365");
  if (!isInt(b.dataLifeDays, 1, 90)) return bad("invalid_data_life", "dataLifeDays must be a whole number from 1 to 90");

  const wantsTransactions = items.some((i) => i.factType === "BANK_TRANSACTIONS");
  let dataRange: DataRange | null = null;
  if (b.dataRange != null || wantsTransactions) {
    if (!wantsTransactions) return bad("invalid_data_range", "dataRange is only for BANK_TRANSACTIONS");
    const range = (b.dataRange ?? {}) as Record<string, unknown>;
    const from = parseDay(range.from);
    const to = parseDay(range.to);
    if (!from || !to) return bad("invalid_data_range", "BANK_TRANSACTIONS needs dataRange { from, to } as YYYY-MM-DD");
    if (to < from) return bad("invalid_data_range", "dataRange.to is before dataRange.from");
    const limit = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + MAX_RANGE_MONTHS, from.getUTCDate()));
    if (to > limit) return bad("invalid_data_range", `dataRange may span at most ${MAX_RANGE_MONTHS} months`);
    dataRange = { from: range.from as string, to: range.to as string };
  }

  return {
    value: {
      personHandle,
      purposeCode: b.purposeCode,
      items,
      fetchType,
      maxFetches: maxFetches as number,
      durationDays: b.durationDays,
      dataLifeDays: b.dataLifeDays,
      dataRange,
    },
  };
}
