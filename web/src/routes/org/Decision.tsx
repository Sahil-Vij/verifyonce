import { useEffect, useState } from "react";
import { Link as RouterLink, useParams } from "react-router";
import { ApiError } from "../../api.ts";
import { FACTS } from "../../fieldLabels.ts";
import { Card, ErrorNote } from "../../ui/Card.tsx";
import { useOrg } from "./OrgShell.tsx";

type Transactions = { rows: Array<Record<string, string>>; truncated: boolean };
type Received = { factType: string; sourceId: string; data: Record<string, string> | Transactions; receivedAt: string; deleteAfter: string };
type Loan = { amount: string; months: number; annualRate: number; emi: string; dti: number | null };
type Decision = { outcome: keyof typeof OUTCOME; reasons: string[]; loan?: Loan };
type View = { consentId: string; received: Received[]; declined: string[]; decision: Decision };

/** Fields that hold paise as a string. Formatted from BigInt so large amounts don't lose precision. */
const MONEY = new Set(["gross_annual_income", "current_balance", "avg_monthly_balance_6m", "amount"]);
const rupees = new Intl.NumberFormat("en-IN");
const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
/** For plain dates like 2026-11-28, which parse as UTC midnight and would slip a day west of it. */
const plainDay = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const DIRECTION: Record<string, string> = { CREDIT: "In", DEBIT: "Out" };

function money(value: string): string {
  const paise = BigInt(value);
  const whole = paise / 100n;
  const rest = paise % 100n;
  return `₹${rupees.format(whole)}${rest === 0n ? "" : `.${String(rest < 0n ? -rest : rest).padStart(2, "0")}`}`;
}

function formatValue(field: string, value: string): string {
  if (MONEY.has(field) && /^-?\d+$/.test(value)) return money(value);
  if (field === "date" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return plainDay.format(new Date(value));
  if (field === "type") return DIRECTION[value] ?? value;
  return value;
}

type Fields = ReadonlyArray<{ name: string; label: string }>;

/** Bank transactions, one per line, with only the columns the person shared. */
function TransactionTable({ data, fields }: { data: Transactions; fields: Fields }) {
  if (data.rows.length === 0) return <p className="text-sm text-fog">No transactions in the agreed dates.</p>;
  const columns = fields.filter((f) => f.name in data.rows[0]!);
  const align = (name: string) => (MONEY.has(name) ? "text-right" : "text-left");
  // Descriptions can wrap on a phone; a date or an amount split over two lines is hard to read.
  const wrap = (name: string) => (name === "narration" ? "" : "whitespace-nowrap");
  return (
    <div className="grid gap-2">
      <div className="max-h-80 overflow-auto" tabIndex={0} role="region" aria-label="Bank transactions">
        <table className="w-full text-xs sm:text-sm">
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.name} scope="col" className={`sticky top-0 bg-slate py-1 pr-2 align-bottom last:pr-0 sm:pr-4 font-normal text-fog ${align(c.name)}`}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row, i) => (
              <tr key={i}>
                {columns.map((c) => (
                  <td key={c.name} className={`py-1 pr-2 font-mono last:pr-0 sm:pr-4 text-paper ${align(c.name)} ${wrap(c.name)}`}>
                    {formatValue(c.name, String(row[c.name]))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.truncated && <p className="text-xs text-fog">Only the newest {data.rows.length} are shown. There were more in these dates.</p>}
    </div>
  );
}

const OK = "border-ok/40 bg-ok/10 text-ok";
const NO = "border-danger/40 bg-danger/10 text-danger";
const WAIT = "border-accent/40 bg-accent/10 text-accent";
const OUTCOME = {
  eligible: { title: "Eligible", tone: OK },
  not_eligible: { title: "Not eligible", tone: NO },
  approve: { title: "Approve", tone: OK },
  refer: { title: "Refer to an underwriter", tone: WAIT },
  decline: { title: "Decline", tone: NO },
  cannot_decide: { title: "Can't decide yet", tone: WAIT },
} as const;

const HEADING: Record<string, string> = { "housing-scheme": "Housing scheme decision", quicklend: "Loan decision" };

/** The loan the decision is about, so the outcome can be checked against the numbers. */
function LoanTerms({ loan }: { loan: Loan }) {
  return (
    <p className="mt-1 text-sm">
      {money(loan.amount)} over {loan.months} months at {Math.round(loan.annualRate * 100)}% a year is {money(loan.emi)} a month
      {loan.dti !== null && `, ${(loan.dti * 100).toFixed(1)}% of their income`}.
    </p>
  );
}

/** What arrived under one consent, in the person's own words, and what the organisation's rule says about it. */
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
        <p className="text-xs tracking-wide uppercase opacity-80">{HEADING[slug] ?? "Decision"}</p>
        <h2 className="font-condensed text-2xl font-semibold">{outcome.title}</h2>
        {view.decision.loan && <LoanTerms loan={view.decision.loan} />}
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
                {r.factType === "BANK_TRANSACTIONS" ? (
                  <TransactionTable data={r.data as Transactions} fields={fact?.fields ?? []} />
                ) : (
                  <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 text-sm">
                    {Object.entries(r.data).map(([field, value]) => (
                      <div key={field} className="contents">
                        <dt className="text-fog">{fact?.fields.find((x) => x.name === field)?.label ?? field}</dt>
                        <dd className="text-right font-mono text-paper">{formatValue(field, String(value))}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            );
          })}
          {view.declined.length > 0 && (
            <p className="text-sm text-fog">
              Not shared: {view.declined.map((d) => FACTS.find((f) => f.factType === d)?.label ?? d).join(", ")}. The person chose to keep this private.
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}
