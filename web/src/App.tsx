import { BrowserRouter, Route, Routes } from "react-router";
import { Landing } from "./Landing.tsx";
import { Home } from "./routes/person/Home.tsx";
import { LinkSource } from "./routes/person/LinkSource.tsx";
import { PersonApp } from "./routes/person/PersonApp.tsx";

function OrgPortalSoon() {
  return <p className="p-8 text-fog">The organisation portals arrive in a later step.</p>;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/app" element={<PersonApp />}>
        <Route index element={<Home />} />
        <Route path="link" element={<LinkSource />} />
      </Route>
      <Route path="/org/:orgId/*" element={<OrgPortalSoon />} />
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
