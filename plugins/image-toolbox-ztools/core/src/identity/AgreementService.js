/**
 * AgreementService — 协议确认的编排层
 *
 * 职责边界
 * --------
 * 它把「两个服务端 + 一份内置文本 + 一份本地缓存」拼成一次可展示的判定结果，
 * 并在用户勾选后把确认记录分别报给对应的服务端。三种能力各有归属：
 *
 *   IdentityClient          图箱后端（图箱协议：版本查询 / 确认记录 / 上报）
 *   UnifiedAgreementClient  Teaven Identity（统一账号协议：同上，另含文本缓存）
 *   AgreementGate           纯判定规则（不碰网络、不碰存储）
 *   agreementCache          本地缓存读写（仅降级依据）
 *
 * 本模块不碰 DOM，也不直接读宿主对象——hostAdapter 只用来取
 * `platform.id` 与 `platform.appVersion`（策划 §6 要求上报口径来自 HostAdapter）。
 *
 * 降级与补偿（策划 §6.2）
 * ---------------------
 * - 任一接口失败都**不阻断本地编辑**：判定退到「内置文本 + 本地缓存」，
 *   结论是 offline-fallback，由 UI 决定「暂不，仅使用本地功能」。
 * - 恢复联网后补偿上报：上报请求如果是网络类失败（没有 HTTP status），
 *   记录进 `agreement_pending_acceptances`，下次 check 时幂等重试。
 * - 409 不自愈于本层：本层把 409 原样抛给 UI，UI 重新拉取该份最新版本、
 *   刷新弹窗内容后让用户重新勾选（避免客户端自己「猜」一个能过的哈希）。
 */

import {
  AGREEMENT_TYPES,
  evaluateAgreement,
  evaluateAgreements
} from './AgreementGate.js';
import { IMAGE_TOOLBOX_AGREEMENT } from './generated/imageToolboxAgreement.js';
import { sha256Hex } from './sha256.js';
import {
  readAcceptedVersion,
  writeAcceptedVersion,
  readUnifiedText,
  listUnifiedTextVersions,
  readPendingAcceptances,
  enqueuePendingAcceptance,
  removePendingAcceptance
} from './agreementCache.js';

/** 统一账号协议在 Identity 侧的类型名。 */
const UNIFIED_TYPE = AGREEMENT_TYPES.UNIFIED_ACCOUNT;
const IMAGE_TYPE = AGREEMENT_TYPES.IMAGE_TOOLBOX;

/**
 * 把失败收敛成 null：接口不可用不等于「没有记录」，
 * 调用方（AgreementGate）需要这个区分来决定是否启用降级判定。
 * @param {Function} fn
 * @returns {Promise<object|null>}
 */
async function _safe(fn) {
  try {
    const value = await fn();
    return value === undefined ? null : value;
  } catch (error) {
    // 401 是「未登录 / token 失效」的预期响应，不是「接口不可用」。
    // 静默降级交给 Gate 用本地缓存判定，避免误导排障日志（图箱未登录时
    // 启动仍会打一条「协议接口不可用，转入降级判定: Missing token」）。
    if (error?.status === 401) {
      return null;
    }
    console.warn('[AgreementService] 协议接口不可用，转入降级判定:', error?.message || error?.code || error);
    return null;
  }
}

class AgreementService {
  /**
   * @param {object} options
   * @param {object} options.identityClient IdentityClient 实例
   * @param {object} options.unifiedClient  UnifiedAgreementClient 实例
   * @param {object} [options.host] HostAdapter 实例（取 platform.id / appVersion）
   */
  constructor(options = {}) {
    this._identity = options.identityClient || null;
    this._unified = options.unifiedClient || null;
    this._host = options.host || null;
    this._hotUpdater = options.hotUpdater || null;
    this._state = null;
    this._checking = null;
  }

  /** 上报用的平台标识（HostAdapter.platform.id）。 */
  get platformId() {
    return this._host?.platform?.id || 'unknown';
  }

  /** 上报用的客户端版本（HostAdapter.platform.appVersion）。 */
  get clientVersion() {
    return this._host?.platform?.appVersion || '';
  }

  /** 最近一次判定结果（未跑过判定时为 null）。 */
  getState() {
    return this._state;
  }

  /**
   * 客户端是否处于「确定未登录」状态（无 access token）。
   *
   * 只有客户端显式实现了 `getAccessToken()` 且返回空时才判定为未登录，
   * 此时 mine 接口（按用户查确认记录）必然返回 401，直接跳过不发请求。
   * 未提供该方法的客户端（测试替身 / 其它实现）维持原行为照常请求，避免
   * 误伤那些用 cookie 等方式鉴权、不暴露 token 的实现。
   *
   * @param {object|null} client IdentityClient / UnifiedAgreementClient
   * @returns {boolean}
   */
  _hasNoToken(client) {
    if (!client || typeof client.getAccessToken !== 'function') {
      return false;
    }
    return !client.getAccessToken();
  }

  /**
   * 构造本地可用文本描述。
   *
   * 图箱协议：构建期内联的原文（离线也能读全文）。
   * 统一账号协议：本地缓存的最近一版（同意过才有；没有则为 null，
   * 此时离线无法完成确认，只能「暂不」）。
   *
   * @returns {{imageToolbox: object, unified: object|null}}
   */
  _buildLocal() {
    // 热更新覆盖优先：generated 模块是构建期产物、运行时只读，
    // 在线拉到新版本后写进 agreementCache 的运行时覆盖键。
    const localImage = this._hotUpdater?.getLocalAgreement?.() || null;
    const imageText = localImage?.text || IMAGE_TOOLBOX_AGREEMENT.text;
    const imageToolbox = {
      version: localImage?.version || IMAGE_TOOLBOX_AGREEMENT.version,
      // 归一化（LF）口径：与服务端登记值同一口径
      contentHash: localImage?.contentHash || IMAGE_TOOLBOX_AGREEMENT.contentHash,
      // 检出原文口径（CRLF）：识别「只是行尾不同」的等价情形
      rawContentHash: sha256Hex(imageText.replace(/\n/g, '\r\n')),
      text: imageText,
      textSource: localImage?.textSource || 'builtin'
    };

    let unified = null;
    for (const version of listUnifiedTextVersions()) {
      const text = readUnifiedText(version);
      if (text) {
        unified = {
          version,
          contentHash: sha256Hex(text),
          rawContentHash: sha256Hex(text.replace(/\n/g, '\r\n')),
          text,
          textSource: 'cache'
        };
        break;
      }
    }

    return { imageToolbox, unified };
  }

  /**
   * 拉一次判定（并发查询两个服务端，任一失败不影响另一份）。
   *
   * @returns {Promise<object>} { released, offline, degraded, needConfirm, pending, blocked, onlineBlocked, items, checkedAt }
   */
  async check() {
    // 同时只跑一次，避免启动 + 登录事件把四个请求打两遍
    if (this._checking) {
      return this._checking;
    }

    this._checking = (async () => {
      // 先跑热更新探测：版本一致零全文；不一致才拉全文 + 哈希校验后覆盖本地。
      // 探测失败（离线 / 校验失败）不阻断，继续用本地那份做判定。
      let hotResult = null;
      if (this._hotUpdater) {
        hotResult = await this._hotUpdater.start();
        if (hotResult?.error) {
          console.warn('[AgreementService] 协议热更新失败，沿用本地版本:', hotResult.error?.code || hotResult.error);
        }
      }

      const local = this._buildLocal();

      // 未登录时跳过按用户查询的 mine 接口：它们必然返回 401 Missing token，
      // 既产生无效网络请求又被 _safe 打成误导性的「接口不可用」告警。
      // latest 接口是公开的，照常查（在线版本判定不需要登录）。
      const imageMineDisabled = this._hasNoToken(this._identity);
      const unifiedMineDisabled = this._hasNoToken(this._unified);

      const [latestImage, mineImage, latestUnified, mineUnified] = await Promise.all([
        _safe(() => this._identity?.fetchLatestAgreement?.(IMAGE_TYPE)),
        imageMineDisabled ? null : _safe(() => this._identity?.getMyAgreement?.(IMAGE_TYPE)),
        _safe(() => this._unified?.fetchLatestAgreement?.(UNIFIED_TYPE)),
        unifiedMineDisabled ? null : _safe(() => this._unified?.getMyAgreement?.(UNIFIED_TYPE))
      ]);

      const items = [
        evaluateAgreement({
          type: IMAGE_TYPE,
          latest: latestImage,
          mine: mineImage,
          local: local.imageToolbox,
          localAcceptedVersion: readAcceptedVersion(IMAGE_TYPE)
        }),
        evaluateAgreement({
          type: UNIFIED_TYPE,
          latest: latestUnified,
          mine: mineUnified,
          local: local.unified,
          localAcceptedVersion: readAcceptedVersion(UNIFIED_TYPE)
        })
      ];

      const summary = evaluateAgreements(items);
      this._state = Object.assign(summary, {
        items,
        checkedAt: Date.now(),
        // 热更新结果供 UI / 排障使用；版本比用户已同意的更新时 items 会给出 need-accept
        hotUpdated: !!hotResult?.updated,
        hotUpdateError: hotResult?.error || null
      });

      // 恢复联网后补偿上报（幂等，失败不打扰用户）
      if (summary.released || !summary.offline) {
        this.retryPending().catch(() => {});
      }

      return this._state;
    })();

    try {
      return await this._checking;
    } finally {
      this._checking = null;
    }
  }

  /**
   * 重新拉取单份协议的最新版本（409 自愈用）。
   *
   * @param {string} type
   * @returns {Promise<object|null>} 单份 verdict
   */
  async refreshOne(type) {
    const local = this._buildLocal();
    const isImage = type === IMAGE_TYPE;
    const client = isImage ? this._identity : this._unified;
    const mineDisabled = this._hasNoToken(client);

    const [latest, mine] = await Promise.all([
      _safe(() => (isImage
        ? this._identity?.fetchLatestAgreement?.(type)
        : this._unified?.fetchLatestAgreement?.(type))),
      mineDisabled ? null : _safe(() => (isImage
        ? this._identity?.getMyAgreement?.(type)
        : this._unified?.getMyAgreement?.(type)))
    ]);

    return evaluateAgreement({
      type,
      latest,
      mine,
      local: isImage ? local.imageToolbox : local.unified,
      localAcceptedVersion: readAcceptedVersion(type)
    });
  }

  /**
   * 上报一份协议确认。
   *
   * @param {object} verdict AgreementGate.evaluateAgreement 的产物
   * @returns {Promise<{ok:boolean, type:string, version:string}>}
   * @throws {{code:string, message:string, status?:number}}
   */
  async submit(verdict) {
    if (!verdict || !verdict.type) {
      throw { code: 'AGREEMENT_INVALID', message: '协议信息缺失' };
    }
    const version = verdict.version;
    const contentHash = verdict.contentHash;
    if (!version || !contentHash) {
      throw {
        code: 'AGREEMENT_INCOMPLETE',
        message: '缺少协议版本或内容哈希，无法上报确认'
      };
    }

    const payload = {
      type: verdict.type,
      version,
      contentHash,
      platform: this.platformId,
      clientVersion: this.clientVersion
    };

    try {
      if (verdict.type === IMAGE_TYPE) {
        if (!this._identity?.acceptAgreement) {
          throw { code: 'AGREEMENT_UNAVAILABLE', message: '图箱协议服务不可用' };
        }
        await this._identity.acceptAgreement(payload);
      } else {
        if (!this._unified?.acceptAgreement) {
          throw { code: 'AGREEMENT_UNAVAILABLE', message: '统一账号协议服务不可用' };
        }
        await this._unified.acceptAgreement(payload);
      }
    } catch (error) {
      // 网络类失败（没有 HTTP status）：入待补偿队列，恢复联网后重试
      if (!error || typeof error.status !== 'number') {
        enqueuePendingAcceptance({ type: verdict.type, version, contentHash });
      }
      throw error;
    }

    // 服务端已记录 → 本地缓存放一份降级依据
    writeAcceptedVersion(verdict.type, version);
    removePendingAcceptance({ type: verdict.type, version });

    return { ok: true, type: verdict.type, version };
  }

  /**
   * 补偿上报：把网络失败时攒下的确认请求幂等重试一遍。
   *
   * @returns {Promise<{tried:number, succeeded:number}>}
   */
  async retryPending() {
    const list = readPendingAcceptances();
    if (!list.length) {
      return { tried: 0, succeeded: 0 };
    }

    let succeeded = 0;
    for (const entry of list) {
      const payload = {
        type: entry.type,
        version: entry.version,
        contentHash: entry.contentHash,
        platform: this.platformId,
        clientVersion: this.clientVersion
      };
      try {
        if (entry.type === IMAGE_TYPE) {
          await this._identity?.acceptAgreement?.(payload);
        } else {
          await this._unified?.acceptAgreement?.(payload);
        }
        writeAcceptedVersion(entry.type, entry.version);
        removePendingAcceptance(entry);
        succeeded += 1;
      } catch (error) {
        // 409：服务端不认这个版本/哈希，留着只会一直失败，交给下次判定重新确认
        if (error?.status === 409) {
          removePendingAcceptance(entry);
          continue;
        }
        // 仍然离线：停下，下次 check 再试
        break;
      }
    }

    return { tried: list.length, succeeded };
  }
}

export { AgreementService };
export default AgreementService;
