/**
 * ============================================================
 * SESSION CAPTURE - Extract Session dari Browser (ONE-TIME)
 * ============================================================
 * 
 * Script ini hanya dijalankan SEKALI (atau saat session expired)
 * di VPS 2 (Master/LA yang punya RAM 6GB) untuk:
 * 
 * 1. Buka browser headless
 * 2. Login ke platform target
 * 3. Capture semua cookies & auth headers
 * 4. Simpan ke Supabase → bisa dipakai oleh semua VPS tanpa browser
 * 
 * PENTING: Setelah session tercapture, SEMUA operasi selanjutnya
 * dilakukan via apiClient.js (tanpa browser) → hemat RAM!
 * 
 * Jalankan: node src/tools/session_capture.js galxe
 * 
 * Alternatif TANPA headless browser (recommended):
 * - Manual export cookies dari browser desktop menggunakan extension
 *   "EditThisCookie" atau DevTools → copy as cURL
 * - Paste ke script ini via file JSON
 */

import { sessionManager } from './session_manager.js';
import { logger } from '../lib/logger.js';
import { readFileSync, existsSync } from 'fs';
import 'dotenv/config';

// ─── Method 1: Import dari file JSON (RECOMMENDED) ─────────────
/**
 * Import session dari file JSON yang di-export dari browser.
 * 
 * Format file (cookies_galxe.json):
 * {
 *   "cookies": {
 *     "session_id": "abc123...",
 *     "_ga": "GA1.2.xxx",
 *     "token": "eyJhbG..."
 *   },
 *   "headers": {
 *     "Authorization": "Bearer eyJhbG...",
 *     "x-csrf-token": "xxx"
 *   },
 *   "expires_in_hours": 24
 * }
 * 
 * Cara dapat data ini:
 * 1. Buka DevTools (F12) di browser
 * 2. Tab Network → lakukan aksi di website
 * 3. Klik salah satu request API → Headers tab
 * 4. Copy semua cookies dan authorization headers
 * 5. Simpan ke JSON file dengan format di atas
 */
async function importFromFile(platform, filePath) {
  const log = logger.child({ platform, method: 'file_import' });

  if (!existsSync(filePath)) {
    log.error({ filePath }, 'Session file not found');
    log.info('Format yang dibutuhkan:');
    log.info(JSON.stringify({
      cookies: { session_id: "...", token: "..." },
      headers: { Authorization: "Bearer ...", "x-csrf-token": "..." },
      expires_in_hours: 24
    }, null, 2));
    process.exit(1);
  }

  const raw = readFileSync(filePath, 'utf-8');
  const sessionFile = JSON.parse(raw);

  const expiresInMs = (sessionFile.expires_in_hours || 24) * 60 * 60 * 1000;

  await sessionManager.saveSession(platform, 'default', {
    cookies: sessionFile.cookies || {},
    headers: sessionFile.headers || {},
    user_agent: sessionFile.user_agent || undefined,
    expires_at: Date.now() + expiresInMs,
    metadata: sessionFile.metadata || {}
  });

  log.info({ platform, expiresIn: `${sessionFile.expires_in_hours || 24}h` }, 
    '✓ Session imported successfully from file');
}

// ─── Method 2: Import dari cURL command ────────────────────────
/**
 * Parse "Copy as cURL" dari browser DevTools
 * Paste output ke file .txt lalu jalankan:
 * node src/tools/session_capture.js galxe --curl ./curl_command.txt
 */
function parseCurlCommand(curlString) {
  const headers = {};
  const cookies = {};

  // Extract headers (-H flags)
  const headerRegex = /-H\s+'([^:]+):\s*([^']+)'/g;
  let match;
  while ((match = headerRegex.exec(curlString)) !== null) {
    const [, key, value] = match;
    if (key.toLowerCase() === 'cookie') {
      // Parse cookie string
      value.split(';').forEach(part => {
        const [k, ...v] = part.trim().split('=');
        if (k) cookies[k.trim()] = v.join('=').trim();
      });
    } else {
      headers[key] = value;
    }
  }

  return { cookies, headers };
}

async function importFromCurl(platform, filePath) {
  const log = logger.child({ platform, method: 'curl_import' });

  const curlString = readFileSync(filePath, 'utf-8');
  const { cookies, headers } = parseCurlCommand(curlString);

  // Filter headers yang relevan saja
  const relevantHeaders = {};
  const keepHeaders = ['authorization', 'x-csrf-token', 'x-token', 'x-api-key', 'x-session'];
  for (const [key, value] of Object.entries(headers)) {
    if (keepHeaders.includes(key.toLowerCase())) {
      relevantHeaders[key] = value;
    }
  }

  await sessionManager.saveSession(platform, 'default', {
    cookies,
    headers: relevantHeaders,
    user_agent: headers['User-Agent'] || headers['user-agent'],
    expires_at: Date.now() + (24 * 60 * 60 * 1000), // 24h default
    metadata: { source: 'curl_import' }
  });

  log.info({ 
    platform, 
    cookieCount: Object.keys(cookies).length,
    headerCount: Object.keys(relevantHeaders).length 
  }, '✓ Session imported from cURL');
}

// ─── Method 3: Headless Browser (HANYA di VPS 2 - Master/LA) ───
/**
 * CATATAN: Method ini membutuhkan puppeteer (install terpisah)
 * Hanya dijalankan di VPS 2 yang punya 6GB RAM.
 * 
 * npm install puppeteer (di VPS 2 saja)
 * 
 * Logic pseudo-code:
 * 1. Launch browser dengan profile directory (agar session persist)
 * 2. Navigate ke login page
 * 3. Inject credentials / wait for manual login
 * 4. Intercept network → capture all cookies + auth headers
 * 5. Save ke Supabase via sessionManager
 * 6. Close browser → free RAM
 */
async function captureViaBrowser(platform) {
  const log = logger.child({ platform, method: 'browser_capture' });

  log.warn('═══════════════════════════════════════════════════════════');
  log.warn('Browser capture belum di-implement di module ini.');
  log.warn('Gunakan salah satu alternatif:');
  log.warn('');
  log.warn('1. [RECOMMENDED] Export cookies via browser DevTools:');
  log.warn('   → node src/tools/session_capture.js <platform> --file ./session.json');
  log.warn('');
  log.warn('2. Copy as cURL dari Network tab:');
  log.warn('   → node src/tools/session_capture.js <platform> --curl ./curl.txt');
  log.warn('');
  log.warn('3. Implement puppeteer capture di file terpisah (VPS 2 only)');
  log.warn('═══════════════════════════════════════════════════════════');
  
  process.exit(1);
}

// ─── CLI Entry Point ───────────────────────────────────────────
const args = process.argv.slice(2);
const platform = args[0];
const method = args[1] || '--file'; // default to file import
const filePath = args[2];

if (!platform) {
  console.log(`
╔══════════════════════════════════════════════════════════════╗
║  SESSION CAPTURE - Pangeran Langit                          ║
╠══════════════════════════════════════════════════════════════╣
║                                                              ║
║  Usage:                                                      ║
║    node session_capture.js <platform> [method] [file]        ║
║                                                              ║
║  Methods:                                                    ║
║    --file <path>   Import dari JSON file (recommended)       ║
║    --curl <path>   Parse dari cURL command file              ║
║    --browser       Headless browser capture (VPS 2 only)     ║
║                                                              ║
║  Platforms: galxe, layer3, zealy, intract, taskon, guild     ║
║                                                              ║
║  Examples:                                                   ║
║    node session_capture.js galxe --file ./sessions/galxe.json║
║    node session_capture.js layer3 --curl ./curl_layer3.txt   ║
║                                                              ║
╚══════════════════════════════════════════════════════════════╝
  `);
  process.exit(0);
}

// Dispatch
(async () => {
  try {
    switch (method) {
      case '--file':
        await importFromFile(platform, filePath || `./sessions/${platform}.json`);
        break;
      case '--curl':
        await importFromCurl(platform, filePath || `./sessions/${platform}_curl.txt`);
        break;
      case '--browser':
        await captureViaBrowser(platform);
        break;
      default:
        logger.error({ method }, 'Unknown method');
        process.exit(1);
    }
  } catch (err) {
    logger.fatal({ err }, 'Session capture failed');
    process.exit(1);
  }
})();
