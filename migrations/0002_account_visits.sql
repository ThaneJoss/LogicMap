-- Keep anonymous imports unowned. Only new, authenticated visits get a subject.
ALTER TABLE visits ADD COLUMN user_id TEXT;
CREATE INDEX visits_user_time ON visits(user_id, created_at);
