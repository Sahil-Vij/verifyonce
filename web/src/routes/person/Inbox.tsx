import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router";
import { personApi, type RequestSummary } from "../../api.ts";
import { Card, ErrorNote } from "../../ui/Card.tsx";

const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" });

export const STATUS_LOOK = {
  PENDING: { text: "Waiting for you", className: "bg-accent text-ink" },
  APPROVED: { text: "Approved", className: "bg-ok/15 text-ok" },
  REJECTED: { text: "Rejected", className: "bg-raised text-fog" },
} as const;

export function RequestRow({ r }: { r: RequestSummary }) {
  const look = STATUS_LOOK[r.status];
  return (
    <RouterLink to={`/app/requests/${r.id}`} className="-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-3 hover:bg-raised/50">
      <div className="min-w-0">
        <p className="font-medium text-paper">{r.orgName.replace(/ \(simulated\)$/, "")}</p>
        <p className="truncate text-sm text-fog">
          {r.purpose.text}, asked {dateFmt.format(new Date(r.createdAt))}
        </p>
      </div>
      <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${look.className}`}>{look.text}</span>
    </RouterLink>
  );
}

export function Inbox() {
  const [requests, setRequests] = useState<RequestSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    personApi
      .api<{ requests: RequestSummary[] }>("/requests?status=all")
      .then((r) => setRequests(r.requests))
      .catch(() => setError("Couldn't load your requests."));
  }, []);

  return (
    <Card title="Requests">
      {error && <ErrorNote>{error}</ErrorNote>}
      {requests === null ? (
        !error && <p className="text-sm text-fog">Loading…</p>
      ) : requests.length === 0 ? (
        <p className="text-sm text-fog">No requests yet. When an organisation asks you for something, it shows up here for you to answer.</p>
      ) : (
        <ul className="divide-y divide-rule">
          {requests.map((r) => (
            <li key={r.id}>
              <RequestRow r={r} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
