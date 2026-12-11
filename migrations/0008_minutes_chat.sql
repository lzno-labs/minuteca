-- Asking for changes to the minutes as a conversation (docs/design/minutes-chat.md).

-- Each request and the model's reply, per meeting, oldest first by id (the newest 50 are kept).
-- minutes_id: the version the request was about. result_id: the version it produced or changed
-- (NULL when the model only answered). part: the heading of the part asked about, if any.
CREATE TABLE minutes_chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  minutes_id INTEGER,
  result_id INTEGER,
  part TEXT,
  request TEXT NOT NULL,
  reply TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX minutes_chat_meeting ON minutes_chat(meeting_id, id);

-- Per person: whether each change asked for becomes a new version (1) or changes the version in
-- place with undo (0), and how many versions of a meeting's minutes are kept (5, 10, 20 or 30).
ALTER TABLE users ADD COLUMN minutes_new_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN minutes_keep INTEGER NOT NULL DEFAULT 10;
