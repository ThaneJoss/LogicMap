-- One private R2 object per distinct file. No names, API keys or extracted text.
CREATE TABLE documents (
  hash TEXT PRIMARY KEY CHECK (length(hash) = 64),
  bytes INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND 52428800),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  writing_until INTEGER NOT NULL DEFAULT 0,
  deleting INTEGER NOT NULL DEFAULT 0 CHECK (deleting IN (0, 1))
) STRICT;
CREATE INDEX documents_created ON documents(created_at DESC);

-- A visit is one successful import. Only a digest of the short-lived token is stored.
CREATE TABLE visits (
  id TEXT PRIMARY KEY,
  token_hash TEXT UNIQUE NOT NULL,
  document_hash TEXT NOT NULL REFERENCES documents(hash) ON DELETE CASCADE,
  sentences_hash TEXT NOT NULL,
  sentence_count INTEGER NOT NULL,
  version TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX visits_document ON visits(document_hash);

CREATE TABLE activity (
  id INTEGER PRIMARY KEY,
  document_hash TEXT NOT NULL REFERENCES documents(hash) ON DELETE CASCADE,
  visit_id TEXT NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('import', 'restore', 'analyze', 'reuse', 'error')),
  start_index INTEGER NOT NULL,
  sentence_count INTEGER NOT NULL,
  status INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX activity_document ON activity(document_hash, id DESC);
CREATE INDEX activity_visit ON activity(visit_id);

-- Only server-produced, successful batches. A batch includes roots and orphans
-- even when it has no edges. Concurrent completions use the first saved graph.
CREATE TABLE relation_batches (
  document_hash TEXT NOT NULL REFERENCES documents(hash) ON DELETE CASCADE,
  sentences_hash TEXT NOT NULL,
  version TEXT NOT NULL,
  start_index INTEGER NOT NULL CHECK (start_index >= 0),
  sentence_count INTEGER NOT NULL CHECK (sentence_count BETWEEN 1 AND 12),
  graph TEXT NOT NULL CHECK (json_valid(graph)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (document_hash, sentences_hash, version, start_index)
) STRICT;

CREATE VIEW relations AS
SELECT b.document_hash, b.sentences_hash, b.version, b.start_index,
       e.value ->> '$.source' AS source, e.value ->> '$.target' AS target,
       e.value ->> '$.relation' AS relation, e.value ->> '$.label' AS label,
       e.value ->> '$.confidence' AS confidence, e.value ->> '$.primary' AS is_primary
FROM relation_batches b, json_each(b.graph, '$.edges') e;
