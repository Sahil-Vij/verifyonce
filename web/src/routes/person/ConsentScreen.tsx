import * as m from "motion/react-m";
import { useEffect, useState } from "react";
import { Link as RouterLink, useParams } from "react-router";
import { ApiError, personApi, type RequestDetail } from "../../api.ts";
import { Button } from "../../ui/Button.tsx";
import { ErrorNote } from "../../ui/Card.tsx";
import { useMotionReady } from "../../ui/Motion.tsx";
import { Simulated } from "../../ui/Simulated.tsx";

const DAY = 86_400_000;
const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const day = (ms: number) => dateFmt.format(new Date(ms));
const plainOrg = (name: string) => name.replace(/ \(simulated\)$/, "");
const plainSource = (name: string) => name.replace(/ \(simulated\)$/, "");
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const messages: Record<string, string> = {
  request_not_pending: "This request has already been answered.",
  missing_link: "Link a source for every required item first.",
  required_item_excluded: "Required items can't be left out.",
  invalid_link: "One of the chosen sources is no longer linked. Reload and try again.",
};

type Pick = { include: boolean; linkId?: string };

export function ConsentScreen() {
  const { id = "" } = useParams();
  const motionReady = useMotionReady();
  const [request, setRequest] = useState<RequestDetail | null>(null);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    personApi
      .api<RequestDetail>(`/requests/${id}`)
      .then((r) => {
        setRequest(r);
        // Everything starts ticked, except optional items with nothing linked to answer them.
        setPicks(r.items.map((item) => ({ include: item.sources.length > 0, linkId: item.sources[0]?.linkId })));
      })
      .catch((err) => setError(err instanceof ApiError && err.status === 404 ? "There's no such request." : "Couldn't load this request."));
  }, [id]);

  if (!request) return error ? <ErrorNote>{error}</ErrorNote> : <p className="text-fog">Loading…</p>;

  const org = plainOrg(request.orgName);
  const pending = request.status === "PENDING";
  const blocked = request.items.some((item) => item.required && item.sources.length === 0);
  const kept = request.items.filter((_, i) => picks[i]?.include);
  const fieldCount = kept.reduce((n, item) => n + item.fields.length, 0);
  const sourceCount = new Set(
    request.items.flatMap((item, i) => (picks[i]?.include ? [item.sources.find((s) => s.linkId === picks[i].linkId)?.sourceId] : [])),
  ).size;
  const now = Date.now();
  const fetches = request.fetchType === "ONETIME" ? "once" : `up to ${request.maxFetches} times`;

  const willSee =
    fieldCount === 0
      ? `${org} won't see anything unless you link a source.`
      : `${org} will see ${count(fieldCount, "detail")} from ${count(sourceCount, "source")}, ${fetches}. They must delete ${fieldCount === 1 ? "it" : "them"} within ${request.dataLifeDays} days.`;

  async function answer(kind: "approve" | "reject") {
    setBusy(true);
    setError(null);
    try {
      const body =
        kind === "approve"
          ? JSON.stringify({ choices: picks.map((p, itemIndex) => (p.include ? { itemIndex, include: true, linkId: p.linkId } : { itemIndex, include: false })) })
          : undefined;
      await personApi.api(`/requests/${id}/${kind}`, { method: "POST", body });
      setRequest({ ...request!, status: kind === "approve" ? "APPROVED" : "REJECTED" });
    } catch (err) {
      setError(err instanceof ApiError ? (messages[err.code] ?? "Something went wrong.") : "Can't reach the server.");
    } finally {
      setBusy(false);
    }
  }

  const setPick = (index: number, change: Partial<Pick>) => setPicks((all) => all.map((p, i) => (i === index ? { ...p, ...change } : p)));

  return (
    <div className="grid gap-6 pb-24 sm:pb-0">
      <RouterLink to="/app/requests" className="w-fit text-sm text-fog hover:text-paper">
        ← All requests
      </RouterLink>

      <header className="grid gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-condensed text-3xl font-semibold text-paper">{org}</h1>
          <Simulated />
        </div>
        <p className="text-fog">
          Why: <span className="text-paper">{request.purpose.text}</span>
        </p>
        {pending && (
          <p className="max-w-[62ch] border-l-2 border-accent pl-4 text-lg leading-relaxed text-paper">
            {/* The new key replays the entrance when an item is ticked on or off. */}
            <m.span key={willSee} initial={motionReady ? { opacity: 0, y: 6 } : false} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className="block">
              {willSee}
            </m.span>
          </p>
        )}
      </header>

      <section aria-labelledby="asking" className="overflow-hidden rounded-xl border border-rule bg-slate">
        <h2 id="asking" className="border-b border-rule px-5 py-3.5 font-condensed text-lg font-semibold text-paper">
          What they're asking for
        </h2>
        <ul>
          {request.items.map((item, index) => {
            const pick = picks[index];
            const shared = pick.include;
            const locked = item.required || item.sources.length === 0 || !pending;
            return (
              <li
                key={item.factType}
                aria-label={item.label}
                className={`grid gap-2.5 border-b border-rule px-5 py-4 last:border-b-0 transition-colors ${shared ? "" : "bg-ink/40"}`}
              >
                <div className="flex items-center justify-between gap-3">
                  <label className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      className="h-4.5 w-4.5 accent-[var(--color-accent)]"
                      checked={shared}
                      disabled={locked}
                      onChange={(e) => setPick(index, { include: e.target.checked })}
                    />
                    <span className={`font-medium ${shared ? "text-paper" : "text-fog"}`}>{item.label}</span>
                  </label>
                  {item.required ? (
                    <span className="rounded-full bg-accent/15 px-2.5 py-0.5 text-xs font-medium text-accent">Required</span>
                  ) : (
                    <span className="rounded-full border border-rule px-2.5 py-0.5 text-xs text-fog">{shared ? "Optional" : "Not shared"}</span>
                  )}
                </div>
                <ul className="ml-7.5 flex flex-wrap gap-1.5">
                  {item.fields.map((f) => (
                    <li
                      key={f.name}
                      className={`rounded-md px-2 py-0.5 text-sm ${shared ? "bg-raised text-paper" : "text-fog/70 line-through decoration-fog/50"}`}
                    >
                      {f.label}
                    </li>
                  ))}
                </ul>
                <div className="ml-7.5 text-sm text-fog">
                  {item.sources.length === 0 ? (
                    item.required ? (
                      <span className="text-danger">
                        Nothing you've linked can answer this.{" "}
                        <RouterLink to="/app/link" className="font-medium text-accent underline underline-offset-2">
                          Link a source
                        </RouterLink>
                      </span>
                    ) : (
                      "Nothing you've linked can answer this, so it won't be shared."
                    )
                  ) : item.sources.length === 1 ? (
                    <>
                      From {plainSource(item.sources[0].sourceName)}, account <span className="font-mono text-paper/80">{item.sources[0].hint}</span>
                    </>
                  ) : (
                    <label className="flex items-center gap-2">
                      From
                      <select
                        className="rounded border border-rule bg-ink px-2 py-1 text-paper"
                        value={pick.linkId}
                        disabled={!pending}
                        onChange={(e) => setPick(index, { linkId: e.target.value })}
                      >
                        {item.sources.map((s) => (
                          <option key={s.linkId} value={s.linkId}>
                            {plainSource(s.sourceName)} {s.hint}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="terms" className="grid gap-3">
        <h2 id="terms" className="font-condensed text-lg font-semibold text-paper">
          On these terms
        </h2>
        <dl className="grid gap-px overflow-hidden rounded-xl border border-rule bg-rule sm:grid-cols-3">
          <div className="bg-slate px-4 py-3.5">
            <dt className="text-sm text-fog">Valid until</dt>
            <dd className="mt-1 text-paper">{day(now + request.durationDays * DAY)}</dd>
            {pending && <dd className="text-xs text-fog">if you approve today</dd>}
          </div>
          <div className="bg-slate px-4 py-3.5">
            <dt className="text-sm text-fog">How often they can fetch it</dt>
            <dd className="mt-1 text-paper">{request.fetchType === "ONETIME" ? "Once" : `Up to ${request.maxFetches} times`}</dd>
          </div>
          <div className="bg-slate px-4 py-3.5">
            <dt className="text-sm text-fog">They must delete it</dt>
            <dd className="mt-1 text-paper">Within {request.dataLifeDays} days of receiving it</dd>
          </div>
          {request.dataRange && (
            <div className="bg-slate px-4 py-3.5 sm:col-span-3">
              <dt className="text-sm text-fog">Transactions between</dt>
              <dd className="mt-1 text-paper">
                {day(Date.parse(request.dataRange.from))} and {day(Date.parse(request.dataRange.to))}
              </dd>
            </div>
          )}
        </dl>
        <p className="text-sm text-fog">You can revoke this later. That stops further fetches, but doesn't take back what they already received.</p>
      </section>

      {error && <ErrorNote>{error}</ErrorNote>}
      {pending ? (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-rule bg-ink/95 px-4 py-3 backdrop-blur sm:static sm:border-0 sm:bg-transparent sm:p-0">
          <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-3">
            <Button onClick={() => void answer("approve")} disabled={busy || blocked}>
              {busy ? "One moment…" : `Approve and share ${count(kept.length, "item")}`}
            </Button>
            <Button variant="quiet" onClick={() => void answer("reject")} disabled={busy}>
              Reject
            </Button>
            {blocked && <span className="text-sm text-fog">Link a source for each required item to approve.</span>}
          </div>
        </div>
      ) : (
        <p role="status" className={`rounded-lg px-4 py-3 ${request.status === "APPROVED" ? "bg-ok/10 text-ok" : "bg-raised text-fog"}`}>
          {request.status === "APPROVED"
            ? `You approved this request. ${org} can now fetch only what you kept, straight from the source.`
            : "You turned this request down. Nothing was shared."}
        </p>
      )}
    </div>
  );
}
