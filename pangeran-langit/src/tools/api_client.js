/**
 * ============================================================
 * API CLIENT - Direct HTTP Request Engine (Pengganti Browser)
 * ============================================================
 * 
 * Module ini menggantikan headless browser untuk task-task yang
 * sebenarnya bisa dilakukan via API call langsung:
 * 
 * ┌─────────────────────────────────────────────────────────────┐
 * │  BEFORE (Boros RAM ~500MB/instance):                        │
 * │  Puppeteer → Open browser → Navigate → Click → Wait        │
 * │                                                              │
 * │  AFTER (Hemat, ~5MB/request):                               │
 * │  fetch() + cookies + headers → Direct API endpoint          │
 * └─────────────────────────────────────────────────────────────┘
 * 
 * Fitur:
 * - Auto-retry dengan exponential backoff
 * - Rate limiting per platform
 * - Auto session refresh saat 401/403
 * - Proxy rotation support (opsional)
 * - Request fingerprint randomization
 */

import { sessionManager } from './session_manager.js';
import { logger } from '../lib/logger.js';

// ─── Rate Limiter (sliding window per platform) ────────────────
const rateLimits = new Map(); // platform → { timestamps: [], maxPerMinute }

const PLATFORM_LIMITS = {
  galxe: 30,      // 30 req/min
  layer3: 20,     // 20 req/min
  zealy: 15,      // 15 req/min
  intract: 20,
  taskon: 25,
  guild: 20,
  default: 10
};

/**
 * Rate limit check - sliding window algorithm
 */
function checkRateLimit(platform) {
  const limit = PLATFORM_LIMITS[platform] || PLATFORM_LIMITS.default;
  const now = Date.now();
  const windowMs = 60000; // 1 menit

  if (!rateLimits.has(platform)) {
    rateLimits.set(platform, []);
  }

  const timestamps = rateLimits.get(platform);
  
  // Hapus timestamp yang sudah di luar window
  while (timestamps.length > 0 && timestamps[0] < now - windowMs) {
    timestamps.shift();
  }

  if (timestamps.length >= limit) {
    const waitMs = timestamps[0] + windowMs - now;
    return { allowed: false, waitMs };
  }

  timestamps.push(now);
  return { allowed: true, waitMs: 0 };
}

/**
 * Main API request function dengan semua fitur proteksi
 * 
 * @param {object} options
 * @param {string} options.platform - Platform identifier
 * @param {string} options.url - Full API endpoint URL
 * @param {string} [options.method='GET'] - HTTP method
 * @param {object} [options.body] - Request body (auto JSON.stringify)
 * @param {object} [options.extraHeaders] - Additional headers
 * @param {string} [options.accountId='default'] - Account identifier
 * @param {number} [options.maxRetries=3] - Max retry attempts
 * @param {boolean} [options.skipRateLimit=false] - Skip rate limiting
 * @returns {Promise<{ok: boolean, status: number, data: any, headers: object}>}
 */
export async function apiRequest({
  platform,
  url,
  method = 'GET',
  body = null,
  extraHeaders = {},
  accountId = 'default',
  maxRetries = 3,
  skipRateLimit = false
}) {
  const log = logger.child({ platform, method, url: url.substring(0, 80) });

  // 1. Rate limit check
  if (!skipRateLimit) {
    const rateCheck = checkRateLimit(platform);
    if (!rateCheck.allowed) {
      log.warn({ waitMs: rateCheck.waitMs }, 'Rate limited, waiting...');
      await sleep(rateCheck.waitMs);
    }
  }

  // 2. Load session
  const session = await sessionManager.getSession(platform, accountId);
  if (!session) {
    throw new Error(`No valid session for ${platform}:${accountId}. Run session capture first.`);
  }

  // 3. Build headers
  const headers = {
    ...sessionManager.buildRequestHeaders(session),
    ...extraHeaders
  };

  if (body && method !== 'GET') {
    headers['Content-Type'] = 'application/json';
  }

  // 4. Execute with retry
  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const fetchOptions = {
        method,
        headers,
        redirect: 'follow'
      };

      if (body && method !== 'GET') {
        fetchOptions.body = typeof body === 'string' ? body : JSON.stringify(body);
      }

      const response = await fetch(url, fetchOptions);

      // Update cookies dari response
      await sessionManager.updateCookiesFromResponse(response, platform, accountId);

      // Handle auth errors
      if (response.status === 401 || response.status === 403) {
        log.warn({ status: response.status, attempt }, 'Auth error - session mungkin expired');
        
        if (attempt < maxRetries) {
          // Invalidate session, trigger re-auth di next attempt
          await sessionManager.invalidateSession(platform, accountId);
          await sleep(2000 * attempt);
          continue;
        }
      }

      // Handle rate limiting dari server
      if (response.status === 429) {
        const retryAfter = parseInt(response.headers.get('retry-after') || '60');
        log.warn({ retryAfter, attempt }, 'Server rate limited (429)');
        await sleep(retryAfter * 1000);
        continue;
      }

      // Parse response
      let data;
      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        data = await response.json();
      } else {
        data = await response.text();
      }

      if (!response.ok) {
        log.warn({ status: response.status, attempt }, 'Non-OK response');
        if (attempt < maxRetries && response.status >= 500) {
          await sleep(1000 * Math.pow(2, attempt));
          continue;
        }
      }

      return {
        ok: response.ok,
        status: response.status,
        data,
        headers: Object.fromEntries(response.headers.entries())
      };

    } catch (err) {
      lastError = err;
      log.error({ err: err.message, attempt }, 'Request failed');
      
      if (attempt < maxRetries) {
        const backoff = 1000 * Math.pow(2, attempt) + Math.random() * 1000;
        await sleep(backoff);
      }
    }
  }

  throw lastError || new Error(`Request failed after ${maxRetries} retries`);
}

/**
 * Shorthand GET
 */
export function apiGet(platform, url, opts = {}) {
  return apiRequest({ platform, url, method: 'GET', ...opts });
}

/**
 * Shorthand POST
 */
export function apiPost(platform, url, body, opts = {}) {
  return apiRequest({ platform, url, method: 'POST', body, ...opts });
}

// ─── Helper ────────────────────────────────────────────────────
function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}
