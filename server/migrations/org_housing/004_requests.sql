-- The organisation's own copy of what it asked for, so the portal can list its requests.
CREATE TABLE requests (
  request_id     TEXT PRIMARY KEY,
  person_handle  TEXT NOT NULL,
  purpose_code   TEXT NOT NULL,
  items          JSONB NOT NULL,
  fetch_type     TEXT NOT NULL,
  max_fetches    INT NOT NULL,
  duration_days  INT NOT NULL,
  data_life_days INT NOT NULL,
  data_range     JSONB,
  status         TEXT NOT NULL DEFAULT 'PENDING',
  created_by     BIGINT NOT NULL REFERENCES staff (id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX requests_created ON requests (created_at DESC);
