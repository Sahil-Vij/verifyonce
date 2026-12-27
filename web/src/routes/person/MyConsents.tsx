import { AnimatePresence, LayoutGroup } from "motion/react";
import * as m from "motion/react-m";
import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router";
import { personApi, type Consent } from "../../api.ts";
import { Button } from "../../ui/Button.tsx";
import { Card, ErrorNote } from "../../ui/Card.tsx";
import { useMotionReady } from "../../ui/Motion.tsx";

const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const day = (iso: string) => dateFmt.format(new Date(iso));
const plainOrg = (name: string) => name.replace(/ \(simulated\)$/, "");

/** What the org already holds, which revoking doesn't undo. */
function receivedText(c: Consent): string {
  const org = plainOrg(c.orgName);
  if (!c.lastReceivedAt || !c.deleteBy) return c.status === "ACTIVE" ? `${org} hasn't received anything yet.` : `${org} never received any data.`;
  const deadline = Date.parse(c.deleteBy) > Date.now() ? "They must delete it by" : "They had to delete it by";
  return `${org} received your data on ${day(c.lastReceivedAt)}. ${deadline} ${day(c.deleteBy)}.`;
}

function endedText(c: Consent): string {
  if (c.status === "REVOKED") return c.revokedAt ? `You revoked this on ${day(c.revokedAt)}` : "You revoked this";
  if (c.status === "EXPIRED") return `Expired on ${day(c.expiresAt)}`;
  return "Finished";
}

function ConsentCard({ c, onRevoke }: { c: Consent; onRevoke?: () => Promise<void> }) {
  const motionReady = useMotionReady();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const org = plainOrg(c.orgName);

  async function revoke() {
    setBusy(true);
    setError(false);
    try {
      await onRevoke!();
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  return (
    // Same layoutId in both lists, so a revoked consent slides from Active to Past.
    <m.li layout="position" layoutId={c.id} aria-label={org} className="grid gap-2 py-4 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium text-paper">{org}</p>
          <p className="text-sm text-fog">{c.purpose.text}</p>
        </div>
        {onRevoke && !asking && (
          <button onClick={() => setAsking(true)} aria-label={`Revoke ${org}`} className="shrink-0 text-sm font-medium text-danger hover:underline">
            Revoke
          </button>
        )}
      </div>
      <ul className="flex flex-wrap gap-1.5">
        {c.items.map((item) => (
          <li key={item.factType} title={item.fields.map((f) => f.label).join(", ")} className="rounded-md bg-raised px-2 py-0.5 text-sm text-paper">
            {item.label}
          </li>
        ))}
        {c.declinedItems.map((item) => (
          <li key={item.factType} className="rounded-md border border-rule px-2 py-0.5 text-sm text-fog">
            {item.label}: not shared
          </li>
        ))}
      </ul>
      <p className="text-sm text-fog">
        {onRevoke ? `Until ${day(c.expiresAt)}` : endedText(c)}. Fetched {c.fetchCount} of {c.maxFetches} {c.maxFetches === 1 ? "time" : "times"}.
      </p>
      <p className="text-sm text-paper">{receivedText(c)}</p>
      <AnimatePresence initial={false}>
        {asking && (
          <m.div
            key="confirm"
            initial={motionReady ? { height: 0, opacity: 0 } : false}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="grid gap-3 rounded-lg border border-rule bg-ink/40 p-4">
              <p className="text-sm text-paper">
                {org} won't be able to use this consent to get your data again. {c.lastReceivedAt ? "This doesn't take back what they already have." : ""}
              </p>
              {error && <ErrorNote>Couldn't revoke this. Try again.</ErrorNote>}
              <div className="flex gap-3">
                <Button onClick={() => void revoke()} disabled={busy}>
                  {busy ? "Revoking…" : "Yes, revoke"}
                </Button>
                <Button variant="quiet" onClick={() => setAsking(false)} disabled={busy}>
                  Keep it
                </Button>
              </div>
            </div>
          </m.div>
        )}
      </AnimatePresence>
    </m.li>
  );
}

export function MyConsents() {
  const [active, setActive] = useState<Consent[] | null>(null);
  const [past, setPast] = useState<Consent[]>([]);
  const [error, setError] = useState(false);

  async function load() {
    const fetchState = async (state: string) => (await personApi.api<{ consents: Consent[] }>(`/consents?state=${state}`)).consents;
    try {
      const [a, p] = await Promise.all([fetchState("active"), fetchState("past")]);
      setActive(a);
      setPast(p);
      setError(false);
    } catch {
      setError(true);
    }
  }

  useEffect(() => void load(), []);

  // The reload shows what really happened, which may be that it had just expired or been used up.
  async function revoke(c: Consent) {
    await personApi.api(`/consents/${c.id}/revoke`, { method: "POST" });
    await load();
  }

  return (
    <div className="grid gap-5">
      <RouterLink to="/app" className="w-fit text-sm text-fog hover:text-paper">
        ← Home
      </RouterLink>
      {error && <ErrorNote>Couldn't load your consents. Reload to try again.</ErrorNote>}
      {active === null ? (
        !error && <p className="text-sm text-fog">Loading…</p>
      ) : (
        <LayoutGroup>
          <Card title="Active">
            {active.length === 0 ? (
              <p className="text-sm text-fog">Nobody can get your data right now.</p>
            ) : (
              <ul aria-label="Active consents" className="divide-y divide-rule">
                {active.map((c) => (
                  <ConsentCard key={c.id} c={c} onRevoke={() => revoke(c)} />
                ))}
              </ul>
            )}
          </Card>
          <m.div layout="position">
            <Card title="Past">
              {past.length === 0 ? (
                <p className="text-sm text-fog">Consents you revoke, and ones that run out, are kept here.</p>
              ) : (
                <ul aria-label="Past consents" className="divide-y divide-rule">
                  {past.map((c) => (
                    <ConsentCard key={c.id} c={c} />
                  ))}
                </ul>
              )}
            </Card>
          </m.div>
        </LayoutGroup>
      )}
    </div>
  );
}
