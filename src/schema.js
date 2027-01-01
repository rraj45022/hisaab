// Tables added after the first release. Deploys from GitHub do not run migrations, so the
// server creates these when it finds one missing. Keep in step with migrations/ (a test checks).
export const UPGRADES = [
  'CREATE TABLE IF NOT EXISTS upi_ids ( user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, upi TEXT NOT NULL )',
  'CREATE TABLE IF NOT EXISTS contacts ( id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, phone TEXT, created_at INTEGER NOT NULL )',
  'CREATE INDEX IF NOT EXISTS contacts_user ON contacts(user_id)',
  'CREATE TABLE IF NOT EXISTS khata ( id TEXT PRIMARY KEY, contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, amount INTEGER NOT NULL CHECK (amount <> 0), note TEXT NOT NULL, date TEXT NOT NULL, created_at INTEGER NOT NULL )',
  'CREATE INDEX IF NOT EXISTS khata_contact ON khata(contact_id)',
  'CREATE TABLE IF NOT EXISTS khata_links ( contact_id TEXT PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE, peer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE )',
  'CREATE INDEX IF NOT EXISTS khata_links_peer ON khata_links(peer_id)',
  'CREATE TABLE IF NOT EXISTS khata_invites ( contact_id TEXT PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, for_user_id TEXT REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL )',
  'CREATE INDEX IF NOT EXISTS khata_invites_for ON khata_invites(for_user_id)',
  'CREATE TABLE IF NOT EXISTS khata_by_peer ( entry_id TEXT PRIMARY KEY REFERENCES khata(id) ON DELETE CASCADE )',
];
