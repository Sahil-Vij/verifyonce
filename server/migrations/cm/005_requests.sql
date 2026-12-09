-- What an organisation asked a person for. Kept as asked: the signed consent (next) may hold fewer
-- items if the person unticks optional ones, so the two are separate records.
CREATE TABLE consent_requests (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  person_id      BIGINT NOT NULL REFERENCES people (id),
  purpose_code   TEXT NOT NULL,
  items          JSONB NOT NULL,
  fetch_type     TEXT NOT NULL CHECK (fetch_type IN ('ONETIME', 'ON_DEMAND')),
  max_fetches    INT NOT NULL CHECK (max_fetches BETWEEN 1 AND 10),
  duration_days  INT NOT NULL CHECK (duration_days BETWEEN 1 AND 365),
  data_life_days INT NOT NULL CHECK (data_life_days BETWEEN 1 AND 90),
  data_range     JSONB,
  status         TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at     TIMESTAMPTZ
);
CREATE INDEX consent_requests_person ON consent_requests (person_id, created_at DESC);
