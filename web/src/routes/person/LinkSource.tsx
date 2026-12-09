import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { ApiError, personApi, SOURCES } from "../../api.ts";
import { Button, inputClass } from "../../ui/Button.tsx";
import { Card, ErrorNote } from "../../ui/Card.tsx";
import { Simulated } from "../../ui/Simulated.tsx";

const messages: Record<string, string> = {
  unknown_subject:
    "This source doesn't know that identifier. Check it, or pick one from the demo list.",
  already_linked: "You've already linked this source.",
  wrong_code: "That code doesn't match. Check it and try again.",
  code_expired: "The code has expired. Start again for a new one.",
  too_many_attempts: "Too many wrong codes. Start again for a new one.",
  unknown_attempt: "That attempt is no longer valid. Start again.",
  source_unavailable:
    "The source isn't answering right now. Try again in a moment.",
};
const describe = (err: unknown) =>
  err instanceof ApiError
    ? (messages[err.code] ?? "Something went wrong.")
    : "Can't reach the server.";

type Step =
  { stage: "identify" } | { stage: "code"; attemptId: string; code: string };

export function LinkSource() {
  const navigate = useNavigate();
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [externalId, setExternalId] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<Step>({ stage: "identify" });
  const [demo, setDemo] = useState<Array<{ externalId: string; name: string }>>(
    [],
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const source = SOURCES.find((s) => s.id === sourceId);

  useEffect(() => {
    setDemo([]);
    if (!source) return;
    fetch(`/sources/${source.slug}/about`)
      .then((r) => (r.ok ? r.json() : null))
      .then((about) => setDemo(about?.demoIdentifiers?.slice(0, 4) ?? []))
      .catch(() => {});
  }, [source]);

  async function start(event: FormEvent) {
    event.preventDefault();
    if (!source) return;
    setBusy(true);
    setError(null);
    try {
      const reply = await personApi.api<{
        attemptId: string;
        simulatedCode: string;
      }>("/links/start", {
        method: "POST",
        body: JSON.stringify({
          sourceId: source.id,
          externalId: externalId.trim(),
        }),
      });
      setStep({
        stage: "code",
        attemptId: reply.attemptId,
        code: reply.simulatedCode,
      });
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (step.stage !== "code") return;
    setBusy(true);
    setError(null);
    try {
      await personApi.api("/links/confirm", {
        method: "POST",
        body: JSON.stringify({ attemptId: step.attemptId, code: code.trim() }),
      });
      navigate("/app");
    } catch (err) {
      setError(describe(err));
      if (
        err instanceof ApiError &&
        ["code_expired", "too_many_attempts", "unknown_attempt"].includes(
          err.code,
        )
      ) {
        setStep({ stage: "identify" });
        setCode("");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="Link a source"
      aside={<Simulated>Simulated sources</Simulated>}
    >
      {step.stage === "identify" ? (
        <form onSubmit={start} className="grid gap-5">
          <fieldset className="grid gap-2 sm:grid-cols-3">
            <legend className="mb-2 text-sm text-fog">
              Which source knows you?
            </legend>
            {SOURCES.map((s) => (
              <label
                key={s.id}
                className={`cursor-pointer rounded-lg border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${
                  sourceId === s.id
                    ? "border-accent bg-raised"
                    : "border-rule hover:bg-raised"
                }`}
              >
                <input
                  type="radio"
                  name="source"
                  value={s.id}
                  className="sr-only"
                  checked={sourceId === s.id}
                  onChange={() => setSourceId(s.id)}
                />
                <span className="block font-medium text-paper">{s.name}</span>
                <span className="text-sm text-fog">{s.gives}</span>
              </label>
            ))}
          </fieldset>
          {source && (
            <div>
              <label className="block text-sm text-fog">
                Your identifier at {source.name}
                <input
                  className={`${inputClass} mt-1 font-mono`}
                  value={externalId}
                  onChange={(e) => setExternalId(e.target.value)}
                  placeholder={source.example}
                  required
                />
              </label>
              {demo.length > 0 && (
                <span className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fog">
                  Demo people:
                  {demo.map((d) => (
                    <button
                      type="button"
                      key={d.externalId}
                      onClick={() => setExternalId(d.externalId)}
                      className="rounded border border-rule px-1.5 py-0.5 font-mono text-paper hover:bg-raised"
                    >
                      {d.externalId}
                    </button>
                  ))}
                </span>
              )}
            </div>
          )}
          {error && <ErrorNote>{error}</ErrorNote>}
          <Button type="submit" disabled={!source || busy}>
            {busy ? "Asking the source…" : "Send code"}
          </Button>
        </form>
      ) : (
        <form onSubmit={confirm} className="grid gap-5">
          <div
            role="status"
            aria-label="Simulated delivery"
            className="rounded-lg border border-accent/40 bg-accent/5 p-4"
          >
            <Simulated>Simulated delivery</Simulated>
            <p className="mt-2 text-sm text-fog">
              A real source would text this to the phone it has on file. Here
              it's shown so you can try the flow.
            </p>
            <p className="mt-2 font-mono text-3xl tracking-[0.3em] text-paper">
              {step.code}
            </p>
          </div>
          <label className="block text-sm text-fog">
            Code
            <input
              className={`${inputClass} mt-1 font-mono tracking-widest`}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              required
            />
          </label>
          {error && <ErrorNote>{error}</ErrorNote>}
          <div className="flex gap-3">
            <Button type="submit" disabled={busy || code.length !== 6}>
              {busy ? "Checking…" : "Link source"}
            </Button>
            <Button
              type="button"
              variant="quiet"
              onClick={() => setStep({ stage: "identify" })}
            >
              Back
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
