/**
 * ============================================================
 * WALLET QUEUE MODULE - Sistem Antrian Anti Race Condition
 * ============================================================
 * 
 * Menggunakan Supabase RPC (PostgreSQL function) dengan
 * FOR UPDATE SKIP LOCKED untuk menjamin:
 * - VPS Master (LA) dan VPS Worker (SG) TIDAK PERNAH mengambil
 *   wallet yang sama meskipun memanggil di milidetik yang sama.
 * - Wallet yang "stuck" (crash/timeout) otomatis di-release.
 * 
 * Flow:
 * 1. claimBatch() → RPC claim_wallets → status: ready → processing
 * 2. processWallet() → jalankan task airdrop
 * 3. releaseWallet() → RPC release_wallet → status: done/failed/ready
 */

import { supabase } from '../lib/supabase.js';
import { logger } from '../lib/logger.js';

/**
 * Claim batch of wallets dari antrian (ATOMIC, anti-collision)
 * @param {string} nodeId - ID node yang mengklaim (e.g. "master-la-01")
 * @param {object} options
 * @param {string} [options.network] - Filter network spesifik (evm/solana/ton/sui/cosmos)
 * @param {number} [options.limit=5] - Jumlah wallet per batch
 * @returns {Promise<Array>} Array of wallet objects
 */
export async function claimBatch(nodeId, { network = null, limit = 5 } = {}) {
  const log = logger.child({ fn: 'claimBatch', nodeId });

  const { data, error } = await supabase.rpc('claim_wallets', {
    p_node_id: nodeId,
    p_network: network,
    p_limit: limit
  });

  if (error) {
    log.error({ error }, 'Gagal claim wallets dari queue');
    throw new Error(`claim_wallets RPC error: ${error.message}`);
  }

  log.info({ count: data?.length || 0 }, 'Wallets claimed');
  return data || [];
}

/**
 * Release wallet setelah task selesai
 * @param {number} walletId
 * @param {'done'|'failed'|'ready'} newStatus
 * @param {string} [note] - Catatan opsional
 */
export async function releaseWallet(walletId, newStatus = 'done', note = null) {
  const { error } = await supabase.rpc('release_wallet', {
    p_wallet_id: walletId,
    p_new_status: newStatus,
    p_note: note
  });

  if (error) {
    logger.error({ walletId, error }, 'Gagal release wallet');
    throw error;
  }

  logger.debug({ walletId, newStatus }, 'Wallet released');
}

/**
 * Reset wallet yang stuck (dipanggil oleh Master setiap N menit)
 * @param {number} timeoutMinutes - Batas waktu sebelum dianggap stuck
 * @returns {Promise<number>} Jumlah wallet yang di-reset
 */
export async function resetStaleLocks(timeoutMinutes = 10) {
  const { data, error } = await supabase.rpc('reset_stale_locks', {
    p_timeout_minutes: timeoutMinutes
  });

  if (error) {
    logger.error({ error }, 'Gagal reset stale locks');
    return 0;
  }

  if (data > 0) {
    logger.warn({ reset_count: data }, 'Stale locks telah di-reset');
  }
  return data;
}

/**
 * Log task ke tabel task_log (audit trail)
 */
export async function logTask(walletId, taskType, nodeId, status, result = {}, errorMsg = null) {
  const { error } = await supabase.from('task_log').insert({
    wallet_id: walletId,
    task_type: taskType,
    node_id: nodeId,
    status,
    result,
    error_message: errorMsg,
    completed_at: status !== 'started' ? new Date().toISOString() : null
  });

  if (error) {
    logger.error({ walletId, error }, 'Gagal insert task_log');
  }
}

/**
 * Get queue stats (untuk monitoring dashboard)
 */
export async function getQueueStats() {
  const { data, error } = await supabase
    .from('wallets')
    .select('status, network')
    .then(res => {
      if (res.error) throw res.error;
      const stats = {};
      for (const row of res.data) {
        const key = `${row.network}:${row.status}`;
        stats[key] = (stats[key] || 0) + 1;
      }
      return { data: stats, error: null };
    });

  return data;
}
