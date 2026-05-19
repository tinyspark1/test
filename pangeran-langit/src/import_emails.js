/**
 * ============================================================
 * IMPORT EMAILS - Bulk import akun email ke Supabase
 * ============================================================
 * 
 * Membaca file emails.json dan insert ke tabel `emails` di Supabase.
 * 
 * Format emails.json:
 * [
 *   { "email": "user1@gmail.com", "password": "app-pass-1" },
 *   { "email": "user2@gmail.com", "password": "app-pass-2", "imap_host": "imap.custom.com" }
 * ]
 * 
 * Jalankan: node src/import_emails.js ./data/emails.json
 */

import { readFileSync } from 'fs';
import { supabase } from './lib/supabase.js';
import { logger } from './lib/logger.js';
import 'dotenv/config';

const CHUNK_SIZE = 20; // 45 akun = 3 chunks max

async function importEmails(filePath) {
  logger.info({ filePath }, 'Reading emails file...');

  let accounts;
  try {
    const raw = readFileSync(filePath, 'utf-8');
    accounts = JSON.parse(raw);
  } catch (err) {
    logger.fatal({ err: err.message }, 'Gagal baca file emails');
    process.exit(1);
  }

  if (!Array.isArray(accounts)) {
    logger.fatal('Format file harus JSON Array');
    process.exit(1);
  }

  logger.info({ total: accounts.length }, 'Accounts loaded');

  // Normalize data
  const rows = accounts.map(acc => ({
    email: acc.email.trim().toLowerCase(),
    password: acc.password,
    imap_host: acc.imap_host || 'imap.gmail.com',
    imap_port: acc.imap_port || 993,
    status: 'active',
    metadata: acc.metadata || {}
  }));

  // Chunked upsert
  let inserted = 0;
  let skipped = 0;

  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    
    const { data, error } = await supabase
      .from('emails')
      .upsert(chunk, { 
        onConflict: 'email',
        ignoreDuplicates: true 
      })
      .select('id');

    if (error) {
      logger.error({ chunk_index: i, error }, 'Chunk insert error');
      skipped += chunk.length;
    } else {
      inserted += data?.length || 0;
      logger.info({ chunk: Math.floor(i / CHUNK_SIZE) + 1, inserted: data?.length }, 'Chunk imported');
    }
  }

  logger.info({ total: accounts.length, inserted, skipped }, '═══ Import Complete ═══');
}

// ─── Entry Point ───────────────────────────────────────────────
const filePath = process.argv[2] || './data/emails.json';
importEmails(filePath).catch(err => {
  logger.fatal({ err }, 'Import failed');
  process.exit(1);
});
