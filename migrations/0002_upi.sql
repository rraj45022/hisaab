-- Where each person wants to be paid. The server also creates this table by itself if it is
-- missing (see UPI_TABLE in src/index.js), because deploys from GitHub do not run migrations.
CREATE TABLE IF NOT EXISTS upi_ids (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  upi TEXT NOT NULL
);
