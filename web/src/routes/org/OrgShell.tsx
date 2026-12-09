import { createContext, useContext, useEffect, useState } from "react";
import { NavLink, Outlet, useParams } from "react-router";
import { orgApi, type ApiClient } from "../../api.ts";
import { Simulated } from "../../ui/Simulated.tsx";
import { OrgSignIn } from "./SignIn.tsx";

export type OrgAbout = { id: string; name: string; purposes: string[]; demoLogin: { email: string; password: string } };
type Staff = { id: string; email: string; name: string };
type OrgContextValue = { slug: string; client: ApiClient; about: OrgAbout; staff: Staff };

const OrgContext = createContext<OrgContextValue | null>(null);

export function useOrg(): OrgContextValue {
  const value = useContext(OrgContext);
  if (!value) throw new Error("useOrg needs an OrgShell");
  return value;
}

/** Everything under /org/:orgId: one organisation's staff portal, with its own staff sign-in. */
export function OrgShell() {
  const { orgId = "" } = useParams();
  const client = orgApi(orgId);
  const [about, setAbout] = useState<OrgAbout | null | "missing">(null);
  const [staff, setStaff] = useState<Staff | null | "out">(null);

  useEffect(() => {
    let live = true;
    setAbout(null);
    setStaff(null);
    (async () => {
      const info = await client.api<OrgAbout>("/about").catch(() => "missing" as const);
      if (!live) return;
      setAbout(info);
      if (info === "missing") return;
      const me = (await client.refresh()) ? await client.api<Staff>("/me").catch(() => null) : null;
      if (live) setStaff(me ?? "out");
    })();
    return () => {
      live = false;
    };
  }, [client]);

  if (about === "missing") return <p className="p-8 text-fog">There's no organisation called “{orgId}”.</p>;
  if (about === null || staff === null) return <p className="p-8 text-fog">Loading…</p>;
  const name = about.name.replace(/ \(simulated\)$/, "");
  if (staff === "out") return <OrgSignIn client={client} about={about} onSignedIn={(s) => setStaff(s)} />;

  const tab = ({ isActive }: { isActive: boolean }) => `rounded px-3 py-1.5 ${isActive ? "bg-raised text-paper" : "text-fog hover:text-paper"}`;
  return (
    <OrgContext value={{ slug: orgId, client, about, staff }}>
      <div className="mx-auto grid max-w-3xl gap-6 px-4 py-8">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="font-condensed text-xl font-semibold text-paper">{name}</span>
            <Simulated>Simulated org</Simulated>
          </div>
          <div className="flex items-center gap-4 text-sm">
            <span className="text-fog">{staff.name}</span>
            <button
              onClick={() => {
                void client.signOut().then(() => setStaff("out"));
              }}
              className="text-fog hover:text-paper"
            >
              Sign out
            </button>
          </div>
        </header>
        <nav className="flex gap-1 text-sm">
          <NavLink end to={`/org/${orgId}`} className={tab}>
            Requests
          </NavLink>
          <NavLink to={`/org/${orgId}/new`} className={tab}>
            New request
          </NavLink>
        </nav>
        <Outlet />
      </div>
    </OrgContext>
  );
}
