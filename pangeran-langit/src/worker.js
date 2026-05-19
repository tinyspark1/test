/**
 * ============================================================
 * WORKER / MASTER - Main Entry Point
 * ============================================================
 * 
 * Arsitektur:
 * ┌─────────────────────────────────────────────────────────────┐
 * │  VPS 2 (Master/LA)        VPS 1 (Worker/SG)                │
 * │  ┌──────────────┐         ┌──────────────┐                 │
 * │  │  worker.js   │         │  worker.js   │                 │
 * │  │  role=master  │         │  role=worker │                 │
 * │  └──────┬───────┘         └──────┬───────┘                 │
 * │         │                        │                          │
 * │         ▼                        ▼                          │
 * │  ┌──────────────────────────────────────┐                  │
 * │  │   Supabase (PostgreSQL - Singapore)  │                  │
 * │  │   claim_wallets() + SKIP LOCKED      │                  │
 * │  └──────────────────────────────────────┘                  │
 * └─────────────────────────────────────────────────────────────┘
 * 
 * Master memiliki tugas tambahan:
 * - Menjalankan resetStaleLocks() setiap 5 menit
 * - Bisa menjalankan task headless browser (RAM 6GB)
 * 
 * Worker hanya:
 * - Poll queue → claim → process → release
 * - Task ringan: API calls, tx signing
 */

import 'dotenv/config';
import { claimBatch, releaseWallet, resetStaleLocks, logTask } from './queue/wallet_queue.js';
import { logger } from './lib/logger.js';

// ─── Config ────────────────────────────────────────────────────
const NODE_ID = process.env.NODE_ID || 'worker-unknown';
const NODE_ROLE = process.env.NODE_ROLE || 'worker';
const BATCH_SIZE = parseInt(process.env.BATCH_SIZE || '5');
const POLL_INTERVAL = parseInt(process.env.POLL_INTERVAL_MS || '3000');
const MAX_CONCURRENT = parseInt(process.env.MAX_CONCURRENT || '3');
const STALE_CHECK_INTERVAL = 5 * 60 * 1000; // 5 menit

let isRunning = true;
let activeTasks = 0;

// ─── Graceful Shutdown ─────────────────────────────────────────
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

function shutdown(signal) {
  logger.info({ signal }, 'Shutdown signal received, waiting for active tasks...');
  isRunning = false;
  
  const checkInterval = setInterval(() => {
    if (activeTasks === 0) {
      clearInterval(checkInterval);
      logger.info('All tasks completed. Shutting down gracefully.');
      process.exit(0);
    }
  }, 1000);

  // Force exit after 30s
  setTimeout(() => {
    logger.warn('Force shutdown after 30s timeout');
    process.exit(1);
  }, 30000);
}

// ─── Task Processor (DI-EXTEND sesuai kebutuhan) ───────────────
/**
 * Process satu wallet - ini adalah tempat logic airdrop dijalankan
 * @param {object} wallet - Wallet object dari database
 */
async function processWallet(wallet) {
  const log = logger.child({ walletId: wallet.id, network: wallet.network });
  
  activeTasks++;
  try {
    log.info('Processing wallet...');
    await logTask(wallet.id, 'airdrop_claim', NODE_ID, 'started');

    // ═══════════════════════════════════════════════════════
    // TODO: Implement actual airdrop logic per network di sini
    // Contoh:
    // if (wallet.network === 'evm') await processEVM(wallet);
    // if (wallet.network === 'solana') await processSolana(wallet);
    // ═══════════════════════════════════════════════════════

    // Placeholder: simulasi task 2-5 detik
    const duration = 2000 + Math.random() * 3000;
    await new Promise(r => setTimeout(r, duration));

    // Success → release sebagai 'done'
    await releaseWallet(wallet.id, 'done', `Processed by ${NODE_ID}`);
    await logTask(wallet.id, 'airdrop_claim', NODE_ID, 'success', { duration });
    log.info({ duration: Math.round(duration) }, 'Wallet processed successfully');

  } catch (err) {
    log.error({ err: err.message }, 'Task failed');
    
    // Gagal → release sebagai 'failed' (bisa di-retry nanti)
    await releaseWallet(wallet.id, 'failed', err.message);
    await logTask(wallet.id, 'airdrop_claim', NODE_ID, 'failed', {}, err.message);
  } finally {
    activeTasks--;
  }
}

// ─── Main Poll Loop ────────────────────────────────────────────
async function pollLoop() {
  logger.info({ NODE_ID, NODE_ROLE, BATCH_SIZE, POLL_INTERVAL, MAX_CONCURRENT }, 'Starting poll loop...');

  while (isRunning) {
    try {
      // Hanya claim jika slot concurrency tersedia
      const availableSlots = MAX_CONCURRENT - activeTasks;
      if (availableSlots <= 0) {
        await sleep(500);
        continue;
      }

      const batchSize = Math.min(BATCH_SIZE, availableSlots);
      const wallets = await claimBatch(NODE_ID, { limit: batchSize });

      if (wallets.length === 0) {
        // Tidak ada wallet ready, tunggu interval lebih lama
        logger.debug('No wallets in queue, sleeping...');
        await sleep(POLL_INTERVAL * 2);
        continue;
      }

      // Fire-and-forget concurrent processing
      for (const wallet of wallets) {
        processWallet(wallet); // intentionally not awaited
      }

      await sleep(POLL_INTERVAL);
    } catch (err) {
      logger.error({ err: err.message }, 'Poll loop error');
      await sleep(POLL_INTERVAL * 3); // backoff on error
    }
  }
}

// ─── Master: Stale Lock Cleaner ────────────────────────────────
async function masterScheduler() {
  if (NODE_ROLE !== 'master') return;

  logger.info('Master scheduler active: stale lock cleaner every 5 min');

  while (isRunning) {
    await sleep(STALE_CHECK_INTERVAL);
    try {
      const resetCount = await resetStaleLocks(10);
      if (resetCount > 0) {
        logger.info({ resetCount }, 'Master: cleaned stale locks');
      }
    } catch (err) {
      logger.error({ err: err.message }, 'Stale lock cleaner error');
    }
  }
}

// ─── Helpers ───────────────────────────────────────────────────
function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ─── Boot ──────────────────────────────────────────────────────
logger.info('═══════════════════════════════════════════');
logger.info(`  PANGERAN LANGIT - ${NODE_ROLE.toUpperCase()}`);
logger.info(`  Node: ${NODE_ID}`);
logger.info('═══════════════════════════════════════════');

// Jalankan semua loop secara parallel
Promise.all([
  pollLoop(),
  masterScheduler()
]).catch(err => {
  logger.fatal({ err }, 'Unhandled fatal error');
  process.exit(1);
});
