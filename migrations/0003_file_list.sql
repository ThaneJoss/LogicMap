-- Display names belong to the uploader, never to the shared PDF or activity log.
CREATE TABLE document_names (
  user_id TEXT NOT NULL,
  document_hash TEXT NOT NULL REFERENCES documents(hash) ON DELETE CASCADE,
  name TEXT NOT NULL,
  PRIMARY KEY (user_id, document_hash)
) STRICT;

CREATE INDEX visits_user_document ON visits(user_id, document_hash);
