import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router";
import { FACTS, PURPOSE_TEXT } from "../../fieldLabels.ts";
import { Card, ErrorNote } from "../../ui/Card.tsx";
import { useOrg } from "./OrgShell.tsx";

type SentRequest = {
  requestId: string;
  personHandle: string;
  purposeCode: string;
  items: Array<{ factType: string; required: boolean }>;
  status: string;
  createdAt: string;
};

const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const factLabel = (t: string) => FACTS.find((f) => f.factType === t)?.label ?? t;

/** What this org has asked for. Answers show up here once notifications arrive (a later step). */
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
            <li key={r.requestId} className="grid gap-1 py-3">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium text-paper">{r.personHandle}@verifyonce</p>
                <span className="text-xs tracking-wide text-fog uppercase">{r.status.toLowerCase()}</span>
              </div>
              <p className="text-sm text-fog">
                {PURPOSE_TEXT[r.purposeCode] ?? r.purposeCode} · {dateFmt.format(new Date(r.createdAt))}
              </p>
              <p className="text-sm text-paper/80">
                {r.items.map((i) => `${factLabel(i.factType)}${i.required ? "" : " (optional)"}`).join(", ")}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
