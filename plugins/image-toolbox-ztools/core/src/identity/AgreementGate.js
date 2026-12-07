/**
 * AgreementGate — 用户协议确认的**纯逻辑**判定模块
 *
 * 定位
 * ----
 * 「用户是否需要重新确认协议」这件事有三个输入来源（服务端当前版本、服务端
 * 确认记录、本地可用文本/缓存），三种结论（放行 / 需要确认 / 离线降级）。
 * 它既不碰网络，也不碰 DOM，更不碰宿主——所有输入都由调用方喂进来，
 * 所有输出都是一个可断言的数据结构。因此：
 *
 *   - 判定规则可以被门禁脚本（scripts/verify-agreement-gate.mjs）逐条钉死；
 *   - 未来若把判定挪到服务端或换成别的存储，规则本身不需要重写；
 *   - UI 只负责把 verdict 画出来，不参与判断。
 *
 * 三态口径（对齐《AGREEMENT_TRACKING_PLAN.md》§6.2）
 * --------------------------------------------------
 *   ok               两份（或一份）协议都已确认当前生效版本 → 放行
 *   need-accept      需要用户确认：never（从未确认）/ outdated（版本过期）
 *   offline-fallback 接口不可用时的降级判定：能用本地文本+本地缓存判定就放行，
 *                    否则标记为「待补确认」，本地编辑继续可用
 *
 * 「本地缓存仅作降级依据」这条纪律落在本模块里：只要服务端给了确认记录，
 * 就以服务端为准；只有服务端查不到（mine === null）时，才允许用本地缓存
 * `agreement_accepted_{type}` 参与判定。
 */

/** 协议类型（图箱协议 / 统一账号协议）。 */
export const AGREEMENT_TYPES = {
  IMAGE_TOOLBOX: 'image_toolbox_agreement',
  UNIFIED_ACCOUNT: 'unified_account_agreement'
};

/** 判定状态。 */
export const AGREEMENT_STATUS = {
  OK: 'ok',
  NEED_ACCEPT: 'need-accept',
  OFFLINE_FALLBACK: 'offline-fallback'
};

/** 需要确认的原因。 */
export const AGREEMENT_REASON = {
  NEVER: 'never',
  OUTDATED: 'outdated'
};

/** 服务端哈希与本地文本哈希的关系。 */
export const HASH_RELATION = {
  IDENTICAL: 'identical',
  EOL_ONLY: 'eol-only',
  DIFFERENT: 'different',
  UNKNOWN: 'unknown'
};

function _str(value) {
  if (value === null || value === undefined) {
    return null;
  }
  const text = String(value).trim();
  return text ? text : null;
}

/**
 * 取服务端确认记录里的版本号。
 *
 * 两种响应形状都认：{ accepted: true, acceptedVersion } 与 { acceptedVersion }
 * （部分实现只在有记录时返回版本号）。`accepted === false` 时一律视为「未同意」。
 *
 * @param {object|null} mine
 * @returns {string|null}
 */
export function readAcceptedVersion(mine) {
  if (!mine || typeof mine !== 'object') {
    return null;
  }
  if (mine.accepted === false) {
    return null;
  }
  return _str(mine.acceptedVersion || mine.agreementVersion);
}

/**
 * 比较服务端登记的哈希与本地文本的哈希。
 *
 * 为什么要有 'eol-only' 这一档
 * --------------------------
 * 协议原文是 Markdown，仓库在 Windows 上检出为 CRLF、在 Linux 上检出为 LF，
 * 同一份内容两套字节、两个 SHA-256。服务端（Linux）登记的是 LF 口径的哈希，
 * 客户端若把 CRLF 口径的哈希报上去，服务端只会回 409 AGREEMENT_VERSION_MISMATCH，
 * 用户就会陷在「点了同意还是失败」的循环里。因此本地文本同时保留两套哈希：
 * 归一化（LF）口径与检出原文口径，只要服务端登记值命中其中之一，就认定
 * 「文本等价」，上报时一律用服务端登记的那个哈希。
 *
 * @param {string|null} serverHash 服务端登记的哈希
 * @param {object|null} local 本地文本描述 { contentHash, rawContentHash }
 * @returns {string} HASH_RELATION 之一
 */
export function compareContentHash(serverHash, local) {
  const server = _str(serverHash);
  if (!server || !local) {
    return HASH_RELATION.UNKNOWN;
  }

  const canonical = _str(local.contentHash);
  const raw = _str(local.rawContentHash);

  if (canonical && server === canonical) {
    return HASH_RELATION.IDENTICAL;
  }
  if (raw && server === raw) {
    return HASH_RELATION.IDENTICAL;
  }
  // 本地有哈希、服务端登记值两套都没命中 → 文本确实不同
  if (canonical || raw) {
    return HASH_RELATION.DIFFERENT;
  }
  return HASH_RELATION.UNKNOWN;
}

/**
 * 判定单份协议的状态。
 *
 * @param {object} input
 * @param {string} input.type 协议类型
 * @param {object|null} [input.latest] 服务端当前生效版本 { agreementVersion, contentHash, viewUrl, content }
 * @param {object|null} [input.mine] 服务端确认记录 { accepted, acceptedVersion }
 * @param {object|null} [input.local] 本地可用文本 { version, contentHash, rawContentHash, text, textSource }
 * @param {string|null} [input.localAcceptedVersion] 本地缓存的已同意版本（仅降级依据）
 * @returns {object} verdict
 */
export function evaluateAgreement(input = {}) {
  const {
    type = '',
    latest = null,
    mine = null,
    local = null,
    localAcceptedVersion = null
  } = input;

  const latestVersion = _str(latest?.agreementVersion || latest?.version);
  const latestHash = _str(latest?.contentHash);
  const remoteText = typeof latest?.content === 'string' ? latest.content : null;

  const localVersion = _str(local?.version);
  const localText = typeof local?.text === 'string' ? local.text : null;
  const localTextSource = _str(local?.textSource);
  const localAccepted = _str(localAcceptedVersion);

  const serverAccepted = readAcceptedVersion(mine);
  const acceptedVersion = serverAccepted || localAccepted;

  const latestFailed = !latestVersion;
  const mineFailed = mine === null || mine === undefined;
  const offline = latestFailed;
  const degraded = latestFailed || mineFailed;

  let status = AGREEMENT_STATUS.OFFLINE_FALLBACK;
  let reason = null;
  let released = false;
  let version = null;
  let contentHash = null;
  let text = null;
  let textSource = null;
  let textStale = false;
  let hashRelation = HASH_RELATION.UNKNOWN;

  if (!latestFailed) {
    // ── 在线：服务端给出了当前生效版本 ──
    version = latestVersion;
    contentHash = latestHash;

    if (local && localVersion === latestVersion && localText) {
      text = localText;
      textSource = localTextSource || 'local';
    } else if (remoteText) {
      text = remoteText;
      textSource = 'remote';
    } else if (localText) {
      // 本地文本是旧版本：展示它但标记为过期（多半是客户端该升级了）
      text = localText;
      textSource = localTextSource || 'local';
      textStale = true;
    }

    hashRelation = compareContentHash(latestHash, local && localVersion === latestVersion ? local : null);

    if (!mineFailed) {
      if (serverAccepted && serverAccepted === latestVersion) {
        status = AGREEMENT_STATUS.OK;
        released = true;
      } else if (!serverAccepted) {
        status = AGREEMENT_STATUS.NEED_ACCEPT;
        reason = AGREEMENT_REASON.NEVER;
      } else {
        status = AGREEMENT_STATUS.NEED_ACCEPT;
        reason = AGREEMENT_REASON.OUTDATED;
      }
    } else {
      // 查不到服务端记录：退到本地缓存做降级判定
      if (localAccepted && localAccepted === latestVersion) {
        status = AGREEMENT_STATUS.OFFLINE_FALLBACK;
        released = true;
      } else {
        status = AGREEMENT_STATUS.NEED_ACCEPT;
        reason = localAccepted ? AGREEMENT_REASON.OUTDATED : AGREEMENT_REASON.NEVER;
      }
    }
  } else {
    // ── 离线 / latest 接口故障：只用本地文本 + 本地缓存判定 ──
    // 离线时拿不到服务端的当前版本，「本地缓存的已同意版本」是否过期无法核实。
    // 这里刻意乐观放行：用户毕竟同意过某一版，断网不该把已同意的用户锁死；
    // 恢复联网后下一次 check 会以服务端为准重新判定，过期版本会再弹一次。
    version = localVersion;
    contentHash = _str(local?.contentHash);
    text = localText;
    textSource = localTextSource;
    hashRelation = compareContentHash(null, null);

    if (localAccepted) {
      status = AGREEMENT_STATUS.OFFLINE_FALLBACK;
      released = true;
    } else {
      status = AGREEMENT_STATUS.OFFLINE_FALLBACK;
      released = false;
      reason = AGREEMENT_REASON.NEVER;
    }
  }

  const viewUrl = _str(latest?.viewUrl) || _str(local?.viewUrl);

  return {
    type,
    status,
    reason,
    released,
    // 有可展示的文本才谈得上「让用户勾选确认」
    confirmable: !!text,
    version,
    contentHash,
    text,
    textSource,
    textStale,
    viewUrl,
    acceptedVersion,
    offline,
    degraded,
    hashRelation,
    // 服务端登记的哈希与本地文本不一致（仅行尾差异时不算）
    textMismatch: hashRelation === HASH_RELATION.DIFFERENT
  };
}

/**
 * 汇总多份协议的判定结果。
 *
 * 放行口径：每份都 released 才放行。任一份未放行时，在线服务（官方 AI 编辑、
 * 积分）应当受限，但**本地编辑永远不受影响**——这正是「离线不死锁」的落点。
 *
 * @param {object[]} verdicts
 * @returns {object}
 */
export function evaluateAgreements(verdicts = []) {
  const list = Array.isArray(verdicts) ? verdicts.filter(Boolean) : [];

  const needConfirm = list.filter(
    (v) => v.status === AGREEMENT_STATUS.NEED_ACCEPT && v.confirmable
  );
  const pending = list.filter(
    (v) => v.status === AGREEMENT_STATUS.OFFLINE_FALLBACK && !v.released
  );
  const blocked = list.filter((v) => !v.released);

  return {
    released: list.length > 0 && list.every((v) => v.released),
    offline: list.some((v) => v.offline),
    degraded: list.some((v) => v.degraded),
    needConfirm,
    pending,
    blocked,
    // 在线服务是否应受限（本地编辑不受此影响）
    onlineBlocked: blocked.length > 0
  };
}

export default {
  AGREEMENT_TYPES,
  AGREEMENT_STATUS,
  AGREEMENT_REASON,
  HASH_RELATION,
  compareContentHash,
  evaluateAgreement,
  evaluateAgreements,
  readAcceptedVersion
};
