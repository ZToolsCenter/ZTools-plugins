/**
 * AgreementHotUpdater — 图箱协议热更新（版本探测 + 按需拉取 + 覆盖本地）
 *
 * 用户决策（卡 t-mwz1n6b4-b61xjm）
 * --------------------------------
 * - 本地携带当前最新版作离线兜底与覆盖目标（generated 模块 + 运行时覆盖缓存）；
 * - 服务端公开最新版本号；启动只比对版本号：一致零流量，不一致才拉全文；
 * - 拉到全文复算 SHA-256，校验通过才覆盖本地运行时缓存，失败拒绝覆盖并报错；
 * - 版本真相源 = 服务端；TanStack Query 承载版本探测的缓存 / 去重 / 失效。
 *
 * 纪律
 * ----
 * - queryFn 复用 IdentityClient 的 _apiFetch 链路，不新增网络出口；
 * - queryKey 统一取 queryClient.QUERY_KEYS，避免各调用方手写字符串；
 * - generated 文件是构建期产物、运行时只读；覆盖目标是 agreementCache 里的
 *   运行时本地缓存键（image_toolbox_agreement_overlay）。
 */

import { QueryObserver } from '@tanstack/query-core';
import { getQueryClient, QUERY_KEYS, invalidateAgreementQueries } from '../cache/queryClient.js';
import { sha256Hex } from './sha256.js';
import {
  readImageToolboxOverlay,
  writeImageToolboxOverlay
} from './agreementCache.js';
import { IMAGE_TOOLBOX_AGREEMENT } from './generated/imageToolboxAgreement.js';

const IMAGE_TYPE = 'image_toolbox_agreement';

/** 启动周期内复用版本探测结果（5 分钟），避免同一启动反复请求。 */
const VERSION_STALE_TIME = 5 * 60 * 1000;

/** 热更新错误码（供 UI / 门禁识别）。 */
export const HOT_UPDATE_ERROR = {
  /** 全文复算哈希与接口声明不一致：拒绝覆盖 */
  HASH_MISMATCH: 'AGREEMENT_HOT_UPDATE_HASH_MISMATCH',
  /** latest 接口未下发全文：无法覆盖 */
  CONTENT_MISSING: 'AGREEMENT_HOT_UPDATE_CONTENT_MISSING'
};

/**
 * LF 归一化后计算 SHA-256（与服务端登记口径、generated 资源口径一致）。
 * @param {string} text
 * @returns {string}
 */
function normalizedHash(text) {
  return sha256Hex(String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n'));
}

class AgreementHotUpdater {
  /**
   * @param {object} options
   * @param {object} options.identityClient IdentityClient 实例（复用 _apiFetch 链路）
   */
  constructor(options = {}) {
    this._identity = options.identityClient || null;
    this._queryClient = getQueryClient();
  }

  /**
   * 取当前本地生效的图箱协议（运行时覆盖优先，构建期内置兜底）。
   * @returns {{version:string, contentHash:string, text:string, textSource:'overlay'|'builtin'}}
   */
  getLocalAgreement() {
    const overlay = readImageToolboxOverlay();
    if (overlay) {
      return {
        version: overlay.version,
        contentHash: overlay.contentHash || normalizedHash(overlay.text),
        text: overlay.text,
        textSource: 'overlay'
      };
    }
    return {
      version: IMAGE_TOOLBOX_AGREEMENT.version,
      contentHash: IMAGE_TOOLBOX_AGREEMENT.contentHash,
      text: IMAGE_TOOLBOX_AGREEMENT.text,
      textSource: 'builtin'
    };
  }

  /**
   * 启动探测：用 QueryObserver 订阅版本 query；版本一致则零全文请求；
   * 不一致才拉全文、校验哈希并覆盖本地，随后 invalidate 协议查询。
   *
   * @returns {Promise<{local:object, updated:boolean, error:object|null}>}
   */
  async start() {
    const local = this.getLocalAgreement();
    try {
      const version = await this._observeVersion();
      if (!version || !version.agreementVersion) {
        // 离线 / 接口不可用：用本地那份，不死锁
        return { local, updated: false, error: null };
      }
      if (version.agreementVersion === local.version) {
        // 本地已是最新：零全文流量
        return { local, updated: false, error: null };
      }

      // 版本不一致：第二个 query 拉全文（latest 现在带 content）
      const latest = await this._queryClient.fetchQuery({
        queryKey: QUERY_KEYS.agreementContent(version.agreementVersion),
        queryFn: async () => {
          const data = await this._identity?.fetchLatestAgreement?.(IMAGE_TYPE);
          if (!data || typeof data.content !== 'string') {
            throw { code: HOT_UPDATE_ERROR.CONTENT_MISSING, message: '协议最新版本未下发全文' };
          }
          return data;
        },
        staleTime: VERSION_STALE_TIME,
        retry: 1
      });

      const text = latest.content;
      const actualHash = normalizedHash(text);
      const expectedHash = version.contentHash || latest.contentHash;
      if (expectedHash && actualHash !== expectedHash) {
        // 校验失败：拒绝覆盖，保留本地，报错
        throw {
          code: HOT_UPDATE_ERROR.HASH_MISMATCH,
          message: '协议全文哈希校验失败，已拒绝覆盖本地',
          expectedHash,
          actualHash
        };
      }

      writeImageToolboxOverlay({
        version: version.agreementVersion,
        contentHash: actualHash,
        text
      });
      await invalidateAgreementQueries();
      return { local: this.getLocalAgreement(), updated: true, error: null };
    } catch (error) {
      // 任何失败都不覆盖本地；离线/异常由调用方按本地版本继续
      return { local, updated: false, error };
    }
  }

  /**
   * 用 QueryObserver 订阅版本 query，拿到数据即退订。
   * Query 缓存命中且未过期时零请求；并发调用共享同一 query 去重。
   * @returns {Promise<{agreementVersion:string|null, contentHash:string|null}>}
   */
  _observeVersion() {
    return new Promise((resolve, reject) => {
      const observer = new QueryObserver(this._queryClient, {
        queryKey: QUERY_KEYS.agreementVersion,
        queryFn: () => this._identity?.fetchAgreementVersion?.(IMAGE_TYPE),
        staleTime: VERSION_STALE_TIME,
        retry: 1
      });
      let settled = false;
      const unsubscribe = observer.subscribe((result) => {
        if (settled) {
          return;
        }
        if (result.isError) {
          settled = true;
          unsubscribe();
          reject(result.error);
          return;
        }
        if (result.data) {
          settled = true;
          unsubscribe();
          resolve(result.data);
        }
      });
    });
  }
}

export { AgreementHotUpdater, VERSION_STALE_TIME };
export default AgreementHotUpdater;
