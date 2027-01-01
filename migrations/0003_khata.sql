-- A private record of money given to and received from people who need not use the app.
-- The server also creates these by itself if they are missing (src/schema.js).
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS contacts_user ON contacts(user_id);
CREATE TABLE IF NOT EXISTS khata (
  id TEXT PRIMARY KEY,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount <> 0),
  note TEXT NOT NULL,
  date TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS khata_contact ON khata(contact_id);
