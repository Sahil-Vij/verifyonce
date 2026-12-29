# verifyonce

Prove facts about yourself once, at the source, then decide exactly who gets to see them, for how long, and take it back whenever you want.

A consent layer modelled on India's Account Aggregator framework and inspired by Y Combinator's [Plaid for Government Benefits](https://www.ycombinator.com/rfs) request. All data sources are simulated.

Work in progress. The design is in [docs/design.md](docs/design.md).

## Run it locally

Needs Node 24 and Docker.

```sh
docker compose up -d        # Postgres on port 5433
cp .env.example .env
npm install
npm run keys                # a signing key per participant and a JWT secret, written to .env
npm run migrate
npm run dev                 # API on http://localhost:4100
npm run dev:web             # web app on http://localhost:5173
npm test
```
