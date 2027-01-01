# verifyonce design

A person proves facts about themselves once, at the source: their income, address, identity, and bank balance. After that, any organisation that needs those facts asks the person for them. The person sees exactly which fields are wanted, by whom, why and for how long, and approves or declines. Approved data flows straight from the source to the organisation, encrypted so that only the organisation can read it. The person can revoke access at any time, and every read is logged.

## Why

The problem comes from Y Combinator's Winter 2027 Requests for Startups, "Plaid for Government Benefits": people applying for benefits have to prove the same income, household and residency facts again for every agency, because the agencies don't share data. YC asked for a consent-based layer that pulls verified records from the source, so that one verification works across programmes.

India already runs this pattern for financial data: the RBI's **Account Aggregator** (AA) framework, specified by ReBIT, is how a lending app reads your bank statements with your consent. verifyonce models AA's architecture and consent format and applies it to both of YC's cases: government schemes and lenders.

It sits next to two earlier projects: [hookrelay](https://github.com/Sahil-Vij/hookrelay) (reliable webhooks) and [tradesim](https://github.com/Sahil-Vij/tradesim) (a ledger, concurrency and real-time prices). This one is about consent, signatures, encryption, revocation, audit and privacy.

## Goals

- **Verify once, reuse everywhere.** One person and their linked sources serve at least two different organisations: a scheme office and a lender.
- **Least privilege.** An organisation receives only the fields the person approved, for only the date range and time window approved.
- **The middleman is data-blind.** The consent manager handles consents and logs but can never read a person's data, even with full access to its own database.
- **Revocation that actually works.** Once a consent is revoked or expired, no data source releases data under it, even when the request carries a validly signed consent.
- **An honest record.** The person can see every request, approval, fetch and revocation, and the log shows if anyone edits or deletes past entries.
- **Recognisably Account Aggregator.** Someone who knows AA should recognise the roles, the consent artefact and the flow. Where we simplify, the docs say so.

## Non-goals

- Real government, tax or bank integrations, and real Aadhaar, PAN or account numbers. All data sources are simulated and seeded with fake people.
- Certification against the ReBIT spec, or byte-for-byte compatibility with it. We follow its shape and the parts that teach something, not every field.
- Multiple competing consent managers, or a central registry service. There is one consent manager, and keys are distributed through a static directory (see Keys).
- A mobile app.
- Periodic or streaming fetches for the first version. Each consent allows one-time or repeated on-demand fetches within its window (see Consent artefact).

## Anti-goals

These would make the project a failure even if every screen works:

- The consent manager stores, logs, or could decrypt any person's data.
- A data source releases data for a revoked or expired consent.
- An organisation receives a field the person didn't approve.
- Silently editing or deleting an audit entry goes unnoticed.
- Fake data presented as real, or any real person's identifiers anywhere in the repo.
- A demo that can't be deployed without a credit card.

## Constraints

- **Hosting must be free and need no card.** That rules out background workers and Redis. Everything runs as **one Node process with one Postgres database**. The host is chosen in the deploy PR (candidates: Render or Koyeb free web service + Neon Postgres, or Vercel with Neon). The design must not depend on a process that runs all the time.
- **Light to run locally:** Postgres in Docker plus one Node process.
- **Same stack and layout as tradesim**, so nothing is re-solved: npm workspaces `server` (Express 5, TypeScript run directly by Node 24, `node:test`) and `web` (React 19, Vite, Tailwind 4, Vitest). Postgres 17. Real-database tests with a schema per test. CI on GitHub Actions with a Postgres service.
- **Crypto from the platform**, no hand-rolled primitives: `jose` for JWS and JWT, Node's built-in `crypto` for X25519, HKDF and AES-256-GCM.
- **Small changes:** each feature lands as its own pull request with tests, linked to its issue.

## Approaches considered

1. **One simple app.** A single module holds the data, the consents and opaque tokens, and checks a table on each fetch. It's the quickest to build, but it's a permissions CRUD app with nothing of AA in it, so it doesn't show any of the ideas this project is about.
2. **AA's three roles as modules in one deployable** *(chosen)*. The consent manager, data sources and organisations are separate modules with their own Postgres schemas and their own signing and encryption keys. They talk to each other only over HTTP with signed requests, as separate companies would, but ship as one Node process. This gets the real architecture (data-blind middleman, signed artefacts, revocation, encryption to the recipient) and still fits free hosting and a small machine.
3. **Three roles as separate services**, each with its own container and database. It's the most realistic, but it rules out free hosting, is heavy to run locally, and adds infrastructure without showing anything option 2 doesn't.

Option 2 it is. It covers both of YC's and AA's cases: a government scheme and a lender, using AA's consent model.

## Roles

These follow AA's terminology. The UI uses plain words, given in brackets.

| Role | AA name | In verifyonce | Holds |
|---|---|---|---|
| Person | Customer | Signs up, links sources, approves or revokes | Nothing on their own; accounts live in the consent manager |
| Consent manager | Account Aggregator (AA) | `/cm` module | People, linked-source references, consent requests, signed artefacts, consent status, audit log. **Never data.** |
| Data source | FIP (Financial Information Provider) | `/sources/<id>` modules: `income-tax`, `address-registry`, `bank` | Seeded fake records about fake people, and a log of what it released |
| Organisation | FIU (Financial Information User) | `/orgs/<id>` modules: `housing-scheme` (a state housing scheme office), `quicklend` (a lender) | Its requests, and the data it received, decrypted with its own key |

The person interacts with the consent manager's UI. Each organisation has a small staff portal. The data sources have no UI beyond a public "about this simulated source" page.

**Boundaries are enforced, not just intended.** Each role owns one Postgres schema (`cm`, `src_income_tax`, `src_address`, `src_bank`, `org_housing`, `org_quicklend`) and connects with its own Postgres role, which only has rights on its own schema. A role reaches another role only through HTTP, even though it's the same process. A test checks that no module imports another role's modules, and another checks that each role's DB user can't read the other schemas.

## Data sources and what they release

Each source publishes a small catalogue of **fact types** (AA calls them FI types) with fields:

| Source | Fact type | Fields |
|---|---|---|
| income-tax | `INCOME` | `assessment_year`, `gross_annual_income`, `filing_status`, `verified_on` |
| address-registry | `ADDRESS` | `line1`, `city`, `state`, `pincode`, `since` |
| address-registry | `IDENTITY` | `name`, `date_of_birth`, `id_last4` |
| bank | `BANK_SUMMARY` | `account_type`, `current_balance`, `avg_monthly_balance_6m` |
| bank | `BANK_TRANSACTIONS` | `{ rows, truncated }`: rows of `{date, amount, type, narration}` within a date range (both ends included), newest first, at most 500 |

Money is in integer paise, and the API sends it as strings, as in tradesim. The seed makes about 20 fake people with consistent records across all three sources, plus a few deliberate mismatches (an address that changed, an income below a scheme's threshold) so the demo has something to show.

**Linking a source.** A new person has no linked sources. To link one, they enter the fake identifier that source knows them by (for example a fake PAN-like ID for income-tax). The source sends a one-time code, and verifyonce **shows the code on screen**, labelled as simulated delivery, in place of SMS. Entering the code proves ownership. The consent manager then stores an opaque **link reference** the source issued (not the identifier) plus a masked hint for display (`XXXXX1234X`). The demo login page lists the seeded identifiers, so anyone trying the live site can link sources.

## Consent artefact

The consent request and the signed artefact follow the shape of ReBIT's consent artefact, cut down to the fields that matter:

```json
{
  "ver": "1.0",
  "consentId": "c_01J...",
  "createdAt": "2026-12-07T10:00:00Z",
  "consentStart": "2026-12-07T10:00:00Z",
  "consentExpiry": "2027-03-07T10:00:00Z",
  "dataConsumer": { "id": "org:housing-scheme" },
  "customer": { "id": "cm:person:p_01J..." },
  "purpose": { "code": "BENEFIT_ELIGIBILITY", "text": "Check eligibility for the state housing scheme" },
  "fetchType": "ONETIME",            // or "ON_DEMAND" with maxFetches
  "maxFetches": 1,
  "dataLife": { "unit": "DAY", "value": 30 },
  "items": [
    { "source": "src:income-tax", "linkRef": "lr_...", "factType": "INCOME",
      "fields": ["assessment_year", "gross_annual_income"], "required": true },
    { "source": "src:address-registry", "linkRef": "lr_...", "factType": "ADDRESS",
      "fields": ["city", "state", "pincode"], "required": true }
  ],
  "declinedItems": [],                // optional items the person unticked, e.g. [{ "factType": "BANK_SUMMARY" }]
  "dataRange": null                   // { from, to } for BANK_TRANSACTIONS
}
```

- **Signed** by the consent manager as a compact JWS (Ed25519, `alg: EdDSA`, with a `kid` header). Organisations hold the artefact, and data sources verify the signature before doing anything.
- **Field-level scope.** `fields` lists exactly what may be released. This is stricter than AA, which scopes by FI type and consent type: it's the least-privilege story, and the docs call out the difference.
- **`dataLife`** is how long the organisation may keep the data. The organisation module enforces it by deleting expired data in a sweep that runs on its next request and on app start (no cron, see Constraints), and the UI shows it.
- **Purpose codes** are a fixed list in the consent manager. Each organisation is allowed certain purposes (a lender can't request `BENEFIT_ELIGIBILITY`).

**Status lives with the consent manager, not in the artefact:** `PENDING → ACTIVE → (REVOKED | EXPIRED | EXHAUSTED)`, or `PENDING → REJECTED`. A signed artefact proves what was agreed. Whether it is still valid is a separate, live question (next section).

## Flows

### 1. Request

The organisation staff portal picks a person (by their consent-manager handle, such as `priya@verifyonce`, as with AA's VUA), a purpose, fact types and fields, and a duration. The organisation's module sends `POST /cm/consent-requests`, signed with the org's key (request signing below). The consent manager checks that the org may use that purpose, stores the request as `PENDING`, and shows it in the person's inbox.

### 2. Approve

The person opens the request and sees a consent screen: who is asking, why, each field in plain words, the date range, how long the org may keep the data, and how many fetches are allowed. They choose which linked source answers each item (if they have more than one), and approve or reject.

**Partial approval.** In the request, the organisation marks each item `required: true|false`. On the consent screen, required items are locked on. Optional items have a checkbox, ticked by default, that the person can untick. Fields within an item, the duration, retention and fetch count can't be edited. Unticking optional items is the only way to narrow a request. Rules:

- A request must have at least one required item. The consent manager rejects requests with none.
- If the person lacks a linked source for a required item, Approve is disabled and the screen offers "Link a source" next to that item. A missing optional item is unticked automatically.
- The signed artefact contains **only the items the person kept**, and records the dropped ones in `declinedItems` (fact type only), so the org knows what was declined rather than missing. The request row keeps the original ask, so request and artefact are separate models.
- Org decision logic handles declined items explicitly: for example, the lender refers the application to an underwriter with "Balance not shared" instead of failing. The organisation notes which items were declined when it fetches, so a bank that was down isn't mistaken for a person keeping their balance private. The housing scheme only marks optional what its decision doesn't need.

On approval, the consent manager builds the artefact, signs it, sets it `ACTIVE`, writes audit entries, and notifies the organisation (Notifications below). The organisation fetches the artefact with `GET /cm/consents/:id`.

### 3. Fetch

**One fetch = one fetch session covering every item in the consent.** This is like AA's FI request session. The organisation first opens a session at the consent manager with `POST /cm/consents/:id/fetch-sessions` (signed by the org). That call alone uses up one of `maxFetches`, and it's where the atomic check happens (step 3 below). After that, each source's grant is tied to the session id, so a two-item one-time consent can be fetched from both sources. A session lasts 5 minutes and allows one grant per item.

The organisation generates a fresh, single-use X25519 key pair for this session and calls each data source in the artefact:

`POST /sources/<id>/fetch` with the signed artefact, the session id, the item index, the org's ephemeral public key and a nonce, all signed with the org's long-term signing key.

The data source:

1. Verifies the request signature (it really is the org named as `dataConsumer`).
2. Verifies the artefact's JWS against the consent manager's public key.
3. **Asks the consent manager whether the consent is still valid and records this release**: `POST /cm/fetch-sessions/:sessionId/grant` (signed by the source) for its item. The consent manager checks that the consent is still `ACTIVE` and inside its window (so a revoke between opening the session and fetching still stops it), that the session is unexpired and belongs to this consent, and that this item hasn't been granted in this session already. It writes an audit entry and returns a short-lived signed grant. This one call is the revocation check and the audit record, so a source can't skip either.
   Opening the session is a single `UPDATE consents SET fetch_count = fetch_count + 1, status = CASE ... END WHERE id = $1 AND status = 'ACTIVE' AND now() < expiry AND fetch_count < max_fetches RETURNING ...`, so two sessions racing for a one-time consent can't both open. Per-item grants are guarded by a unique key on (session, item).
4. Loads the record for the `linkRef`, keeps **only the approved fields** (and only rows inside `dataRange` for transactions), and encrypts the JSON for the org: its own ephemeral X25519 key and the org's ephemeral key → ECDH shared secret → HKDF-SHA256 (salted with both nonces) → AES-256-GCM. This mirrors AA's Curve25519 key exchange.
5. Returns the ciphertext and its public key and nonce, signed by the source. It logs what it released (fact type and field names, not values) in its own schema.

The organisation decrypts, verifies the source's signature, stores the data with its `dataLife` deadline, and shows it in the staff portal: for example "Income ₹2,40,000 (AY 2026-27). Eligible: under ₹3,00,000."

**Why the middleman is data-blind:** data goes source → org directly, encrypted to a key the consent manager never sees. The consent manager only sees consent metadata. A test runs a full fetch and then searches every table in `cm` for the fact values that were released. It must find none.

**What "data-blind" covers** (matching AA): the *facts released under a consent*. In real AA the aggregator does see a customer's masked account numbers when linking. So here the consent manager may relay the identifier the person types while linking, without storing it, and keeps only the source's link reference plus a masked hint. Handles are chosen by the person and aren't derived from their name. The scan test excludes the masked hint and the handle, and asserts that the raw identifier is never stored in `cm`.

### 4. Revoke and expire

The person can revoke any `ACTIVE` consent. The status changes at once, the org is notified, and the next fetch-grant is refused, so no source releases data under it again. Expiry is checked inside fetch-grant using the current time, so it needs no scheduled job. A lazy sweep marks expired consents `EXPIRED` for display.

Revocation doesn't claw back data an org already received. That's the same in AA, where `dataLife` governs retention. The UI says so plainly: "QuickLend received your data on 7 Dec. They must delete it by 6 Jan."

## Keys and request signing

- Each role instance has an **Ed25519 signing key**. Organisations also make a fresh X25519 key pair per fetch, and sources make one per response.
- Public keys are published at `GET /<role-path>/.well-known/jwks.json`. A static **directory** (`directory.json` in the repo, read at start-up) maps each participant id to its base URL, roles and allowed purposes. This stands in for AA's Central Registry.
- **Request signing** between roles: a detached JWS over the method, path, body hash, timestamp and nonce, in a header. The receiver rejects requests over 5 minutes old and nonces it has seen recently (stored in its own schema with a TTL). That way a captured request can't be replayed. This is the same idea as hookrelay's signed timestamps.
- Private keys come from environment variables (one per role) in production, and are generated into a gitignored `.env` on first local run.
- Key rotation is supported by `kid`: a role can publish two keys while switching. Rotating keys isn't a feature PR in the first version.

## Notifications to organisations

The consent manager tells an organisation about approvals, rejections, revocations and expiries. To avoid needing a worker:

- Each change appends a row to an **outbox** in `cm` in the same transaction as the status change.
- After commit, the consent manager tries to deliver it straight away (a signed `POST` to the org's webhook path), with a short timeout.
- Failed deliveries stay in the outbox and are retried with backoff whenever the app next handles any request, plus once on start-up.
- Organisations can also pull `GET /cm/events?after=<cursor>`, so nothing is lost if a webhook never arrives.

This is a deliberately small version of hookrelay. The README links to hookrelay for the full reliable-delivery treatment.

## Audit log

Every consent request, approval, rejection, fetch grant, revocation, expiry, source link and unlink is written to `cm.audit_log`. The table is **append-only**: the app's DB role has `INSERT` and `SELECT` only, and a trigger rejects `UPDATE` and `DELETE`.

Rows are **hash-chained**: each row stores `hash = SHA-256(prev_hash || canonical JSON of the row)`. A trigger does this, so no code path can skip it, and an advisory lock makes writers take turns so the chain never forks. `GET /cm/audit/verify` recomputes the chain and reports the first break. Anyone can call it and it reads the whole log, so an answer is reused for 10 seconds. It can't tell if the newest entries were removed or the whole chain was rewritten, so it also returns the entry count and the latest hash for anyone who wants to keep a copy. The person's "Activity" page shows their own entries in plain words. The verify endpoint and a test show that editing a row directly in SQL (as a superuser) is detected.

Entries never contain data values, only who, what, which fields, when and which consent.

## Auth

People and org staff sign in with email and password, reusing tradesim's design and code: scrypt, a short-lived access JWT in memory, a rotated refresh cookie with family revocation. The org staff accounts are seeded, one per org, with demo credentials on the login page. The consent manager and each org portal are separate sign-ins, because they're separate parties.

Role-to-role calls never use user tokens. They use request signing only.

## UI

Same design system as tradesim: tokens in `web/src/index.css` `@theme`, Plex type. It's one Vite app with three areas:

- **Person (consent manager):**
  - Home: linked sources, plus "pending requests" with a count.
  - Link a source: pick a source, enter the identifier, enter the code shown on screen.
  - Request detail / consent screen: who, why, fields in plain words, duration, retention, required items locked and optional items with checkboxes, approve or reject.
  - My consents: active and past consents, with revoke.
  - Activity: the audit trail in plain words, with a "verify integrity" badge.
- **Organisation portal** (switch between housing-scheme and quicklend):
  - New request.
  - Requests and their status (live through notifications, with polling as a fallback).
  - Received data, with an eligibility result: the scheme checks an income threshold and a state, and the lender shows average balance and a simple debt-to-income figure.
  - A retention countdown.
- **Landing:** explains the idea in one screen, shows the three roles as a diagram, links the YC request and AA, and gives demo credentials.

Every screen with simulated data carries a small "Simulated" label.

## Testing

- Server: `node:test` on real Postgres, with a schema set per test (tradesim's `server/test/db.ts` pattern). Role-to-role HTTP calls go to an in-process server on a random port.
- Must-have tests: field filtering (an unapproved field never leaves the source); revoked, expired and exhausted consents are refused; a revoke between opening a fetch session and a source's grant stops the grant; two concurrent fetch sessions on a one-time consent → exactly one opens; a one-time consent with two items returns both; an unticked optional item is absent from the artefact, listed in `declinedItems`, and its source refuses to release it; a request with no required item is rejected; tampered artefact or request signature → refused; replayed request → refused; wrong org presenting another org's artefact → refused; consent manager data-blindness scan; audit chain detects an edit; module-boundary and schema-permission tests; encryption round-trip and wrong-key failure.
- Web: Vitest + Testing Library for the consent screen, revoke flow and org portal.
- CI: GitHub Actions with a Postgres service, as in tradesim.

## Roadmap

One issue per daily PR, in order. Each one is small enough to land in a day. Visible milestones are marked ★.

1. Scaffold: workspaces, CI, Postgres, schema-per-role migrations, DB roles, boundary test.
2. Directory, keys, JWKS endpoints, request signing and replay protection.
3. Simulated sources: catalogue, seed data, link-with-code flow (API).
4. Person auth (sign-up/login) and org staff auth, reused from tradesim.
5. ★ Person UI: sign in, link sources, home.
6. Consent requests: purposes, org → consent manager request API, person inbox API.
7. Approval: artefact building and JWS signing, status machine.
8. ★ Consent screen UI (with optional-item checkboxes) and org "new request" screen (required/optional per item).
9. Fetch sessions and per-item grants at the consent manager (atomic validity check + count + audit).
10. Source fetch: verify, filter fields, encrypt to org; org decrypt and store.
11. ★ Org portal: received data, eligibility result (housing scheme).
12. Second org (quicklend) + bank source + transactions with date range.
13. Revoke, expiry, and the "my consents" screen. ★
14. Outbox notifications + events feed.
15. Audit log hash chain + verify endpoint + Activity screen. ★
16. Data life: retention sweep at the org, countdown in UI.
17. Landing page + README with diagram, "what's interesting here", simplifications vs AA.
18. Deploy (host chosen then), live link in README and on the profile. ★

Later, if wanted: periodic fetches, key rotation, a consent manager for two different people in one household (YC's "household" fact), and OTP as a second factor.

## Decisions worth revisiting

- Field-level scoping (stricter than AA).
- One-time and on-demand fetches only. Periodic fetches come later.
- Code shown on screen in place of SMS for source linking.
- Static directory file in place of a Central Registry.
- Outbox + retry-on-request + events feed in place of a worker.
- One fetch = one fetch session across all items. Counting per source would break a two-item one-time consent.
- "Data-blind" covers released facts, not link-time identifiers, as in AA.
- Same stack and design system as tradesim.

## Left to the builder

- Exact table columns, indexes and migration order.
- Seed data contents, beyond the shape and the deliberate mismatches above.
- Exact canonical JSON scheme for signing and hashing (use a published canonicalisation such as RFC 8785 or a sorted-keys scheme, consistently).
- UI layout details within the tradesim design system.
- Which free host, decided in the deploy PR within the constraints.
