/**
 * UnifiedAgreementClient — 《统一账号服务协议》的在线获取与确认上报
 *
 * 为什么单独一个客户端
 * --------------------
 * 两份协议由**两个服务端**各记各的（策划 §一）：
 *   - 《图片工具箱用户服务协议》→ 图箱后端（走 IdentityClient 的业务后端桥接）
 *   - 《统一账号服务协议》    → Teaven Identity（本模块）
 * 两边的接口风格、鉴权方式、文本形态都不同，混在一个类里只会互相污染。
 *
 * 与 IdentityClient 的关系
 * ----------------------
 * token 与刷新逻辑只有一份（identity-sdk 持有），所以这里不自己存 token，
 * 而是从 IdentityClient 借：取 access token、401 时调它刷新后重试。
 * Identity SDK 0.3.4 还没有 agreement 方法（0.4.0 卡 t-mvz4aoud-aa6ol6 在做），
 * 因此这一层直接走 fetch；将来 SDK 内置后，只需把三个方法换成 SDK 调用，
 * 上层（AgreementService / AgreementGate）完全不用动。
 *
 * 文本与哈希
 * ---------
 * Identity 的 latest 接口下发协议全文与 SHA-256。客户端**复算校验**后才展示：
 * 复算值与声明值不一致说明传输被篡改或服务端产物过期，此时宁可报错也不能把
 * 一段没法对得上哈希的文本摆到用户面前让他勾选。
 * 校验通过后把文本缓存到 `unified_agreement_text_{version}`，供离线展示与
 * 降级判定使用（缓存不是举证依据，举证以 Identity 服务端记录为准）。
 */

import { sha256Hex } from './sha256.js';
import { writeUnifiedText, readUnifiedText, listUnifiedTextVersions } from './agreementCache.js';

const DEFAULT_IDENTITY_BASE = 'https://identity.moruteaven.com';

/**
 * 把后端返回的字段名归一化成客户端内部口径。
 * @param {object} data
 * @returns {object}
 */
function _normalizeLatest(data) {
  const source = data && typeof data === 'object' ? data : {};
  const content = typeof source.content === 'string'
    ? source.content
    : (typeof source.text === 'string' ? source.text : null);

  return {
    agreementType: source.agreementType || source.type || 'unified_account_agreement',
    agreementVersion: source.agreementVersion || source.version || null,
    contentHash: source.contentHash || source.hash || null,
    publishedAt: source.publishedAt || source.effectiveAt || null,
    viewUrl: source.viewUrl || null,
    content
  };
}

/**
 * 把「我的确认记录」归一化成客户端内部口径。
 * @param {object} data
 * @returns {object}
 */
function _normalizeMine(data) {
  const source = data && typeof data === 'object' ? data : {};
  const acceptedVersion = source.acceptedVersion || source.agreementVersion || null;
  const accepted = source.accepted === true || !!acceptedVersion;
  return {
    accepted,
    acceptedVersion,
    firstAcceptedAt: source.firstAcceptedAt || null,
    lastAcceptedAt: source.lastAcceptedAt || null,
    acceptCount: typeof source.acceptCount === 'number' ? source.acceptCount : (accepted ? 1 : 0)
  };
}

class UnifiedAgreementClient {
  /**
   * @param {object} [options]
   * @param {object} [options.identityClient] 复用其 token 与刷新能力
   * @param {string} [options.identityBaseUrl]
   * @param {Function} [options.fetchImpl] 测试用注入
   */
  constructor(options = {}) {
    this._identity = options.identityClient || null;
    this._baseUrl = String(
      options.identityBaseUrl
      || this._identity?.getIdentityBaseUrl?.()
      || DEFAULT_IDENTITY_BASE
    ).replace(/\/+$/, '');
    this._fetch = options.fetchImpl || ((...args) => fetch(...args));
  }

  /** Identity 服务地址。 */
  get baseUrl() {
    return this._baseUrl;
  }

  /** 当前 access token（没有则 null）。 */
  getAccessToken() {
    return this._identity?.getAccessToken?.() || null;
  }

  /**
   * 发一次请求并归一化响应。
   *
   * 401 → 调 IdentityClient 刷新 token 后重试一次（与 IdentityClient.uploadAvatar
   * 同一套模式）；仍失败则清 token 并抛 UNAUTHORIZED。
   *
   * @param {string} pathname
   * @param {object} [options]
   * @returns {Promise<object>} 响应 data
   */
  async _request(pathname, options = {}) {
    const { method = 'GET', body = null, auth = false } = options;
    const url = `${this._baseUrl}${pathname}`;

    const headers = { 'Content-Type': 'application/json' };
    const token = this.getAccessToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const send = () => this._fetch(url, {
      method,
      headers,
      body: body === null ? undefined : JSON.stringify(body)
    });

    let res = await send();
    let text = '';
    try {
      text = await res.text();
    } catch {
      text = '';
    }

    let data = null;
    if (text) {
      try {
        data = JSON.parse(text); 
      } catch {
        data = text; 
      }
    }

    if (res.status === 401 && auth) {
      try {
        await this._identity?.refresh?.();
      } catch {
        await this._identity?.clearTokens?.();
        throw { code: 'UNAUTHORIZED', message: '登录状态已失效，请重新登录', status: 401 };
      }
      const newToken = this.getAccessToken();
      if (newToken) {
        headers.Authorization = `Bearer ${newToken}`;
      }
      res = await send();
      try {
        text = await res.text();
      } catch {
        text = '';
      }
      if (text) {
        try {
          data = JSON.parse(text); 
        } catch {
          data = text; 
        }
      }
    }

    if (!res.ok) {
      throw {
        code: (data && typeof data === 'object' && data.code) || 'HTTP_ERROR',
        message: (data && typeof data === 'object' && data.message) || `HTTP ${res.status}`,
        status: res.status,
        data: data && typeof data === 'object' ? data.data : undefined
      };
    }

    if (data && typeof data === 'object' && typeof data.code === 'string') {
      if (data.code !== 'OK') {
        throw { code: data.code, message: data.message || '请求失败', status: res.status, data: data.data };
      }
      return data.data;
    }

    return data;
  }

  /**
   * 拉取当前生效的统一账号协议（版本 + 全文 + 哈希）。
   *
   * @param {string} [type]
   * @returns {Promise<object>} { agreementType, agreementVersion, contentHash, content, publishedAt, viewUrl }
   */
  async fetchLatestAgreement(type = 'unified_account_agreement') {
    const data = await this._request(`/agreements/latest?type=${encodeURIComponent(type)}`);
    const latest = _normalizeLatest(data);

    // 在线协议页地址：服务端没给就按 Identity 的协议页约定拼一个
    if (!latest.viewUrl && latest.agreementVersion) {
      latest.viewUrl = `${this._baseUrl}/agreements/view?type=${encodeURIComponent(type)}&version=${encodeURIComponent(latest.agreementVersion)}`;
    }

    // 复算校验：拉到的文本必须与声明的哈希对得上，否则不展示
    if (latest.content && latest.contentHash) {
      const actual = sha256Hex(latest.content);
      if (actual !== latest.contentHash) {
        throw {
          code: 'AGREEMENT_CONTENT_HASH_MISMATCH',
          message: '协议文本与内容哈希不一致，已停止展示',
          expected: latest.contentHash,
          actual
        };
      }
      writeUnifiedText(latest.agreementVersion, latest.content);
    }

    return latest;
  }

  /**
   * 查询当前用户对统一账号协议的确认状态。
   * @param {string} [type]
   * @returns {Promise<object>} { accepted, acceptedVersion, firstAcceptedAt, lastAcceptedAt, acceptCount }
   */
  async getMyAgreement(type = 'unified_account_agreement') {
    // 无 token 时 /agreements/me 必然返回 401 Missing token。
    // 未登录不发这个请求：既省一次无效网络往返，也避免后端 401 噪声。
    // 返回 null 表示「查不到服务端记录」，由 AgreementGate 走降级判定。
    if (!this.getAccessToken()) {
      return null;
    }
    const data = await this._request(`/agreements/me?type=${encodeURIComponent(type)}`, { auth: true });
    return _normalizeMine(data);
  }

  /**
   * 上报一次协议确认。
   * @param {object} params
   * @returns {Promise<object>}
   */
  async acceptAgreement({ type = 'unified_account_agreement', version, contentHash, platform, clientVersion } = {}) {
    const body = {
      agreementType: type,
      agreementVersion: version,
      contentHash,
      platform,
      clientVersion
    };
    return this._request('/agreements/acceptances', { method: 'POST', body, auth: true });
  }

  /**
   * 取本地缓存的统一账号协议文本。
   * @param {string} version
   * @returns {string|null}
   */
  getCachedText(version) {
    return readUnifiedText(version);
  }

  /**
   * 取本地缓存里最新的那份统一账号协议（离线降级用）。
   * @returns {{agreementVersion:string, content:string}|null}
   */
  getCachedLatest() {
    const versions = listUnifiedTextVersions();
    for (const version of versions) {
      const content = readUnifiedText(version);
      if (content) {
        return { agreementVersion: version, content };
      }
    }
    return null;
  }
}

export { UnifiedAgreementClient };
export default UnifiedAgreementClient;
