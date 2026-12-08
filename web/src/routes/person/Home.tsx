import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router";
import { personApi, type Link } from "../../api.ts";
import { Card, ErrorNote } from "../../ui/Card.tsx";
import { Simulated } from "../../ui/Simulated.tsx";

export function Home() {
  const [links, setLinks] = useState<Link[] | null>(null);
  const [pending, setPending] = useState(0);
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
    // Requests arrive in a later step of the flow; until the route exists this quietly shows none.
    personApi
      .api<{ requests: unknown[] }>("/requests?status=pending")
      .then((r) => setPending(r.requests.length))
      .catch(() => setPending(0));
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
          pending > 0 ? (
            <span className="rounded-full bg-accent px-2.5 py-0.5 text-sm font-semibold text-ink">{pending} pending</span>
          ) : null
        }
      >
        <p className="text-sm text-fog">
          {pending > 0 ? "Organisations are waiting for your answer." : "No pending requests. When an organisation asks for something, it shows up here."}
        </p>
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
                  <p className="font-medium text-paper">{link.sourceName}</p>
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
