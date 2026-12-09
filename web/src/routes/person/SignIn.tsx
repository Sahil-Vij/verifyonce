import { useState, type FormEvent } from "react";
import { ApiError, personApi, type Person } from "../../api.ts";
import { Button, inputClass } from "../../ui/Button.tsx";
import { ErrorNote } from "../../ui/Card.tsx";
import { usePersonSession } from "./session.tsx";

const messages: Record<string, string> = {
  invalid_email: "That doesn't look like an email address.",
  invalid_password: "Use a password of 8 to 128 characters.",
  invalid_handle: "A handle is 3 to 30 characters: lowercase letters, digits and dots.",
  email_taken: "There's already an account with that email. Log in instead.",
  handle_taken: "That handle is taken. Try another.",
  invalid_credentials: "Wrong email or password.",
};

export function SignIn() {
  const { signedIn } = usePersonSession();
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [email, setEmail] = useState("");
  const [handle, setHandle] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = await personApi.api<{ accessToken: string; user: Person }>(`/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify(mode === "signup" ? { email, password, handle } : { email, password }),
      });
      signedIn(body.accessToken, body.user);
    } catch (err) {
      setError(err instanceof ApiError ? (messages[err.code] ?? "Something went wrong.") : "Can't reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto grid min-h-[80dvh] max-w-md content-center gap-6 px-4 py-12">
      <div>
        <h1 className="font-condensed text-3xl font-semibold text-paper">Your consent account</h1>
        <p className="mt-2 text-fog">Link the places that know you, then decide who sees what.</p>
      </div>
      <form onSubmit={submit} className="rounded-xl border border-rule bg-slate p-6 shadow-2xl shadow-black/30">
        <div className="mb-6 grid grid-cols-2 rounded-md bg-ink p-1 text-sm" role="tablist">
          {(["signup", "login"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => {
                setMode(m);
                setError(null);
              }}
              className={`rounded py-1.5 transition-colors ${mode === m ? "bg-raised text-paper" : "text-fog hover:text-paper"}`}
            >
              {m === "signup" ? "New here" : "Log in"}
            </button>
          ))}
        </div>
        <label className="mb-3 block text-sm text-fog">
          Email
          <input className={`${inputClass} mt-1`} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        {mode === "signup" && (
          <label className="mb-3 block text-sm text-fog">
            Handle
            <span className="mt-1 flex items-center gap-2">
              <input
                className={inputClass}
                autoComplete="username"
                value={handle}
                onChange={(e) => setHandle(e.target.value.toLowerCase())}
                placeholder="asha.k"
                required
              />
              <span className="shrink-0 text-paper/70">@verifyonce</span>
            </span>
          </label>
        )}
        <label className="mb-5 block text-sm text-fog">
          Password
          <input
            className={`${inputClass} mt-1`}
            type="password"
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error && <div className="mb-4"><ErrorNote>{error}</ErrorNote></div>}
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? "One moment…" : mode === "signup" ? "Create account" : "Log in"}
        </Button>
      </form>
    </div>
  );
}
