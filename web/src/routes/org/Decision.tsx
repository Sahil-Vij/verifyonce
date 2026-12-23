import { useEffect, useState } from "react";
import { Link as RouterLink, useParams } from "react-router";
import { ApiError } from "../../api.ts";
import { FACTS } from "../../fieldLabels.ts";
import { Card, ErrorNote } from "../../ui/Card.tsx";
import { useOrg } from "./OrgShell.tsx";

type Received = { factType: string; sourceId: string; data: Record<string, string>; receivedAt: string; deleteAfter: string };
type Decision = { outcome: "eligible" | "not_eligible" | "cannot_decide"; reasons: string[] };
type View = { consentId: string; received: Received[]; decision: Decision };

/** Fields that hold paise as a string. Formatted from BigInt so large amounts don't lose precision. */
const MONEY = new Set(["gross_annual_income", "current_balance", "avg_monthly_balance_6m", "amount"]);
const rupees = new Intl.NumberFormat("en-IN");
const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });

function formatValue(field: string, value: string): string {
  if (MONEY.has(field) && /^-?\d+$/.test(value)) {
    const paise = BigInt(value);
    const whole = paise / 100n;
    const rest = paise % 100n;
    return `₹${rupees.format(whole)}${rest === 0n ? "" : `.${String(rest < 0n ? -rest : rest).padStart(2, "0")}`}`;
  }
  return value;
}

const OUTCOME = {
  eligible: { title: "Eligible", tone: "border-ok/40 bg-ok/10 text-ok" },
  not_eligible: { title: "Not eligible", tone: "border-danger/40 bg-danger/10 text-danger" },
  cannot_decide: { title: "Can't decide yet", tone: "border-accent/40 bg-accent/10 text-accent" },
} as const;

/** What arrived under one consent, in the person's own words, and what the scheme's rule says about it. */
export function OrgDecision() {
  const { client, slug } = useOrg();
  const { consentId = "" } = useParams();
  const [view, setView] = useState<View | "none" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    client
      .api<View>(`/consents/${encodeURIComponent(consentId)}`)
      .then(setView)
      .catch((err) => (err instanceof ApiError && err.status === 404 ? setView("none") : setError("Couldn't load this consent.")));
  }, [client, consentId]);

  const back = (
    <RouterLink to={`/org/${slug}`} className="text-sm font-medium text-accent hover:underline">
      All requests
    </RouterLink>
  );

  if (error) return <Card title="Received data" aside={back}><ErrorNote>{error}</ErrorNote></Card>;
  if (view === null) return <p className="text-sm text-fog">Loading…</p>;
  if (view === "none") {
    return (
      <Card title="Received data" aside={back}>
        <p className="text-sm text-fog">Nothing has been fetched under this consent yet. Use Fetch data on the requests page first.</p>
      </Card>
    );
  }

  const outcome = OUTCOME[view.decision.outcome];
  return (
    <div className="grid gap-6">
      <section className={`rounded-xl border p-5 ${outcome.tone}`}>
        <p className="text-xs tracking-wide uppercase opacity-80">Housing scheme decision</p>
        <h2 className="font-condensed text-2xl font-semibold">{outcome.title}</h2>
        {view.decision.reasons.length > 0 && (
          <ul className="mt-2 list-disc pl-5 text-sm">
            {view.decision.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
      </section>

      <Card title="Received data" aside={back}>
        <div className="grid gap-5">
          {view.received.map((r) => {
            const fact = FACTS.find((f) => f.factType === r.factType);
            return (
              <div key={r.factType} className="grid gap-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-medium text-paper">{fact?.label ?? r.factType}</h3>
                  <span className="text-xs text-fog">
                    From {fact?.source ?? r.sourceId} · delete by {day.format(new Date(r.deleteAfter))}
                  </span>
                </div>
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 text-sm">
                  {Object.entries(r.data).map(([field, value]) => (
                    <div key={field} className="contents">
                      <dt className="text-fog">{fact?.fields.find((x) => x.name === field)?.label ?? field}</dt>
                      <dd className="text-right font-mono text-paper">{formatValue(field, String(value))}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
