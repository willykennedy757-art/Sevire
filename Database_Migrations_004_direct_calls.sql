BEGIN;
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
COMMIT;
