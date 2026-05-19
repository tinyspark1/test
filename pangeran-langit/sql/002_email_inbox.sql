-- ============================================================
-- PANGERAN LANGIT: Email Inbox Table
-- Jalankan di Supabase SQL Editor setelah 001_setup_tables.sql
-- ============================================================

-- Tabel inbox: menyimpan email yang sudah di-fetch via IMAP
CREATE TABLE IF NOT EXISTS inbox (
  id BIGSERIAL PRIMARY KEY,
  email_account_id BIGINT REFERENCES emails(id) ON DELETE CASCADE,
  uid INT NOT NULL,
  message_id TEXT,
  from_addr TEXT,
  subject TEXT,
  body_text TEXT,
  received_at TIMESTAMPTZ,
  extracted_data JSONB DEFAULT '{}',  -- {otp: "123456", links: [...]}
  is_used BOOLEAN DEFAULT false,       -- sudah dipakai untuk verifikasi?
  created_at TIMESTAMPTZ DEFAULT now(),
  
  -- Unique per akun + UID agar tidak duplikat
  UNIQUE(email_account_id, uid)
);

-- Index untuk lookup cepat OTP
CREATE INDEX IF NOT EXISTS idx_inbox_otp_lookup 
  ON inbox (email_account_id, received_at DESC) 
  WHERE is_used = false;

CREATE INDEX IF NOT EXISTS idx_inbox_recent
  ON inbox (received_at DESC);

-- ============================================================
-- Helper: bulk import email accounts dari JSON/CSV
-- ============================================================

-- Contoh insert manual (atau gunakan import script):
-- INSERT INTO emails (email, password, imap_host, imap_port) VALUES
--   ('account1@gmail.com', 'app-password-1', 'imap.gmail.com', 993),
--   ('account2@gmail.com', 'app-password-2', 'imap.gmail.com', 993);
