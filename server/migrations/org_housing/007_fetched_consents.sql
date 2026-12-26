-- What the person left out of a consent, noted when it's fetched. Without it, an item someone kept
-- private looks the same as one that failed to arrive.
CREATE TABLE fetched_consents (
  consent_id TEXT PRIMARY KEY,
  declined   JSONB NOT NULL
);
