import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router";
import { ApiError } from "../../api.ts";
import { FACTS, PURPOSE_TEXT } from "../../fieldLabels.ts";
import { Button } from "../../ui/Button.tsx";
import { Card, ErrorNote } from "../../ui/Card.tsx";
import { useOrg } from "./OrgShell.tsx";

type SentRequest = {
  requestId: string;
  personHandle: string;
  purposeCode: string;
  items: Array<{ factType: string; required: boolean }>;
  status: string;
  consentId: string | null;
  createdAt: string;
};

type FetchResult = {
  received: string[];
  failed: Array<{ factType: string; error: string }>;
  declined: string[];
};

const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const factLabel = (t: string) => FACTS.find((f) => f.factType === t)?.label ?? t;
const list = (types: string[]) => types.map(factLabel).join(", ");

const STATUS: Record<string, { text: string; tone: string }> = {
  PENDING: { text: "Waiting for an answer", tone: "text-fog" },
  APPROVED: { text: "Approved", tone: "text-ok" },
  REJECTED: { text: "Declined", tone: "text-danger" },
  REVOKED: { text: "Withdrawn", tone: "text-danger" },
  EXPIRED: { text: "Expired", tone: "text-fog" },
};

const FETCH_ERRORS: Record<string, string> = {
  consent_exhausted: "This consent has already been fetched as many times as the person allowed.",
  consent_revoked: "The person has withdrawn this consent.",
  consent_expired: "This consent has expired.",
  consent_manager_unavailable: "The consent manager didn't answer. Try again in a moment.",
};

/** What this org has asked for, how each person answered, and a way to collect what they approved. */
export function OrgRequests() {
  const { client, slug } = useOrg();
  const [requests, setRequests] = useState<SentRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    client
      .api<{ requests: SentRequest[] }>("/requests")
      .then((r) => setRequests(r.requests))
      .catch(() => setError("Couldn't load requests."));
  }, [client]);

  return (
    <Card
      title="Requests sent"
      aside={
        <RouterLink to={`/org/${slug}/new`} className="text-sm font-medium text-accent hover:underline">
          New request
        </RouterLink>
      }
    >
      {error && <ErrorNote>{error}</ErrorNote>}
      {requests === null ? (
        !error && <p className="text-sm text-fog">Loading…</p>
      ) : requests.length === 0 ? (
        <p className="text-sm text-fog">No requests yet. Ask a person for what you need with a new request.</p>
      ) : (
        <ul className="divide-y divide-rule">
          {requests.map((r) => (
            <RequestRow key={r.requestId} request={r} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function RequestRow({ request: r }: { request: SentRequest }) {
  const { client, slug } = useOrg();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FetchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const status = STATUS[r.status] ?? { text: r.status.toLowerCase(), tone: "text-fog" };

  async function fetchData(consentId: string) {
    setBusy(true);
    setError(null);
    try {
      setResult(await client.api<FetchResult>(`/consents/${encodeURIComponent(consentId)}/fetch`, { method: "POST" }));
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "";
      setError(FETCH_ERRORS[code] ?? "Couldn't fetch the data. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const seeData = r.consentId && (
    <RouterLink to={`/org/${slug}/consents/${encodeURIComponent(r.consentId)}`} className="justify-self-start text-sm font-medium text-accent hover:underline">
      See the data and decision
    </RouterLink>
  );

  return (
    <li className="grid gap-1 py-3">
      <div className="flex items-center justify-between gap-3">
        <p className="font-medium text-paper">{r.personHandle}@verifyonce</p>
        <span className={`text-xs tracking-wide uppercase ${status.tone}`}>{status.text}</span>
      </div>
      <p className="text-sm text-fog">
        {PURPOSE_TEXT[r.purposeCode] ?? r.purposeCode} · {dateFmt.format(new Date(r.createdAt))}
      </p>
      <p className="text-sm text-paper/80">
        {r.items.map((i) => `${factLabel(i.factType)}${i.required ? "" : " (optional)"}`).join(", ")}
      </p>
      {r.status === "APPROVED" && r.consentId && (
        <div className="mt-2 grid gap-2">
          {result ? (
            <p className="text-sm text-ok">
              Received {list(result.received)}.
              {result.declined.length > 0 && <span className="text-fog"> Not shared: {list(result.declined)}.</span>}
              {result.failed.length > 0 && <span className="text-danger"> Didn't arrive: {list(result.failed.map((f) => f.factType))}.</span>}
            </p>
          ) : (
            <Button variant="quiet" className="justify-self-start py-1.5 text-sm" disabled={busy} onClick={() => void fetchData(r.consentId!)}>
              {busy ? "Fetching…" : "Fetch data"}
            </Button>
          )}
          {error && <ErrorNote>{error}</ErrorNote>}
          {/* A used-up consent may still have data from earlier. */}
          {(result || error) && seeData}
        </div>
      )}
      {/* Nothing more can be fetched, but the org may still hold what it received earlier. */}
      {(r.status === "REVOKED" || r.status === "EXPIRED") && seeData}
    </li>
  );
}
