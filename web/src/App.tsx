import { BrowserRouter, Route, Routes } from "react-router";
import { Landing } from "./Landing.tsx";
import { Home } from "./routes/person/Home.tsx";
import { LinkSource } from "./routes/person/LinkSource.tsx";
import { MyConsents } from "./routes/person/MyConsents.tsx";
import { PersonApp } from "./routes/person/PersonApp.tsx";
import { ConsentScreen } from "./routes/person/ConsentScreen.tsx";
import { Inbox } from "./routes/person/Inbox.tsx";
import { NewRequest } from "./routes/org/NewRequest.tsx";
import { OrgShell } from "./routes/org/OrgShell.tsx";
import { OrgDecision } from "./routes/org/Decision.tsx";
import { OrgRequests } from "./routes/org/Requests.tsx";

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/app" element={<PersonApp />}>
        <Route index element={<Home />} />
        <Route path="consents" element={<MyConsents />} />
        <Route path="link" element={<LinkSource />} />
        <Route path="requests" element={<Inbox />} />
        <Route path="requests/:id" element={<ConsentScreen />} />
      </Route>
      <Route path="/org/:orgId" element={<OrgShell />}>
        <Route index element={<OrgRequests />} />
        <Route path="new" element={<NewRequest />} />
        <Route path="consents/:consentId" element={<OrgDecision />} />
      </Route>
      <Route path="*" element={<p className="p-8 text-fog">Nothing here.</p>} />
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
