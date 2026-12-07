-- Somewhere for the participant to keep small facts about itself, such as when its seed data was loaded.
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
