import { useState, type FormEvent } from "react";
import { Link as RouterLink } from "react-router";
import { ApiError } from "../../api.ts";
import { FACTS, PURPOSE_TEXT, type FactType } from "../../fieldLabels.ts";
import { Button, inputClass } from "../../ui/Button.tsx";
import { Card, ErrorNote } from "../../ui/Card.tsx";
import { useOrg } from "./OrgShell.tsx";

type ItemDraft = { asked: boolean; required: boolean; fields: string[] };

const ask = (required: boolean, fields: string[]): ItemDraft => ({ asked: true, required, fields });

/** What each org usually needs, so the demo starts from a sensible request. Staff can change any of it. */
const PRESETS: Record<string, Partial<Record<FactType, ItemDraft>>> = {
  "housing-scheme": {
    INCOME: ask(true, ["assessment_year", "gross_annual_income"]),
    ADDRESS: ask(true, ["city", "state", "pincode"]),
    BANK_SUMMARY: ask(false, ["avg_monthly_balance_6m"]),
  },
  quicklend: {
    INCOME: ask(true, ["assessment_year", "gross_annual_income"]),
    BANK_SUMMARY: ask(false, ["current_balance", "avg_monthly_balance_6m"]),
    BANK_TRANSACTIONS: ask(false, ["date", "amount", "type"]),
  },
};

const messages: Record<string, string> = {
  unknown_person: "There's no one with that handle at verifyonce.",
  purpose_not_allowed: "This organisation isn't allowed to ask for that purpose.",
  no_required_item: "Mark at least one item as required.",
  unknown_field: "One of the fields isn't something a source can give.",
  invalid_fetches: "On-demand consents allow 1 to 10 fetches.",
  invalid_duration: "A consent can last 1 to 365 days.",
  invalid_data_life: "Data can be kept for 1 to 90 days.",
  invalid_data_range: "Pick a transaction date range of at most 12 months.",
  invalid_request: "Check the request: every item needs at least one field.",
};

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

function initialItems(slug: string): Record<FactType, ItemDraft> {
  const preset = PRESETS[slug] ?? {};
  return Object.fromEntries(
    FACTS.map((f) => [f.factType, preset[f.factType] ?? { asked: false, required: false, fields: f.fields.map((x) => x.name) }]),
  ) as Record<FactType, ItemDraft>;
}

export function NewRequest() {
  const { client, slug, about } = useOrg();
  const [handle, setHandle] = useState("");
  const [purposeCode, setPurposeCode] = useState(about.purposes[0] ?? "");
  const [items, setItems] = useState(() => initialItems(slug));
  const [fetchType, setFetchType] = useState<"ONETIME" | "ON_DEMAND">("ONETIME");
  const [maxFetches, setMaxFetches] = useState(3);
  const [durationDays, setDurationDays] = useState(30);
  const [dataLifeDays, setDataLifeDays] = useState(30);
  const [range, setRange] = useState(() => {
    const to = new Date();
    const from = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() - 6, to.getUTCDate()));
    return { from: isoDay(from), to: isoDay(to) };
  });
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const update = (factType: FactType, change: Partial<ItemDraft>) => setItems((all) => ({ ...all, [factType]: { ...all[factType], ...change } }));
  const toggleField = (factType: FactType, name: string, on: boolean) => {
    const order = FACTS.find((f) => f.factType === factType)!.fields.map((f) => f.name);
    const next = on ? [...items[factType].fields, name] : items[factType].fields.filter((f) => f !== name);
    update(factType, { fields: order.filter((f) => next.includes(f)) });
  };
  const wantsTransactions = items.BANK_TRANSACTIONS.asked;
  const asked = FACTS.filter((f) => items[f.factType].asked);
  const requiredCount = asked.filter((f) => items[f.factType].required).length;
  const summary =
    asked.length === 0
      ? "Pick at least one thing to ask for."
      : `Asking for ${asked.length} ${asked.length === 1 ? "item" : "items"}, ${requiredCount} required, ${fetchType === "ONETIME" ? "to fetch once" : `to fetch up to ${maxFetches} times`}.`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setSentTo(null);
    const body = {
      personHandle: handle.trim(),
      purposeCode,
      items: FACTS.filter((f) => items[f.factType].asked).map((f) => ({
        factType: f.factType,
        fields: items[f.factType].fields,
        required: items[f.factType].required,
      })),
      fetchType,
      maxFetches: fetchType === "ONETIME" ? 1 : maxFetches,
      durationDays,
      dataLifeDays,
      ...(wantsTransactions ? { dataRange: range } : {}),
    };
    try {
      await client.api("/requests", { method: "POST", body: JSON.stringify(body) });
      setSentTo(body.personHandle.replace(/@verifyonce$/i, ""));
    } catch (err) {
      setError(err instanceof ApiError ? (messages[err.code] ?? "Something went wrong.") : "Can't reach the server.");
    } finally {
      setBusy(false);
    }
  }

  const numberInput = (label: string, value: number, set: (n: number) => void, min: number, max: number) => (
    <label className="block text-sm text-fog">
      {label}
      <input className={`${inputClass} mt-1`} type="number" min={min} max={max} value={value} onChange={(e) => set(Number(e.target.value))} required />
    </label>
  );

  return (
    <form onSubmit={submit} className="grid gap-5">
      <Card title="Who and why">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm text-fog">
            Person's handle
            <span className="mt-1 flex items-center gap-2">
              <input className={inputClass} value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="priya" required />
              <span className="shrink-0 text-paper/70">@verifyonce</span>
            </span>
          </label>
          <label className="block text-sm text-fog">
            Purpose
            <select className={`${inputClass} mt-1`} value={purposeCode} onChange={(e) => setPurposeCode(e.target.value)}>
              {about.purposes.map((p) => (
                <option key={p} value={p}>
                  {PURPOSE_TEXT[p] ?? p}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Card>

      <Card title="What to ask for">
        <p className="mb-4 max-w-[65ch] text-sm text-fog">Ask only for what the decision needs. The person can't untick required items. They can untick optional ones, and you'll see those as declined.</p>
        <div className="grid gap-3">
          {FACTS.map((fact) => {
            const item = items[fact.factType];
            return (
              <fieldset key={fact.factType} className={`rounded-lg border px-4 pt-1 pb-4 transition-colors ${item.asked ? "border-accent/40 bg-ink/50" : "border-rule"}`}>
                <legend className={`px-1 font-medium ${item.asked ? "text-paper" : "text-fog"}`}>{fact.label}</legend>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex cursor-pointer items-center gap-3 text-sm text-fog has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent">
                    <input type="checkbox" className="peer sr-only" checked={item.asked} onChange={(e) => update(fact.factType, { asked: e.target.checked })} />
                    <span
                      aria-hidden="true"
                      className="relative h-5 w-9 rounded-full bg-rule transition-colors peer-checked:bg-accent after:absolute after:top-0.5 after:left-0.5 after:h-4 after:w-4 after:rounded-full after:bg-paper after:transition-transform peer-checked:after:translate-x-4"
                    />
                    <span className="text-paper">Ask for this</span>
                    <span>from the {fact.source}</span>
                  </label>
                  <div role="radiogroup" aria-label={`${fact.label}: required or optional`} className={`flex rounded-md bg-ink p-0.5 text-sm ${item.asked ? "" : "opacity-40"}`}>
                    {([true, false] as const).map((req) => (
                      <label
                        key={String(req)}
                        className="cursor-pointer rounded px-3 py-1 text-fog has-[:checked]:bg-raised has-[:checked]:text-paper has-[:disabled]:cursor-default has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent"
                      >
                        <input
                          type="radio"
                          className="sr-only"
                          name={`required-${fact.factType}`}
                          checked={item.required === req}
                          disabled={!item.asked}
                          onChange={() => update(fact.factType, { required: req })}
                        />
                        {req ? "Required" : "Optional"}
                      </label>
                    ))}
                  </div>
                </div>
                {item.asked && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {fact.fields.map((f) => (
                      <label
                        key={f.name}
                        className="cursor-pointer rounded-full border border-rule px-3 py-1 text-sm text-fog transition-colors has-[:checked]:border-accent/60 has-[:checked]:bg-accent/10 has-[:checked]:text-paper has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent"
                      >
                        <input
                          type="checkbox"
                          className="sr-only"
                          checked={item.fields.includes(f.name)}
                          onChange={(e) => toggleField(fact.factType, f.name, e.target.checked)}
                        />
                        {f.label}
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            );
          })}
        </div>
      </Card>

      <Card title="Terms">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm text-fog">
            How often you can fetch
            <select className={`${inputClass} mt-1`} value={fetchType} onChange={(e) => setFetchType(e.target.value as "ONETIME" | "ON_DEMAND")}>
              <option value="ONETIME">Once</option>
              <option value="ON_DEMAND">On demand</option>
            </select>
          </label>
          {fetchType === "ON_DEMAND" && numberInput("Most fetches", maxFetches, setMaxFetches, 1, 10)}
          {numberInput("Consent lasts (days)", durationDays, setDurationDays, 1, 365)}
          {numberInput("Delete the data within (days)", dataLifeDays, setDataLifeDays, 1, 90)}
          {wantsTransactions && (
            <>
              <label className="block text-sm text-fog">
                Transactions from
                <input className={`${inputClass} mt-1`} type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} required />
              </label>
              <label className="block text-sm text-fog">
                Transactions to
                <input className={`${inputClass} mt-1`} type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} required />
              </label>
            </>
          )}
        </div>
      </Card>

      {error && <ErrorNote>{error}</ErrorNote>}
      {sentTo && (
        <p role="status" className="rounded-md bg-ok/10 px-3 py-2 text-sm text-ok">
          Request sent to {sentTo}@verifyonce. It's in their inbox now.{" "}
          <RouterLink to={`/org/${slug}`} className="underline">
            See all requests
          </RouterLink>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" disabled={busy}>
          {busy ? "Sending…" : "Send request"}
        </Button>
        <p className="text-sm text-fog">{summary}</p>
      </div>
    </form>
  );
}
