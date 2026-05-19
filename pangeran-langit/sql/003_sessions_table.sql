-- ============================================================
-- PANGERAN LANGIT: Sessions Table (untuk API-based tools)
-- Jalankan di Supabase SQL Editor
-- ============================================================

CREATE TABLE IF NOT EXISTS sessions (
  id BIGSERIAL PRIMARY KEY,
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL DEFAULT 'default',
  cookies JSONB DEFAULT '{}',
  headers JSONB DEFAULT '{}',
  user_agent TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),

  UNIQUE(platform, account_id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_platform
  ON sessions (platform, account_id);

CREATE INDEX IF NOT EXISTS idx_sessions_expiry
  ON sessions (expires_at)
  WHERE expires_at > now();
