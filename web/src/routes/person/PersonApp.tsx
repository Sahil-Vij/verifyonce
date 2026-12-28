import { Link, Outlet } from "react-router";
import { Motion } from "../../ui/Motion.tsx";
import { PersonSessionProvider, usePersonSession } from "./session.tsx";
import { SignIn } from "./SignIn.tsx";

function Shell() {
  const { session, signOut } = usePersonSession();
  if (session.state === "loading") return <p className="p-8 text-fog">Loading…</p>;
  if (session.state === "out") return <SignIn />;
  return (
    <div className="mx-auto grid max-w-3xl grid-cols-1 gap-6 px-4 py-8">
      <header className="flex items-center justify-between gap-4">
        <Link to="/app" className="font-condensed text-xl font-semibold text-paper">
          verifyonce
        </Link>
        <div className="flex min-w-0 items-center gap-4 text-sm">
          <span className="truncate text-fog">{session.person.handle}@verifyonce</span>
          <button onClick={() => void signOut()} className="shrink-0 text-fog hover:text-paper">
            Sign out
          </button>
        </div>
      </header>
      <Outlet />
    </div>
  );
}

/** Everything under /app: the person's side of the consent manager. Signed out, it shows the sign-in form. */
export function PersonApp() {
  return (
    <PersonSessionProvider>
      <Motion>
        <Shell />
      </Motion>
    </PersonSessionProvider>
  );
}
