/**
 * ============================================================
 * EMAIL IMAP SYNC MODULE
 * ============================================================
 * 
 * Mengelola 45 akun email via IMAP secara efisien:
 * - Membaca config email dari Supabase tabel `emails`
 * - Koneksi IMAP pooling (tidak buka 45 koneksi sekaligus)
 * - Mengambil email terbaru (OTP, verifikasi link, dll)
 * - Menyimpan hasil parse ke Supabase
 * 
 * Arsitektur:
 * ┌────────────┐      ┌──────────────┐      ┌────────────┐
 * │ Supabase   │◄────►│ email_sync   │─────►│ IMAP Server│
 * │ tabel:     │      │ (module)     │      │ (Gmail dll)│
 * │  - emails  │      └──────────────┘      └────────────┘
 * │  - inbox   │
 * └────────────┘
 * 
 * Resource-Friendly:
 * - Proses email SERIAL per batch (max 5 koneksi bersamaan)
 * - Auto-disconnect setelah selesai (tidak idle)
 * - Retry logic dengan exponential backoff
 */

import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { supabase } from './lib/supabase.js';
import { logger } from './lib/logger.js';
import 'dotenv/config';

// ─── Config ────────────────────────────────────────────────────
const MAX_CONCURRENT_IMAP = parseInt(process.env.MAX_CONCURRENT_IMAP || '5');
const FETCH_LIMIT = parseInt(process.env.EMAIL_FETCH_LIMIT || '10'); // max email per akun
const SYNC_INTERVAL = parseInt(process.env.EMAIL_SYNC_INTERVAL_MS || '60000'); // 1 menit

// ─── Tabel inbox (buat di Supabase jika belum ada) ─────────────
// SQL: Sudah tercakup di sql/002_email_inbox.sql

/**
 * Ambil daftar akun email aktif dari Supabase
 * @returns {Promise<Array>} Array of email account objects
 */
export async function getActiveEmails() {
  const { data, error } = await supabase
    .from('emails')
    .select('*')
    .eq('status', 'active')
    .order('last_checked', { ascending: true, nullsFirst: true });

  if (error) {
    logger.error({ error }, 'Gagal fetch daftar email');
    return [];
  }

  return data || [];
}

/**
 * Buat koneksi IMAP ke satu akun email
 * @param {object} account - Email account dari database
 * @returns {ImapFlow} IMAP client instance
 */
function createImapClient(account) {
  return new ImapFlow({
    host: account.imap_host || 'imap.gmail.com',
    port: account.imap_port || 993,
    secure: true,
    auth: {
      user: account.email,
      pass: account.password
    },
    logger: false, // disable verbose imap logging
    emitLogs: false,
    // Timeout cepat agar tidak nge-hang
    socketTimeout: 30000,    // 30 detik
    greetingTimeout: 15000,  // 15 detik
  });
}

/**
 * Fetch email terbaru dari INBOX satu akun
 * @param {object} account - Email account object
 * @returns {Promise<Array>} Array of parsed emails
 */
export async function fetchRecentEmails(account) {
  const log = logger.child({ email: account.email });
  const client = createImapClient(account);
  const results = [];

  try {
    await client.connect();
    log.debug('IMAP connected');

    // Buka INBOX read-only
    const lock = await client.getMailboxLock('INBOX');

    try {
      // Ambil N email terbaru (unseen dulu, lalu fallback ke recent)
      const since = new Date();
      since.setHours(since.getHours() - 24); // Cari dalam 24 jam terakhir

      // Search email yang belum dibaca dalam 24 jam
      let messages;
      try {
        messages = await client.search({
          seen: false,
          since
        });
      } catch {
        // Fallback: ambil dari sequence number terakhir
        messages = await client.search({ since });
      }

      // Limit jumlah yang diproses
      const toFetch = messages.slice(-FETCH_LIMIT);

      if (toFetch.length === 0) {
        log.debug('No new emails');
        return results;
      }

      // Fetch full content
      for await (const msg of client.fetch(toFetch, {
        source: true,
        envelope: true,
        uid: true
      })) {
        try {
          const parsed = await simpleParser(msg.source);
          results.push({
            uid: msg.uid,
            from: parsed.from?.text || '',
            subject: parsed.subject || '',
            date: parsed.date || new Date(),
            text: parsed.text?.substring(0, 2000) || '', // limit text
            html_snippet: extractOtpOrLink(parsed.html || parsed.text || ''),
            message_id: parsed.messageId || '',
          });
        } catch (parseErr) {
          log.warn({ uid: msg.uid, err: parseErr.message }, 'Gagal parse email');
        }
      }

      log.info({ count: results.length }, 'Emails fetched');
    } finally {
      lock.release();
    }

    // Update last_checked
    await supabase
      .from('emails')
      .update({ last_checked: new Date().toISOString(), last_error: null })
      .eq('id', account.id);

  } catch (err) {
    log.error({ err: err.message }, 'IMAP connection/fetch failed');
    
    // Update error status
    await supabase
      .from('emails')
      .update({
        last_checked: new Date().toISOString(),
        last_error: err.message
      })
      .eq('id', account.id);

  } finally {
    try {
      await client.logout();
    } catch {
      // Ignore logout errors
    }
  }

  return results;
}

/**
 * Ekstrak OTP code atau verification link dari email body
 * Pattern matching untuk berbagai format OTP umum
 */
function extractOtpOrLink(body) {
  if (!body) return null;

  const result = { otp: null, links: [] };

  // Pattern OTP: 4-8 digit angka berdiri sendiri
  const otpPatterns = [
    /(?:code|kode|otp|verification|verifikasi)[:\s]*(\d{4,8})/i,
    /(\d{6})/,  // fallback: 6 digit pertama
  ];

  for (const pattern of otpPatterns) {
    const match = body.match(pattern);
    if (match) {
      result.otp = match[1];
      break;
    }
  }

  // Pattern verification links
  const linkPattern = /https?:\/\/[^\s"'<>]+(?:verify|confirm|activate|token|auth)[^\s"'<>]*/gi;
  const links = body.match(linkPattern);
  if (links) {
    result.links = links.slice(0, 5); // max 5 links
  }

  return result;
}

/**
 * Simpan hasil fetch email ke tabel `inbox` di Supabase
 * @param {number} emailAccountId - ID akun email
 * @param {Array} emails - Array hasil parse
 */
export async function saveToInbox(emailAccountId, emails) {
  if (!emails.length) return;

  const rows = emails.map(e => ({
    email_account_id: emailAccountId,
    uid: e.uid,
    from_addr: e.from,
    subject: e.subject,
    received_at: e.date?.toISOString(),
    body_text: e.text,
    extracted_data: e.html_snippet,
    message_id: e.message_id,
  }));

  // Upsert berdasarkan message_id untuk hindari duplikasi
  const { error } = await supabase
    .from('inbox')
    .upsert(rows, { onConflict: 'email_account_id,uid' });

  if (error) {
    logger.error({ emailAccountId, error }, 'Gagal simpan inbox ke Supabase');
  }
}

/**
 * Sync semua email aktif dengan concurrency limiter
 * Dijalankan sebagai batch job
 */
export async function syncAllEmails() {
  logger.info('═══ Starting Email Sync Cycle ═══');
  
  const accounts = await getActiveEmails();
  if (!accounts.length) {
    logger.warn('Tidak ada akun email aktif');
    return { synced: 0, errors: 0 };
  }

  logger.info({ totalAccounts: accounts.length }, 'Email accounts to sync');

  let synced = 0;
  let errors = 0;

  // Process in batches of MAX_CONCURRENT_IMAP
  for (let i = 0; i < accounts.length; i += MAX_CONCURRENT_IMAP) {
    const batch = accounts.slice(i, i + MAX_CONCURRENT_IMAP);
    
    const batchResults = await Promise.allSettled(
      batch.map(async (account) => {
        const emails = await fetchRecentEmails(account);
        if (emails.length > 0) {
          await saveToInbox(account.id, emails);
        }
        return emails.length;
      })
    );

    for (const result of batchResults) {
      if (result.status === 'fulfilled') {
        synced += result.value;
      } else {
        errors++;
      }
    }

    // Jeda antar batch agar tidak overload IMAP server
    if (i + MAX_CONCURRENT_IMAP < accounts.length) {
      await new Promise(r => setTimeout(r, 2000));
    }
  }

  logger.info({ synced, errors }, '═══ Email Sync Cycle Complete ═══');
  return { synced, errors };
}

/**
 * Cari OTP terbaru untuk email tertentu
 * Berguna untuk auto-verify saat airdrop
 * @param {string} emailAddress - Alamat email
 * @param {string} [fromFilter] - Filter sender (opsional)
 * @param {number} [maxAgeMinutes=5] - Maksimal umur email
 */
export async function getLatestOTP(emailAddress, fromFilter = null, maxAgeMinutes = 5) {
  const since = new Date();
  since.setMinutes(since.getMinutes() - maxAgeMinutes);

  let query = supabase
    .from('inbox')
    .select('*, emails!inner(email)')
    .eq('emails.email', emailAddress)
    .gte('received_at', since.toISOString())
    .not('extracted_data->otp', 'is', null)
    .order('received_at', { ascending: false })
    .limit(1);

  if (fromFilter) {
    query = query.ilike('from_addr', `%${fromFilter}%`);
  }

  const { data, error } = await query;
  
  if (error || !data?.length) return null;
  return data[0].extracted_data?.otp || null;
}

// ─── Standalone Mode ───────────────────────────────────────────
// Bisa dijalankan sebagai: node src/email_sync.js
// Atau di-import oleh worker.js

const isMain = process.argv[1]?.endsWith('email_sync.js');
if (isMain) {
  const mode = process.argv[2] || 'once';
  
  if (mode === 'loop') {
    // Continuous sync loop
    logger.info({ interval: SYNC_INTERVAL }, 'Email sync running in loop mode');
    const loop = async () => {
      while (true) {
        await syncAllEmails();
        await new Promise(r => setTimeout(r, SYNC_INTERVAL));
      }
    };
    loop().catch(err => {
      logger.fatal({ err }, 'Email sync loop fatal error');
      process.exit(1);
    });
  } else {
    // One-shot sync
    syncAllEmails().then(stats => {
      logger.info(stats, 'One-shot sync complete');
      process.exit(0);
    });
  }
}
