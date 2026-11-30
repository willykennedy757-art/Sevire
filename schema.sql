-- MiraFriends Server API 3.0.0
-- Schema aditivo e idempotente. Não contém DROP, TRUNCATE ou recriação de banco.
-- As tabelas mf_* existentes são reutilizadas; tabelas/colunas faltantes são acrescentadas.

CREATE TABLE IF NOT EXISTS mf_users (
  id BIGSERIAL PRIMARY KEY,
  username VARCHAR(32) NOT NULL UNIQUE,
  nickname VARCHAR(50) NOT NULL,
  email VARCHAR(180) UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  role VARCHAR(24) NOT NULL DEFAULT 'user',
  creator_badge BOOLEAN NOT NULL DEFAULT FALSE,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  bio TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  banner_url TEXT,
  miraculous VARCHAR(40),
  custom_miraculous_id VARCHAR(80),
  profile_visibility VARCHAR(20) NOT NULL DEFAULT 'public',
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS bio TEXT NOT NULL DEFAULT '';
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS banner_url TEXT;
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS avatar_media_type VARCHAR(40) NOT NULL DEFAULT 'image';
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS banner_media_type VARCHAR(40) NOT NULL DEFAULT 'image';
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS miraculous VARCHAR(40);
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS custom_miraculous_id VARCHAR(80);
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS profile_visibility VARCHAR(20) NOT NULL DEFAULT 'public';
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
ALTER TABLE mf_users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS mf_miraculous (
  id VARCHAR(80) PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  symbol VARCHAR(160) NOT NULL DEFAULT '✧',
  color VARCHAR(24) NOT NULL DEFAULT '#9b8cff',
  kwami_name VARCHAR(80),
  is_custom BOOLEAN NOT NULL DEFAULT FALSE,
  created_by BIGINT REFERENCES mf_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mf_miraculous ADD COLUMN IF NOT EXISTS symbol VARCHAR(160) NOT NULL DEFAULT '✧';
ALTER TABLE mf_miraculous ADD COLUMN IF NOT EXISTS color VARCHAR(24) NOT NULL DEFAULT '#9b8cff';
ALTER TABLE mf_miraculous ADD COLUMN IF NOT EXISTS kwami_name VARCHAR(80);
ALTER TABLE mf_miraculous ADD COLUMN IF NOT EXISTS is_custom BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE mf_miraculous ADD COLUMN IF NOT EXISTS created_by BIGINT REFERENCES mf_users(id) ON DELETE SET NULL;
ALTER TABLE mf_miraculous ADD COLUMN IF NOT EXISTS admin_id BIGSERIAL;
CREATE UNIQUE INDEX IF NOT EXISTS mf_miraculous_admin_id_idx ON mf_miraculous(admin_id);

CREATE TABLE IF NOT EXISTS mf_miraculous_assignments (
  id BIGSERIAL PRIMARY KEY,
  miraculous_id VARCHAR(80) NOT NULL REFERENCES mf_miraculous(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  holder_name VARCHAR(80),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(miraculous_id,user_id)
);
ALTER TABLE mf_miraculous_assignments ADD COLUMN IF NOT EXISTS holder_name VARCHAR(80);
ALTER TABLE mf_miraculous_assignments ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
CREATE INDEX IF NOT EXISTS mf_miraculous_assignments_active_idx ON mf_miraculous_assignments(miraculous_id,is_active);

CREATE TABLE IF NOT EXISTS mf_media (
  id VARCHAR(80) PRIMARY KEY,
  owner_id BIGINT REFERENCES mf_users(id) ON DELETE SET NULL,
  mime_type VARCHAR(100) NOT NULL,
  file_data BYTEA NOT NULL,
  visibility VARCHAR(20) NOT NULL DEFAULT 'public',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mf_media_owner_idx ON mf_media(owner_id,created_at DESC);

CREATE TABLE IF NOT EXISTS mf_posts (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '',
  media_url TEXT,
  media_type VARCHAR(20) NOT NULL DEFAULT 'none',
  post_type VARCHAR(20) NOT NULL DEFAULT 'post',
  visibility VARCHAR(20) NOT NULL DEFAULT 'public',
  media_id VARCHAR(80) REFERENCES mf_media(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mf_posts ADD COLUMN IF NOT EXISTS media_url TEXT;
ALTER TABLE mf_posts ADD COLUMN IF NOT EXISTS media_type VARCHAR(20) NOT NULL DEFAULT 'none';
ALTER TABLE mf_posts ADD COLUMN IF NOT EXISTS post_type VARCHAR(20) NOT NULL DEFAULT 'post';
ALTER TABLE mf_posts ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'public';
ALTER TABLE mf_posts ADD COLUMN IF NOT EXISTS media_id VARCHAR(80) REFERENCES mf_media(id) ON DELETE SET NULL;
ALTER TABLE mf_posts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS mf_posts_feed_idx ON mf_posts(created_at DESC);
CREATE INDEX IF NOT EXISTS mf_posts_user_idx ON mf_posts(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS mf_post_reactions (
  id BIGSERIAL PRIMARY KEY,
  post_id BIGINT NOT NULL REFERENCES mf_posts(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  reaction VARCHAR(20) NOT NULL DEFAULT 'like',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(post_id,user_id)
);
CREATE TABLE IF NOT EXISTS mf_post_comments (
  id BIGSERIAL PRIMARY KEY,
  post_id BIGINT NOT NULL REFERENCES mf_posts(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  parent_id BIGINT REFERENCES mf_post_comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mf_post_comments ADD COLUMN IF NOT EXISTS parent_id BIGINT REFERENCES mf_post_comments(id) ON DELETE CASCADE;
ALTER TABLE mf_post_comments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS mf_post_comments_idx ON mf_post_comments(post_id,created_at);
CREATE INDEX IF NOT EXISTS mf_post_comments_parent_idx ON mf_post_comments(parent_id);

CREATE TABLE IF NOT EXISTS mf_stories (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  media_url TEXT NOT NULL,
  media_type VARCHAR(20) NOT NULL DEFAULT 'image',
  caption TEXT NOT NULL DEFAULT '',
  visibility VARCHAR(20) NOT NULL DEFAULT 'public',
  media_id VARCHAR(80) REFERENCES mf_media(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mf_stories ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'public';
ALTER TABLE mf_stories ADD COLUMN IF NOT EXISTS media_id VARCHAR(80) REFERENCES mf_media(id) ON DELETE SET NULL;
ALTER TABLE mf_stories ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours');
-- Normaliza Stories antigos que tenham sido configurados para durar mais de 24h.
UPDATE mf_stories SET expires_at=created_at+INTERVAL '24 hours' WHERE expires_at>created_at+INTERVAL '24 hours';
CREATE INDEX IF NOT EXISTS mf_stories_expiry_idx ON mf_stories(expires_at);

CREATE TABLE IF NOT EXISTS mf_follows (
  follower_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  followed_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(follower_id,followed_id),
  CHECK(follower_id <> followed_id)
);

CREATE TABLE IF NOT EXISTS mf_conversations (
  id BIGSERIAL PRIMARY KEY,
  user_low_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  user_high_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  created_by BIGINT REFERENCES mf_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_low_id,user_high_id),
  CHECK(user_low_id < user_high_id)
);
CREATE TABLE IF NOT EXISTS mf_conversation_participants (
  conversation_id BIGINT NOT NULL REFERENCES mf_conversations(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  last_read_at TIMESTAMPTZ,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(conversation_id,user_id)
);
CREATE INDEX IF NOT EXISTS mf_conversation_participant_user_idx ON mf_conversation_participants(user_id,conversation_id);

CREATE TABLE IF NOT EXISTS mf_messages (
  id BIGSERIAL PRIMARY KEY,
  sender_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  recipient_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '',
  media_url TEXT,
  media_type VARCHAR(20) NOT NULL DEFAULT 'none',
  read_at TIMESTAMPTZ,
  conversation_id BIGINT REFERENCES mf_conversations(id) ON DELETE SET NULL,
  media_id VARCHAR(80) REFERENCES mf_media(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mf_messages ADD COLUMN IF NOT EXISTS conversation_id BIGINT REFERENCES mf_conversations(id) ON DELETE SET NULL;
ALTER TABLE mf_messages ADD COLUMN IF NOT EXISTS media_id VARCHAR(80) REFERENCES mf_media(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS mf_messages_conversation_idx ON mf_messages(conversation_id,created_at);
CREATE INDEX IF NOT EXISTS mf_messages_pair_idx ON mf_messages(sender_id,recipient_id,created_at);

-- Compatibilidade: mensagens diretas antigas permanecem na tabela mf_messages.
-- As conversas equivalentes são criadas/associadas sem remover nem reescrever o conteúdo.
INSERT INTO mf_conversations(user_low_id,user_high_id,created_by)
SELECT LEAST(sender_id,recipient_id),GREATEST(sender_id,recipient_id),MIN(sender_id)
FROM mf_messages
WHERE sender_id <> recipient_id
GROUP BY LEAST(sender_id,recipient_id),GREATEST(sender_id,recipient_id)
ON CONFLICT(user_low_id,user_high_id) DO NOTHING;
INSERT INTO mf_conversation_participants(conversation_id,user_id)
SELECT c.id,u.user_id
FROM mf_conversations c
CROSS JOIN LATERAL (VALUES(c.user_low_id),(c.user_high_id)) AS u(user_id)
ON CONFLICT(conversation_id,user_id) DO NOTHING;
UPDATE mf_messages m SET conversation_id=c.id
FROM mf_conversations c
WHERE m.conversation_id IS NULL
  AND LEAST(m.sender_id,m.recipient_id)=c.user_low_id
  AND GREATEST(m.sender_id,m.recipient_id)=c.user_high_id;

CREATE TABLE IF NOT EXISTS mf_notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  actor_id BIGINT REFERENCES mf_users(id) ON DELETE SET NULL,
  notification_type VARCHAR(40) NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mf_notifications_user_idx ON mf_notifications(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS mf_push_subscriptions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  subscription JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id,endpoint)
);

CREATE TABLE IF NOT EXISTS mf_kwami_chats (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  kwami_id VARCHAR(80) NOT NULL,
  message TEXT NOT NULL,
  sender VARCHAR(16) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mf_kwami_chats_user_idx ON mf_kwami_chats(user_id,kwami_id,created_at);
CREATE TABLE IF NOT EXISTS mf_conversation_kwami_chats (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES mf_conversations(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  sender VARCHAR(16) NOT NULL,
  miraculous VARCHAR(80),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mf_conversation_kwami_chats ADD COLUMN IF NOT EXISTS miraculous VARCHAR(80);

CREATE TABLE IF NOT EXISTS mf_miraculous_calls (
  id VARCHAR(80) PRIMARY KEY,
  caller_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'ringing',
  miraculous_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS mf_miraculous_call_participants (
  call_id VARCHAR(80) NOT NULL REFERENCES mf_miraculous_calls(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'invited',
  responded_at TIMESTAMPTZ,
  PRIMARY KEY(call_id,user_id)
);
CREATE TABLE IF NOT EXISTS mf_miraculous_call_signals (
  id BIGSERIAL PRIMARY KEY,
  call_id VARCHAR(80) NOT NULL REFERENCES mf_miraculous_calls(id) ON DELETE CASCADE,
  sender_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  target_user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  signal JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mf_miraculous_call_signals_idx ON mf_miraculous_call_signals(call_id,id);

CREATE TABLE IF NOT EXISTS mf_events (
  id BIGSERIAL PRIMARY KEY,
  creator_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  title VARCHAR(120) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  cover_url TEXT,
  visibility VARCHAR(20) NOT NULL DEFAULT 'public',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mf_events ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'public';
CREATE TABLE IF NOT EXISTS mf_event_attendees (
  event_id BIGINT NOT NULL REFERENCES mf_events(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'going',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(event_id,user_id)
);

CREATE TABLE IF NOT EXISTS mf_game_rooms (
  id BIGSERIAL PRIMARY KEY,
  room_code VARCHAR(6) NOT NULL UNIQUE,
  game_id VARCHAR(80) NOT NULL,
  host_user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  max_players INTEGER NOT NULL DEFAULT 8,
  visibility VARCHAR(20) NOT NULL DEFAULT 'public',
  status VARCHAR(20) NOT NULL DEFAULT 'lobby',
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mf_game_rooms_status_idx ON mf_game_rooms(status,game_id,created_at DESC);
CREATE TABLE IF NOT EXISTS mf_game_room_players (
  room_id BIGINT NOT NULL REFERENCES mf_game_rooms(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  ready BOOLEAN NOT NULL DEFAULT FALSE,
  score INTEGER NOT NULL DEFAULT 0,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(room_id,user_id)
);
CREATE TABLE IF NOT EXISTS mf_game_room_events (
  id BIGSERIAL PRIMARY KEY,
  room_id BIGINT NOT NULL REFERENCES mf_game_rooms(id) ON DELETE CASCADE,
  actor_id BIGINT REFERENCES mf_users(id) ON DELETE SET NULL,
  event_type VARCHAR(40) NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mf_game_room_events_idx ON mf_game_room_events(room_id,id);
CREATE TABLE IF NOT EXISTS mf_game_room_invites (
  id BIGSERIAL PRIMARY KEY,
  room_id BIGINT NOT NULL REFERENCES mf_game_rooms(id) ON DELETE CASCADE,
  inviter_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  invitee_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(room_id,invitee_id)
);
CREATE TABLE IF NOT EXISTS mf_game_scores (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  game_id VARCHAR(80) NOT NULL,
  score INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mf_game_scores_board_idx ON mf_game_scores(game_id,score DESC,created_at);

CREATE TABLE IF NOT EXISTS mf_reports (
  id BIGSERIAL PRIMARY KEY,
  reporter_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  target_type VARCHAR(20) NOT NULL,
  target_id BIGINT NOT NULL,
  reason VARCHAR(100) NOT NULL,
  submitted_content TEXT NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mf_reports ADD COLUMN IF NOT EXISTS review_note TEXT NOT NULL DEFAULT '';
ALTER TABLE mf_reports ADD COLUMN IF NOT EXISTS reviewed_by BIGINT REFERENCES mf_users(id) ON DELETE SET NULL;
ALTER TABLE mf_reports ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS mf_reports_status_idx ON mf_reports(status,created_at DESC);

CREATE TABLE IF NOT EXISTS mf_admin_audit (
  id BIGSERIAL PRIMARY KEY,
  actor_id BIGINT REFERENCES mf_users(id) ON DELETE SET NULL,
  action VARCHAR(80) NOT NULL,
  target VARCHAR(160) NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mf_admin_audit_created_idx ON mf_admin_audit(created_at DESC);

-- Etiquetas oficiais de perfil, atribuídas exclusivamente pela equipe no MiraDM.
CREATE TABLE IF NOT EXISTS mf_user_labels (
  user_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  label_key VARCHAR(40) NOT NULL,
  assigned_by BIGINT REFERENCES mf_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id,label_key)
);
CREATE INDEX IF NOT EXISTS mf_user_labels_key_idx ON mf_user_labels(label_key,user_id);


-- Full feature patch 3.0.0 (additive only)
-- MiraFriends Server 3.0.0 — expansão aditiva dos recursos
-- Seguro para reutilizar PostgreSQL existente: sem DROP, TRUNCATE ou recriação do banco.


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



CREATE INDEX IF NOT EXISTS mf_reports_review_queue_idx ON mf_reports(status,created_at DESC);


-- Chamadas diretas de voz/vídeo 1:1 (a mídia permanece P2P; o servidor armazena somente sinalização).
CREATE TABLE IF NOT EXISTS mf_direct_calls (
  id VARCHAR(36) PRIMARY KEY,
  caller_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  recipient_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  call_type VARCHAR(12) NOT NULL CHECK (call_type IN ('voice','video')),
  status VARCHAR(16) NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing','accepted','declined','missed','ended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  accepted_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (caller_id <> recipient_id)
);
CREATE INDEX IF NOT EXISTS mf_direct_calls_recipient_status_idx ON mf_direct_calls(recipient_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS mf_direct_calls_participant_status_idx ON mf_direct_calls(caller_id,recipient_id,status,created_at DESC);
CREATE TABLE IF NOT EXISTS mf_direct_call_signals (
  id BIGSERIAL PRIMARY KEY,
  call_id VARCHAR(36) NOT NULL REFERENCES mf_direct_calls(id) ON DELETE CASCADE,
  sender_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  target_id BIGINT NOT NULL REFERENCES mf_users(id) ON DELETE CASCADE,
  signal JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mf_direct_call_signals_target_idx ON mf_direct_call_signals(call_id,target_id,id);

