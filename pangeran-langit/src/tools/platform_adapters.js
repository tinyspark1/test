/**
 * ============================================================
 * PLATFORM ADAPTERS - API Endpoints per Airdrop Platform
 * ============================================================
 * 
 * Setiap platform airdrop punya API internal yang bisa di-hit
 * langsung tanpa browser. Module ini berisi adapter functions
 * untuk platform-platform umum.
 * 
 * Penggunaan:
 *   import { galxe, layer3 } from './platform_adapters.js';
 *   const campaigns = await galxe.getCampaigns(walletAddress);
 */

import { apiGet, apiPost } from './api_client.js';
import { logger } from '../lib/logger.js';


// ═══════════════════════════════════════════════════════════════
// GALXE ADAPTER
// API ditemukan dari reverse-engineering GraphQL endpoint
// ═══════════════════════════════════════════════════════════════

export const galxe = {
  BASE_URL: 'https://graphigo.prd.galaxy.eco/query',

  /**
   * Get user's campaign list
   */
  async getCampaigns(walletAddress) {
    const query = {
      operationName: 'SpaceAccessQuery',
      query: `query SpaceAccessQuery($address: String!) {
        addressInfo(address: $address) {
          id
          eligibleCredentials { id name }
        }
      }`,
      variables: { address: walletAddress }
    };

    const res = await apiPost('galxe', this.BASE_URL, query);
    return res.data?.data?.addressInfo || null;
  },

  /**
   * Claim quest/task reward
   */
  async claimTask(campaignId, credentialId) {
    const query = {
      operationName: 'PrepareParticipate',
      query: `mutation PrepareParticipate($input: PrepareParticipateInput!) {
        prepareParticipate(input: $input) {
          allow
          disallowReason
        }
      }`,
      variables: {
        input: { campaignId, credentials: [credentialId] }
      }
    };

    const res = await apiPost('galxe', this.BASE_URL, query);
    return res.data?.data?.prepareParticipate || null;
  },

  /**
   * Verify social task (Twitter follow, etc)
   */
  async verifySocialTask(credentialId) {
    const query = {
      operationName: 'VerifyCredential',
      query: `mutation VerifyCredential($input: VerifyCredentialInput!) {
        verifyCredential(input: $input) { eligible }
      }`,
      variables: { input: { credentialId } }
    };

    return apiPost('galxe', this.BASE_URL, query);
  }
};


// ═══════════════════════════════════════════════════════════════
// LAYER3 ADAPTER
// REST API pattern
// ═══════════════════════════════════════════════════════════════

export const layer3 = {
  BASE_URL: 'https://api.layer3.xyz/api/v1',

  /**
   * Get available quests
   */
  async getQuests(page = 1) {
    const url = `${this.BASE_URL}/quests?page=${page}&status=active`;
    const res = await apiGet('layer3', url);
    return res.data?.quests || [];
  },

  /**
   * Start a quest (mark as in-progress)
   */
  async startQuest(questId) {
    const url = `${this.BASE_URL}/quests/${questId}/start`;
    return apiPost('layer3', url, {});
  },

  /**
   * Submit quest completion
   */
  async completeQuest(questId, proofData = {}) {
    const url = `${this.BASE_URL}/quests/${questId}/complete`;
    return apiPost('layer3', url, proofData);
  },

  /**
   * Claim XP reward
   */
  async claimReward(questId) {
    const url = `${this.BASE_URL}/quests/${questId}/claim`;
    return apiPost('layer3', url, {});
  }
};

// ═══════════════════════════════════════════════════════════════
// GENERIC ADAPTER (template untuk platform baru)
// ═══════════════════════════════════════════════════════════════

export function createPlatformAdapter(platformName, baseUrl) {
  return {
    async get(endpoint, params = {}) {
      const qs = new URLSearchParams(params).toString();
      const url = `${baseUrl}${endpoint}${qs ? '?' + qs : ''}`;
      return apiGet(platformName, url);
    },

    async post(endpoint, body = {}) {
      const url = `${baseUrl}${endpoint}`;
      return apiPost(platformName, url, body);
    }
  };
}
