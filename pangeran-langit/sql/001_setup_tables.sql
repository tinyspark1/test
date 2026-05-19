-- ============================================================
-- PANGERAN LANGIT: Database Schema & RPC Functions
-- Jalankan di Supabase SQL Editor (Dashboard > SQL Editor)
-- ============================================================

-- 1. Tabel wallets (sudah ada, tambahkan kolom jika perlu)
ALTER TABLE wallets 
  ADD COLUMN IF NOT EXISTS locked_by TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ DEFAULT NULL;

-- Index untuk query queue
CREATE INDEX IF NOT EXISTS idx_wallets_queue 
  ON wallets (status, network) 
  WHERE status = 'ready';

CREATE INDEX IF NOT EXISTS idx_wallets_locked 
  ON wallets (status, locked_at) 
  WHERE status = 'processing';

-- 2. Tabel emails
CREATE TABLE IF NOT EXISTS emails (
  id BIGSERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL,
  imap_host TEXT DEFAULT 'imap.gmail.com',
  imap_port INT DEFAULT 993,
  status TEXT DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'error')),
  last_checked TIMESTAMPTZ,
  last_error TEXT,
  assigned_wallet_id BIGINT REFERENCES wallets(id),
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_emails_status ON emails (status);

-- 3. Tabel task_log (audit trail)
CREATE TABLE IF NOT EXISTS task_log (
  id BIGSERIAL PRIMARY KEY,
  wallet_id BIGINT REFERENCES wallets(id),
  task_type TEXT NOT NULL,
  node_id TEXT NOT NULL,
  status TEXT DEFAULT 'started' CHECK (status IN ('started', 'success', 'failed')),
  result JSONB DEFAULT '{}',
  error_message TEXT,
  started_at TIMESTAMPTZ DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_task_log_wallet ON task_log (wallet_id, task_type);

-- ============================================================
-- 4. RPC FUNCTION: claim_wallets (ATOMIC LOCK - Anti Race Condition)
-- 
-- Ini adalah INTI dari sistem anti-collision.
-- Menggunakan FOR UPDATE SKIP LOCKED agar 2 VPS yang
-- memanggil fungsi ini di milidetik yang sama TIDAK PERNAH
-- mendapat wallet yang sama.
-- ============================================================

CREATE OR REPLACE FUNCTION claim_wallets(
  p_node_id TEXT,
  p_network TEXT DEFAULT NULL,
  p_limit INT DEFAULT 5
)
RETURNS SETOF wallets
LANGUAGE plpgsql
AS $$
DECLARE
  claimed_ids BIGINT[];
BEGIN
  -- SELECT ... FOR UPDATE SKIP LOCKED = 
  -- Ambil baris yang BELUM dikunci oleh transaksi lain.
  -- Jika VPS lain sedang mengunci baris tsb, langsung SKIP (bukan wait).
  SELECT ARRAY_AGG(id) INTO claimed_ids
  FROM (
    SELECT id FROM wallets
    WHERE status = 'ready'
      AND (p_network IS NULL OR network = p_network)
    ORDER BY id ASC
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  ) sub;

  -- Jika tidak ada wallet tersedia
  IF claimed_ids IS NULL OR array_length(claimed_ids, 1) IS NULL THEN
    RETURN;
  END IF;

  -- Atomic update: ubah status + catat siapa yang mengunci
  UPDATE wallets
  SET 
    status = 'processing',
    locked_by = p_node_id,
    locked_at = now()
  WHERE id = ANY(claimed_ids);

  -- Return wallet yang berhasil diklaim
  RETURN QUERY
    SELECT * FROM wallets WHERE id = ANY(claimed_ids);
END;
$$;

-- ============================================================
-- 5. RPC FUNCTION: release_wallet (setelah task selesai/gagal)
-- ============================================================

CREATE OR REPLACE FUNCTION release_wallet(
  p_wallet_id BIGINT,
  p_new_status TEXT DEFAULT 'done',
  p_note TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE wallets
  SET 
    status = p_new_status,
    locked_by = NULL,
    locked_at = NULL,
    last_used = now(),
    note = COALESCE(p_note, note)
  WHERE id = p_wallet_id;
END;
$$;

-- ============================================================
-- 6. RPC: reset_stale_locks (pembersih wallet yang "stuck")
-- Jalankan periodik oleh Master setiap 5 menit
-- ============================================================

CREATE OR REPLACE FUNCTION reset_stale_locks(p_timeout_minutes INT DEFAULT 10)
RETURNS INT
LANGUAGE plpgsql
AS $$
DECLARE
  affected INT;
BEGIN
  UPDATE wallets
  SET 
    status = 'ready',
    locked_by = NULL,
    locked_at = NULL
  WHERE status = 'processing'
    AND locked_at < now() - (p_timeout_minutes || ' minutes')::INTERVAL;
  
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
