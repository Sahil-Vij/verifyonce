import { Link } from "react-router";

export function Landing() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col justify-center gap-6 px-6 py-16">
      <p className="font-condensed text-sm tracking-widest text-accent uppercase">Work in progress</p>
      <h1 className="font-condensed text-5xl font-semibold text-paper">verifyonce</h1>
      <p className="max-w-xl text-lg text-fog">
        Prove facts about yourself once, at the source. Then share only what you choose, with whom you choose, for as
        long as you choose, and take it back whenever you want.
      </p>
      <p>
        <Link to="/app" className="inline-block rounded-md bg-accent px-4 py-2.5 font-semibold text-ink hover:brightness-110">
          Open your consent account
        </Link>
      </p>
      <ul className="grid gap-3 text-sm text-fog sm:grid-cols-3">
        <li className="rounded-lg border border-rule bg-slate p-4">
          <span className="block font-medium text-paper">Consent manager</span>
          Issues signed consents. Never sees your data.
        </li>
        <li className="rounded-lg border border-rule bg-slate p-4">
          <span className="block font-medium text-paper">Data sources</span>
          Release only the fields you approved, encrypted.
        </li>
        <li className="rounded-lg border border-rule bg-slate p-4">
          <span className="block font-medium text-paper">Organisations</span>
          A housing scheme office and a lender, both simulated.
        </li>
      </ul>
    </main>
  );
}
