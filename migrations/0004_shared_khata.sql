-- A khata can be shared with the person it is about: khata_links says with whom, khata_invites
-- holds open links and requests, and khata_by_peer marks the entries that person added.
CREATE TABLE IF NOT EXISTS khata_links (
  contact_id TEXT PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  peer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS khata_links_peer ON khata_links(peer_id);
CREATE TABLE IF NOT EXISTS khata_invites (
  contact_id TEXT PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  for_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS khata_invites_for ON khata_invites(for_user_id);
CREATE TABLE IF NOT EXISTS khata_by_peer (
  entry_id TEXT PRIMARY KEY REFERENCES khata(id) ON DELETE CASCADE
);
