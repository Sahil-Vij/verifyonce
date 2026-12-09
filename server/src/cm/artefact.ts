import type { ConsentArtefact } from "../platform/artefact.ts";
import { sourcesFor, type FactType } from "../platform/catalogue.ts";
import { PURPOSES, type PurposeCode } from "./purposes.ts";
import type { RequestItem } from "./validate-request.ts";

const DAY_MS = 86_400_000;

export type StoredRequest = {
  id: string;
  org_id: string;
  person_id: bigint;
  purpose_code: PurposeCode;
  items: RequestItem[];
  fetch_type: "ONETIME" | "ON_DEMAND";
  max_fetches: number;
  duration_days: number;
  data_life_days: number;
  data_range: { from: string; to: string } | null;
};

export type Choice = { itemIndex: number; linkId?: string; include: boolean };
export type LiveLink = { id: string; source_id: string; link_ref: string };
export type ChoiceError = { error: "invalid_request" | "required_item_excluded" | "missing_link" | "invalid_link"; detail: string };

/** Reads the person's choices: which items they keep, and which of their links answers each. */
export function parseChoices(raw: unknown, itemCount: number): Choice[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > itemCount) return null;
  const seen = new Set<number>();
  const choices: Choice[] = [];
  for (const c of raw as Array<Record<string, unknown>>) {
    const { itemIndex, linkId, include } = c ?? {};
    if (!Number.isInteger(itemIndex) || (itemIndex as number) < 0 || (itemIndex as number) >= itemCount) return null;
    if (seen.has(itemIndex as number) || typeof include !== "boolean") return null;
    if (linkId !== undefined && typeof linkId !== "string") return null;
    seen.add(itemIndex as number);
    choices.push({ itemIndex: itemIndex as number, include, ...(linkId === undefined ? {} : { linkId }) });
  }
  return choices;
}

/**
 * Builds the artefact from the request as asked and the person's choices. Required items stay in
 * and need a live link. An optional item is kept unless unticked, and drops out when nothing is linked.
 */
export function buildArtefact(
  request: StoredRequest,
  choices: Choice[],
  links: LiveLink[],
  ids: { consentId: string; customerId: string },
  now: number,
): ConsentArtefact | ChoiceError {
  const items: ConsentArtefact["items"] = [];
  const declinedItems: ConsentArtefact["declinedItems"] = [];

  for (const [index, item] of request.items.entries()) {
    const choice = choices.find((c) => c.itemIndex === index);
    const canAnswer = sourcesFor(item.factType);
    let link: LiveLink | undefined;
    if (choice?.linkId !== undefined) {
      link = links.find((l) => l.id === choice.linkId && canAnswer.includes(l.source_id));
      if (!link) return { error: "invalid_link", detail: `link ${choice.linkId} can't answer ${item.factType}` };
    } else {
      link = links.find((l) => canAnswer.includes(l.source_id));
    }

    if (item.required) {
      if (choice?.include === false) return { error: "required_item_excluded", detail: `${item.factType} is required` };
      if (!link) return { error: "missing_link", detail: `link a source for ${item.factType} first` };
    } else if (choice?.include === false || !link) {
      declinedItems.push({ factType: item.factType as FactType });
      continue;
    }
    items.push({ source: link.source_id, linkRef: link.link_ref, factType: item.factType as FactType, fields: item.fields, required: item.required });
  }

  const start = new Date(now);
  return {
    ver: "1.0",
    consentId: ids.consentId,
    createdAt: start.toISOString(),
    consentStart: start.toISOString(),
    consentExpiry: new Date(now + request.duration_days * DAY_MS).toISOString(),
    dataConsumer: { id: request.org_id },
    customer: { id: ids.customerId },
    purpose: { code: request.purpose_code, text: PURPOSES[request.purpose_code] },
    fetchType: request.fetch_type,
    maxFetches: request.max_fetches,
    dataLife: { unit: "DAY", value: request.data_life_days },
    items,
    declinedItems,
    dataRange: request.data_range,
  };
}
