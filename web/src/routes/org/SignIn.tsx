import { useState, type FormEvent } from "react";
import { ApiError, type ApiClient } from "../../api.ts";
import { Button, inputClass } from "../../ui/Button.tsx";
import { ErrorNote } from "../../ui/Card.tsx";
import { Simulated } from "../../ui/Simulated.tsx";
import type { OrgAbout } from "./OrgShell.tsx";

type Staff = { id: string; email: string; name: string };

/** Staff sign-in for one org. Accounts are seeded, so the demo login is shown and filled in. */
export function OrgSignIn({ client, about, onSignedIn }: { client: ApiClient; about: OrgAbout; onSignedIn: (staff: Staff) => void }) {
  const [email, setEmail] = useState(about.demoLogin.email);
  const [password, setPassword] = useState(about.demoLogin.password);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = await client.api<{ accessToken: string; user: Staff }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
      client.setAccessToken(body.accessToken);
      onSignedIn(body.user);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "Wrong email or password." : "Can't reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto grid min-h-[80dvh] max-w-md content-center gap-6 px-4 py-12">
      <div className="grid gap-2">
        <Simulated>Simulated org</Simulated>
        <h1 className="font-condensed text-3xl font-semibold text-paper">{about.name.replace(/ \(simulated\)$/, "")}</h1>
        <p className="text-fog">Staff portal. The demo account is filled in for you.</p>
      </div>
      <form onSubmit={submit} className="rounded-xl border border-rule bg-slate p-6 shadow-2xl shadow-black/30">
        <label className="mb-3 block text-sm text-fog">
          Email
          <input className={`${inputClass} mt-1`} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="mb-5 block text-sm text-fog">
          Password
          <input className={`${inputClass} mt-1`} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <div className="mb-4"><ErrorNote>{error}</ErrorNote></div>}
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? "One moment…" : "Sign in"}
        </Button>
      </form>
    </div>
  );
}
