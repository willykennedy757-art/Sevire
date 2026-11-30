-- MiraFriends Server 3.0.0 — expansão aditiva dos recursos
-- Seguro para reutilizar PostgreSQL existente: sem DROP, TRUNCATE ou recriação do banco.
BEGIN;

ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ;
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS suspension_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS suspension_source VARCHAR(30);
CREATE INDEX IF NOT EXISTS mf_users_presence_idx ON mf_users(last_seen_at DESC) WHERE is_active=TRUE;

ALTER TABLE mf_reports ADD COLUMN IF NOT EXISTS is_valid BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS mf_reports_target_valid_idx ON mf_reports(target_type,target_id,is_valid,created_at DESC);

CREATE TABLE IF NOT EXISTS mf_moderation_actions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  action_type VARCHAR(30) NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  report_id BIGINT REFERENCES mf_reports(id) ON DELETE SET NULL,
  actor_id BIGINT REFERENCES mf_users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mf_moderation_actions_user_idx ON mf_moderation_actions(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS mf_follow_requests (
  id BIGSERIAL PRIMARY KEY,
  requester_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  target_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  UNIQUE(requester_id,target_id),
  CHECK(requester_id <> target_id)
);
CREATE INDEX IF NOT EXISTS mf_follow_requests_target_idx ON mf_follow_requests(target_id,status,created_at DESC);

CREATE TABLE IF NOT EXISTS mf_official_accounts (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL UNIQUE REFERENCES mf_users(id) ON DELETE CASCADE,
  display_name VARCHAR(80) NOT NULL,
  managed_by BIGINT REFERENCES mf_users(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  disabled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS mf_official_accounts_active_idx ON mf_official_accounts(is_active,created_at DESC);

ALTER TABLE mf_media ADD COLUMN IF NOT EXISTS backup_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS mf_media_backup_ref_idx ON mf_media(owner_id,backup_ref) WHERE backup_ref IS NOT NULL;
ALTER TABLE mf_post_comments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE mf_stories ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours');
-- Stories antigos acima de 24 horas são normalizados sem apagar o registro.
UPDATE mf_stories SET expires_at=created_at+INTERVAL '24 hours' WHERE expires_at>created_at+INTERVAL '24 hours';
CREATE INDEX IF NOT EXISTS mf_stories_expiry_idx ON mf_stories(expires_at);

ALTER TABLE mf_posts ADD COLUMN IF NOT EXISTS backup_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS mf_posts_backup_ref_idx ON mf_posts(user_id,backup_ref) WHERE backup_ref IS NOT NULL;
ALTER TABLE mf_stories ADD COLUMN IF NOT EXISTS backup_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS mf_stories_backup_ref_idx ON mf_stories(user_id,backup_ref) WHERE backup_ref IS NOT NULL;
ALTER TABLE mf_post_comments ADD COLUMN IF NOT EXISTS backup_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS mf_post_comments_backup_ref_idx ON mf_post_comments(user_id,backup_ref) WHERE backup_ref IS NOT NULL;
ALTER TABLE mf_post_reactions ADD COLUMN IF NOT EXISTS backup_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS mf_post_reactions_backup_ref_idx ON mf_post_reactions(user_id,backup_ref) WHERE backup_ref IS NOT NULL;

ALTER TABLE mf_messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
ALTER TABLE mf_messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE mf_messages ADD COLUMN IF NOT EXISTS backup_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS mf_messages_backup_ref_idx ON mf_messages(sender_id,backup_ref) WHERE backup_ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS mf_message_hidden_for (
  message_id BIGINT NOT NULL REFERENCES mf_messages(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(message_id,user_id)
);

ALTER TABLE mf_miraculous_calls ADD COLUMN IF NOT EXISTS call_type VARCHAR(12) NOT NULL DEFAULT 'voice';
ALTER TABLE mf_miraculous_calls ADD COLUMN IF NOT EXISTS missed_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS mf_user_preferences (
  user_id BIGINT PRIMARY KEY REFERENCES mf_users(id) ON DELETE CASCADE,
  preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mf_user_labels (
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  label_key VARCHAR(40) NOT NULL,
  assigned_by BIGINT REFERENCES mf_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id,label_key)
);
CREATE INDEX IF NOT EXISTS mf_user_labels_key_idx ON mf_user_labels(label_key,user_id);

CREATE INDEX IF NOT EXISTS mf_reports_review_queue_idx ON mf_reports(status,created_at DESC);

COMMIT;
