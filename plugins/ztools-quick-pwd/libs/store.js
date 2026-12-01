const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let vaultFilePath = '';
let backupFilePath = '';
let loadHealth = {
  status: 'ok', // 'ok' | 'recovered_from_backup' | 'corrupted_isolated'
  message: '',
  corruptBackupPath: null
};

/**
 * 初始化存储路径
 * @param {string} userDataPath ZTools 用户数据目录
 */
function init(userDataPath) {
  const dir = path.join(userDataPath, 'ztools-quick-pwd');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  vaultFilePath = path.join(dir, 'vault.json');
  backupFilePath = path.join(dir, 'vault.json.bak');
  loadHealth = {
    status: 'ok',
    message: '',
    corruptBackupPath: null
  };
}

/**
 * 生成唯一 ID
 * @returns {string}
 */
function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

/**
 * 默认空的 vault 结构
 */
function getDefaultVault() {
  return {
    version: 1,
    salt: null,
    verifyToken: null,
    autoUnlockKey: null,
    entries: [],
    config: {
      middleClickTrigger: false,
      autoClearClipboardSeconds: 10,
      holdDurationMs: 500,
      fillMode: 'paste',
      fillDelayMs: 450,
      tabDelayMs: 180,
      fillStrategy: 'both',
      openStandaloneByDefault: false,
      autoLockMinutes: 0,
      requireMasterPin: true
    }
  };
}

/**
 * 规范化读取到的 vault 数据结构
 * @param {object} data
 * @returns {object}
 */
function normalizeVault(data) {
  const defaults = getDefaultVault();
  const rawConfig = (data && typeof data.config === 'object' && data.config) ? data.config : {};
  const parsedTabDelay = parseInt(rawConfig.tabDelayMs, 10);
  const parsedAutoLock = parseInt(rawConfig.autoLockMinutes, 10);

  return {
    version: data.version || 1,
    salt: data.salt || null,
    verifyToken: data.verifyToken || null,
    autoUnlockKey: (typeof data.autoUnlockKey === 'string' && data.autoUnlockKey.length > 0) ? data.autoUnlockKey : null,
    entries: Array.isArray(data.entries) ? data.entries : [],
    config: Object.assign({}, defaults.config, rawConfig, {
      middleClickTrigger: false,
      tabDelayMs: Number.isFinite(parsedTabDelay) && parsedTabDelay > 0 ? parsedTabDelay : defaults.config.tabDelayMs,
      autoLockMinutes: Number.isFinite(parsedAutoLock) && parsedAutoLock >= 0 ? parsedAutoLock : defaults.config.autoLockMinutes,
      fillStrategy: rawConfig.fillStrategy || defaults.config.fillStrategy,
      openStandaloneByDefault: rawConfig.openStandaloneByDefault === true,
      requireMasterPin: rawConfig.requireMasterPin !== false
    })
  };
}

/**
 * 尝试读取并校验一个 vault JSON 文件
 * 拒绝空文件、包含 NUL 字节（关机未刷盘典型损坏特征）或非对象 JSON
 * @param {string} filePath
 * @returns {{ ok: boolean, raw?: string, data?: object, error?: Error }}
 */
function tryReadVaultFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw || raw.trim().length === 0 || raw.includes('\0')) {
      return { ok: false, error: new Error('文件内容为空或包含 NUL 损坏字节') };
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: new Error('文件根节点不是合法 JSON 对象') };
    }
    return { ok: true, raw, data: normalizeVault(parsed) };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * 将损坏的文件隔离保存，避免后续写入将其永久覆盖
 * @param {string} filePath
 * @returns {string | null}
 */
function isolateCorruptFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const dir = path.dirname(filePath);
    const stamp = `${Date.now()}.${Math.random().toString(36).substring(2, 6)}`;
    const corruptPath = path.join(dir, `vault.corrupt.${stamp}.json`);
    fs.copyFileSync(filePath, corruptPath);
    return corruptPath;
  } catch (err) {
    console.error('隔离损坏的 vault.json 失败:', err);
    return null;
  }
}

/**
 * 强刷盘原子写入（open -> write -> fsync -> close -> rename）
 * 防止 Windows/NTFS 异常关机或断电时缓存未落盘导致文件变全 0 或截断
 * @param {string} targetPath
 * @param {string} content
 */
function writeFileDurable(targetPath, content) {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const base = path.basename(targetPath);
  const tmpPath = path.join(dir, `${base}.tmp.${Date.now()}.${Math.random().toString(36).substring(2, 8)}`);

  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'w');
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (e) {}
    }
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch (e) {}
    }
    throw err;
  }

  try {
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    // 兼容 Windows 下目标文件短暂占用或同名覆盖异常：严禁先 unlink 裸删主文件
    if (err.code === 'EEXIST' || err.code === 'EPERM' || err.code === 'EBUSY') {
      let targetFd = null;
      try {
        targetFd = fs.openSync(targetPath, 'w');
        fs.writeFileSync(targetFd, content, 'utf8');
        fs.fsyncSync(targetFd);
        fs.closeSync(targetFd);
        targetFd = null;
      } catch (innerErr) {
        if (targetFd !== null) {
          try { fs.closeSync(targetFd); } catch (e) {}
        }
        throw innerErr;
      } finally {
        if (fs.existsSync(tmpPath)) {
          try { fs.unlinkSync(tmpPath); } catch (e) {}
        }
      }
    } else {
      if (fs.existsSync(tmpPath)) {
        try { fs.unlinkSync(tmpPath); } catch (e) {}
      }
      throw err;
    }
  }
}

/**
 * 获取最近一次加载的健康状态（用于向 UI 反馈自动恢复或损坏隔离事件）
 */
function getLoadHealth() {
  return Object.assign({}, loadHealth);
}

/**
 * 重置加载健康状态（UI 已提示用户后调用）
 */
function clearLoadHealth() {
  loadHealth = {
    status: 'ok',
    message: '',
    corruptBackupPath: null
  };
}

/**
 * 读取 vault.json（具备 .bak 自动恢复与损坏隔离能力）
 * @returns {object}
 */
function load() {
  if (!vaultFilePath) {
    throw new Error('Store 尚未初始化，请先调用 init(userDataPath)');
  }
  const defaults = getDefaultVault();
  const hasMain = fs.existsSync(vaultFilePath);
  const hasBackup = backupFilePath && fs.existsSync(backupFilePath);

  if (!hasMain) {
    if (hasBackup) {
      const bakRes = tryReadVaultFile(backupFilePath);
      if (bakRes.ok) {
        try {
          writeFileDurable(vaultFilePath, bakRes.raw);
        } catch (err) {
          console.error('从备份重建 vault.json 失败:', err);
        }
        loadHealth = {
          status: 'recovered_from_backup',
          message: '检测到密码库主文件缺失，已自动从本地备份恢复数据',
          corruptBackupPath: null
        };
        return bakRes.data;
      }
    }
    return defaults;
  }

  const mainRes = tryReadVaultFile(vaultFilePath);
  if (mainRes.ok) {
    return mainRes.data;
  }

  console.error('读取 vault.json 失败:', mainRes.error);
  const corruptBackupPath = isolateCorruptFile(vaultFilePath);

  // 主文件损坏时，优先尝试从本地 .bak 备份自动恢复
  if (hasBackup) {
    const bakRes = tryReadVaultFile(backupFilePath);
    if (bakRes.ok) {
      try {
        writeFileDurable(vaultFilePath, bakRes.raw);
      } catch (err) {
        console.error('从备份修复 vault.json 失败:', err);
      }
      loadHealth = {
        status: 'recovered_from_backup',
        message: '检测到密码库文件损坏，已自动从本地备份恢复数据',
        corruptBackupPath
      };
      return bakRes.data;
    }
  }

  loadHealth = {
    status: 'corrupted_isolated',
    message: '检测到密码库文件损坏且无可用备份，原损坏文件已隔离保留',
    corruptBackupPath
  };
  return defaults;
}

/**
 * 强刷盘原子保存 vault.json，并维护有效的 vault.json.bak 本地容灾备份
 * @param {object} vault
 */
function save(vault) {
  if (!vaultFilePath) {
    throw new Error('Store 尚未初始化，请先调用 init(userDataPath)');
  }
  const dir = path.dirname(vaultFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const jsonStr = JSON.stringify(vault, null, 2);

  // 写入新数据前，若现有主文件合法则先刷盘备份到 .bak；若已损坏则先隔离留存
  if (fs.existsSync(vaultFilePath)) {
    const existing = tryReadVaultFile(vaultFilePath);
    if (existing.ok) {
      try {
        writeFileDurable(backupFilePath, existing.raw);
      } catch (bakErr) {
        console.error('更新 vault.json.bak 备份失败:', bakErr);
      }
    } else {
      isolateCorruptFile(vaultFilePath);
    }
  }

  writeFileDurable(vaultFilePath, jsonStr);

  // 首次创建且尚无备份时，立即建立初始 .bak 副本，避免首次写入后断电无备份可恢复
  if (backupFilePath && !fs.existsSync(backupFilePath)) {
    try {
      writeFileDurable(backupFilePath, jsonStr);
    } catch (bakErr) {
      console.error('创建初始 vault.json.bak 备份失败:', bakErr);
    }
  }
}

module.exports = {
  init,
  load,
  save,
  newId,
  getDefaultVault,
  getLoadHealth,
  clearLoadHealth
};
