import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router";
import { personApi, type Link, type RequestSummary } from "../../api.ts";
import { RequestRow } from "./Inbox.tsx";
import { Card, ErrorNote } from "../../ui/Card.tsx";
import { Simulated } from "../../ui/Simulated.tsx";

export function Home() {
  const [links, setLinks] = useState<Link[] | null>(null);
  const [pending, setPending] = useState<RequestSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setLinks((await personApi.api<{ links: Link[] }>("/links")).links);
    } catch {
      setError("Couldn't load your linked sources.");
    }
  }

  useEffect(() => {
    void load();
    personApi
      .api<{ requests: RequestSummary[] }>("/requests?status=pending")
      .then((r) => setPending(r.requests))
      .catch(() => setPending([]));
  }, []);

  async function unlink(link: Link) {
    try {
      await personApi.api(`/links/${link.id}`, { method: "DELETE" });
      await load();
    } catch {
      setError(`Couldn't unlink ${link.sourceName}. Try again.`);
    }
  }

  return (
    <div className="grid gap-5">
      <Card
        title="Requests"
        aside={
          <div className="flex items-center gap-3">
            {pending.length > 0 && <span className="rounded-full bg-accent px-2.5 py-0.5 text-sm font-semibold text-ink">{pending.length} pending</span>}
            <RouterLink to="/app/requests" className="text-sm font-medium text-accent hover:underline">
              See all
            </RouterLink>
          </div>
        }
      >
        {pending.length > 0 ? (
          <ul className="divide-y divide-rule">
            {pending.slice(0, 3).map((r) => (
              <li key={r.id}>
                <RequestRow r={r} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-fog">Nothing waiting. When an organisation asks you for something, it shows up here.</p>
        )}
      </Card>

      <Card
        title="My consents"
        aside={
          <RouterLink to="/app/consents" className="text-sm font-medium text-accent hover:underline">
            See all
          </RouterLink>
        }
      >
        <p className="text-sm text-fog">See who can use your data, stop them, and check what they've already received.</p>
      </Card>

      <Card
        title="Linked sources"
        aside={
          <RouterLink to="/app/link" className="text-sm font-medium text-accent hover:underline">
            Link a source
          </RouterLink>
        }
      >
        {error && <div className="mb-3"><ErrorNote>{error}</ErrorNote></div>}
        {links === null ? (
          <p className="text-sm text-fog">Loading…</p>
        ) : links.length === 0 ? (
          <p className="text-sm text-fog">No sources linked yet. Link one to start sharing verified facts.</p>
        ) : (
          <ul className="divide-y divide-rule">
            {links.map((link) => (
              <li key={link.id} className="flex items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-medium text-paper">{link.sourceName.replace(/ \(simulated\)$/, "")}</p>
                  <p className="font-mono text-sm text-fog">{link.hint}</p>
                </div>
                <div className="flex items-center gap-3">
                  <Simulated />
                  <button onClick={() => void unlink(link)} className="text-sm text-fog hover:text-danger">
                    Unlink
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
