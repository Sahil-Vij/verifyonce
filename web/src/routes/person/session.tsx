import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { personApi, type Person } from "../../api.ts";

type Session =
  | { state: "loading" }
  | { state: "out" }
  | { state: "in"; person: Person };

type SessionValue = { session: Session; signedIn: (token: string, person: Person) => void; signOut: () => Promise<void> };

const SessionContext = createContext<SessionValue | null>(null);

/** Holds who is signed in at the consent manager. A reload loses the access token; the refresh cookie gets a new one. */
export function PersonSessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({ state: "loading" });

  useEffect(() => {
    let live = true;
    (async () => {
      const person = (await personApi.refresh()) ? await personApi.api<Person>("/me").catch(() => null) : null;
      if (live) setSession(person ? { state: "in", person } : { state: "out" });
    })();
    return () => {
      live = false;
    };
  }, []);

  const value: SessionValue = {
    session,
    signedIn: (token, person) => {
      personApi.setAccessToken(token);
      setSession({ state: "in", person });
    },
    signOut: async () => {
      await personApi.signOut();
      setSession({ state: "out" });
    },
  };
  return <SessionContext value={value}>{children}</SessionContext>;
}

export function usePersonSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("usePersonSession needs a PersonSessionProvider");
  return value;
}
