/**
 * ============================================================
 * SESSION MANAGER - Cookie/Header Harvester & Persistence
 * ============================================================
 * 
 * Strategi "API-Based Extension Tools":
 * Alih-alih selalu membuka headless browser (boros RAM),
 * kita SEKALI saja extract cookies & headers session dari browser,
 * lalu gunakan direct HTTP request untuk semua operasi berikutnya.
 * 
 * Workflow:
 * ┌──────────────────────────────────────────────────────────────┐
 * │  FASE 1 (Sekali/Jarang):                                    │
 * │  Browser → Login/Install Extension → Capture Session         │
 * │                                                              │
 * │  FASE 2 (Terus-menerus, HEMAT RAM):                         │
 * │  Node.js fetch() + captured cookies → Direct API calls       │
 * └──────────────────────────────────────────────────────────────┘
 * 
 * Session disimpan di Supabase tabel `sessions` agar:
 * - Bisa diakses oleh kedua VPS (Master & Worker)
 * - Persist meskipun VPS restart
 * - Auto-refresh token sebelum expired
 */

import { CookieJar, Cookie } from 'tough-cookie';
import setCookieParser from 'set-cookie-parser';
import { supabase } from '../lib/supabase.js';
import { logger } from '../lib/logger.js';

/**
 * Session object structure
 * @typedef {Object} SessionData
 * @property {string} platform - Platform name (e.g., 'galxe', 'layer3', 'zealy')
 * @property {Object} cookies - Serialized cookie jar
 * @property {Object} headers - Auth headers (Authorization, x-token, etc.)
 * @property {string} user_agent - User-Agent string
 * @property {number} expires_at - Unix timestamp kapan session expired
 * @property {Object} metadata - Extra data (wallet linked, tier, etc.)
 */

export class SessionManager {
  constructor() {
    this.sessions = new Map(); // cache in-memory: platform → SessionData
  }

  /**
   * Load session dari Supabase (dengan caching)
   * @param {string} platform - Platform identifier
   * @param {string} accountId - Account/wallet identifier
   * @returns {Promise<SessionData|null>}
   */
  async getSession(platform, accountId = 'default') {
    const cacheKey = `${platform}:${accountId}`;
    
    // Check memory cache dulu
    if (this.sessions.has(cacheKey)) {
      const cached = this.sessions.get(cacheKey);
      if (cached.expires_at > Date.now()) {
        return cached;
      }
      // Expired, hapus dari cache
      this.sessions.delete(cacheKey);
    }

    // Load dari Supabase
    const { data, error } = await supabase
      .from('sessions')
      .select('*')
      .eq('platform', platform)
      .eq('account_id', accountId)
      .single();

    if (error || !data) {
      logger.debug({ platform, accountId }, 'No session found');
      return null;
    }

    // Check expiry
    if (data.expires_at && new Date(data.expires_at).getTime() < Date.now()) {
      logger.warn({ platform }, 'Session expired, needs refresh');
      return null;
    }

    const session = {
      platform: data.platform,
      accountId: data.account_id,
      cookies: data.cookies,
      headers: data.headers,
      user_agent: data.user_agent,
      expires_at: new Date(data.expires_at).getTime(),
      metadata: data.metadata || {}
    };

    // Cache it
    this.sessions.set(cacheKey, session);
    return session;
  }

  /**
   * Simpan/Update session ke Supabase
   * Dipanggil setelah berhasil login via browser atau refresh token
   */
  async saveSession(platform, accountId, sessionData) {
    const row = {
      platform,
      account_id: accountId,
      cookies: sessionData.cookies,
      headers: sessionData.headers,
      user_agent: sessionData.user_agent || getDefaultUA(),
      expires_at: new Date(sessionData.expires_at).toISOString(),
      metadata: sessionData.metadata || {},
      updated_at: new Date().toISOString()
    };

    const { error } = await supabase
      .from('sessions')
      .upsert(row, { onConflict: 'platform,account_id' });

    if (error) {
      logger.error({ platform, error }, 'Gagal simpan session');
      throw error;
    }

    // Update cache
    const cacheKey = `${platform}:${accountId}`;
    this.sessions.set(cacheKey, { ...sessionData, platform, accountId });
    
    logger.info({ platform, accountId }, 'Session saved');
  }

  /**
   * Parse Set-Cookie headers dari response dan update session
   * @param {Response} response - fetch() response object
   * @param {string} platform
   * @param {string} accountId
   */
  async updateCookiesFromResponse(response, platform, accountId) {
    const setCookies = response.headers.raw?.()?.['set-cookie'] 
      || [response.headers.get('set-cookie')].filter(Boolean);
    
    if (!setCookies.length) return;

    const parsed = setCookieParser.parse(setCookies);
    const session = await this.getSession(platform, accountId);
    
    if (session) {
      const existingCookies = session.cookies || {};
      for (const cookie of parsed) {
        existingCookies[cookie.name] = cookie.value;
      }
      session.cookies = existingCookies;
      await this.saveSession(platform, accountId, session);
    }
  }

  /**
   * Build request headers dari stored session
   * Menggabungkan cookies + auth headers untuk direct API call
   */
  buildRequestHeaders(session) {
    const headers = {
      'User-Agent': session.user_agent || getDefaultUA(),
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Origin': getOriginForPlatform(session.platform),
      'Referer': getOriginForPlatform(session.platform) + '/',
      ...session.headers
    };

    // Build cookie string dari object
    if (session.cookies && typeof session.cookies === 'object') {
      headers['Cookie'] = Object.entries(session.cookies)
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    return headers;
  }

  /**
   * Invalidate session (force re-login)
   */
  async invalidateSession(platform, accountId = 'default') {
    const cacheKey = `${platform}:${accountId}`;
    this.sessions.delete(cacheKey);

    await supabase
      .from('sessions')
      .update({ expires_at: new Date(0).toISOString() })
      .eq('platform', platform)
      .eq('account_id', accountId);

    logger.info({ platform, accountId }, 'Session invalidated');
  }
}

// ─── Helpers ───────────────────────────────────────────────────

function getDefaultUA() {
  return 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
}

function getOriginForPlatform(platform) {
  const origins = {
    galxe: 'https://app.galxe.com',
    layer3: 'https://app.layer3.xyz',
    zealy: 'https://zealy.io',
    intract: 'https://www.intract.io',
    taskon: 'https://taskon.xyz',
    guild: 'https://guild.xyz',
  };
  return origins[platform] || 'https://unknown.platform';
}

// Singleton export
export const sessionManager = new SessionManager();
