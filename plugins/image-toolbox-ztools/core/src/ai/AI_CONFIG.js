/**
 * AI_CONFIG — 外部 AI 服务商（OpenAI 兼容 Chat Completions）配置的唯一权威来源
 *
 * 模式约定
 * --------
 * 与 utils/filters.js 的 FILTER_PARAMS 同一纪律：服务商配置的全部字段、
 * 默认值、校验规则集中在本模块定义，「AI 配置」页（AccountPage）、推理
 * 出口（OpenAiCompatProvider）、能力注册表（AI_PROVIDERS）全部由此派生，
 * 不得在 UI 或 Provider 里二次维护字段清单。
 *
 * 存储分层（安全设计，勿随意合并）
 * --------------------------------
 * - API Key → **仅存本机**（DomPort 存储，即浏览器/渲染进程 localStorage）。
 *   uTools / ZTools 的宿主 dbStorage 会跟随宿主账号在设备间同步，Key 一旦
 *   进入该通道等于把凭据上传到宿主云端，因此这里刻意**不走** preferences.js
 *   的宿主存储层。Key 也绝不写日志、绝不出现在任何非用户指定 baseUrl 的请求里。
 * - baseUrl / 模型名 / 系统提示词 / 提示词草稿 → 宿主存储优先（可跟随宿主账号
 *   同步，属用户自己配置的偏好，不含凭据）。
 *
 * 网络出口
 * --------
 * 全部请求经 ports/AIPort.js 的 aiFetch（core 唯一的 AI 网络出口），
 * 本模块只负责组装 URL 与请求体。
 */

import { getPreference, setPreference } from '../utils/preferences.js';
import { getDomPort } from '../ports/DomPort.js';

/** 存储键（历史沿用，勿改，改了会丢用户已配置的值）。 */
const STORAGE_KEYS = {
  // 旧版单套配置（仅用于迁移，写入路径已废弃）
  baseUrl: 'image-toolbox-ai-base-url',
  model: 'image-toolbox-ai-model',
  systemPrompt: 'image-toolbox-ai-system-prompt',
  draft: 'image-toolbox-ai-draft',
  // 仅本机：刻意不加 db 前缀，避免被宿主存储层（会同步）捡走
  apiKeyLocal: 'image-toolbox-ai-api-key',
  // 新版两级配置：提供商（不含 Key）+ 当前选中项
  providers: 'image-toolbox-ai-providers',
  activeProvider: 'image-toolbox-ai-active-provider',
  activeModel: 'image-toolbox-ai-active-model'
};

/** 每个提供商的 Key 单独存本机：image-toolbox-ai-key-<providerId>。 */
const PROVIDER_KEY_PREFIX = 'image-toolbox-ai-key-';

/** 服务商预设：用户只需选地址并填 Key。 */
export const AI_SERVICE_PRESETS = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'moonshot', label: 'Moonshot Kimi', baseUrl: 'https://api.moonshot.cn/v1' },
  { id: 'dashscope', label: '阿里云百炼', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { id: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1' },
  { id: 'custom', label: '自定义', baseUrl: '' }
];

/**
 * 各字段的权威定义（UI 与校验都由此派生）。
 *
 * 注意：baseUrl / apiKey / model 三个字段属于旧版单套配置，现在由
 * 「提供商 + 模型」两级结构取代（见 listProviders 一节），这里保留定义
 * 仅用于旧配置迁移；新 UI 不再渲染这三个字段。
 */
export const AI_CONFIG_FIELDS = {
  baseUrl: {
    key: 'baseUrl',
    label: '服务地址',
    placeholder: 'https://api.openai.com/v1',
    multiline: false,
    maxlength: 277,
    required: true,
    storage: 'sync',
    description: 'OpenAI 兼容的 Chat Completions 根地址（会自动补 /chat/completions）。'
  },
  apiKey: {
    key: 'apiKey',
    label: 'API Key',
    placeholder: 'sk-…',
    multiline: false,
    maxlength: 277,
    required: false,
    storage: 'local',
    description: '仅保存在本机，不会跟随宿主账号同步，也不会发往你填写地址以外的任何服务器。'
  },
  model: {
    key: 'model',
    label: '模型',
    placeholder: 'gpt-4o-mini',
    multiline: false,
    maxlength: 77,
    required: true,
    storage: 'sync',
    description: '模型名按你所用服务商的写法填写。'
  },
  systemPrompt: {
    key: 'systemPrompt',
    label: '系统提示词',
    placeholder: '描述 AI 的角色与修图偏好（可留空用内置默认）',
    multiline: true,
    maxlength: 7777,
    required: false,
    storage: 'sync',
    description: '每次请求都会带上的固定人设。留空则使用内置的修图指令人设。'
  },
  draft: {
    key: 'draft',
    label: '提示词草稿',
    placeholder: '',
    multiline: true,
    maxlength: 7777,
    required: false,
    storage: 'sync',
    description: '右侧栏的提示词会自动存草稿，重启后仍在。'
  }
};

/** 采样与尺寸上限（默认值取用户偏好的 7/77 系列）。 */
export const AI_CONFIG_LIMITS = {
  temperature: { min: 0, max: 2, step: 0.1, default: 0.7 },
  maxTokens: { min: 128, max: 7777, step: 128, default: 777 },
  maxInputEdge: 4096,
  // 发给视觉模型的缩略图：实测 777px（~103KB base64）会让 sensenova-6.8-flash-lite
  // 处理逼近网关 15s 上限、输出被截断；256px（~14KB）6~10s 稳定返回纯 JSON，
  // 且模型仍能理解画面（实测能识别抽象色块并给出针对性说明）。
  previewMaxEdge: 256,
  previewQuality: 0.7,
  timeoutMs: 77000
};

/**
 * 内置默认系统提示词（系统提示词留空时使用）。
 * 输出契约与 ai/AI_INSTRUCTION.js 的解析器一一对应，改这里必须同步改解析器。
 *
 * @returns {string}
 */
export function buildAiSystemPrompt() {
  const lines = [
    '你是图片工具箱的 AI 修图指令引擎。用户会给出对一张图片的修图要求，',
    '你只输出一个 JSON 对象，不要输出 Markdown、代码围栏或任何解释文字。',
    'JSON 结构：{"actions":[{"type":"...","参数...":...}],"notes":"一句话说明"}',
    '允许的 actions（数值一律用 UI 量程）：',
    '- {"type":"filter","key":"brightness|contrast|saturation|vibrance|hue|temperature|gamma|blur","value":数值}',
    '  量程：brightness/contrast/saturation -100~100；vibrance/gamma/temperature -77~77；hue -180~180；blur 0~100',
    '- {"type":"preset","name":"滤镜预设名"}',
    '- {"type":"rotate","angle":0|90|180|270} · {"type":"flip","axis":"x|y"}',
    '- {"type":"opacity","value":0~100}'
  ];
  lines.push('不确定或超出上述能力时，返回 {"actions":[],"notes":"说明为什么做不到"}。');
  return lines.join('');
}

/** 3.1 起为兼容旧调用保留；新代码请用 buildAiSystemPrompt()。 */
export const DEFAULT_AI_SYSTEM_PROMPT = buildAiSystemPrompt();

const _readSync = (storageKey) => getPreference(storageKey);
const _writeSync = (storageKey, value) => setPreference(storageKey, value);

const _readLocal = (storageKey) => {
  try {
    const storage = getDomPort()?.getStorage?.();
    const value = storage?.getItem?.(storageKey);
    return value === null || value === undefined ? null : String(value);
  } catch (e) {
    console.warn('[AI_CONFIG] 本机存储读取失败:', e);
    return null;
  }
};

const _writeLocal = (storageKey, value) => {
  try {
    const storage = getDomPort()?.getStorage?.();
    if (!storage?.setItem) {
      return false;
    }
    storage.setItem(storageKey, String(value));
    return true;
  } catch (e) {
    // 隐私模式 / 配额满：Key 不持久只影响本次会话，不升级为错误
    console.warn('[AI_CONFIG] 本机存储写入失败:', e);
    return false;
  }
};

const _storageKeyOf = (fieldKey) => STORAGE_KEYS[fieldKey === 'apiKey' ? 'apiKeyLocal' : fieldKey];

// ── 提供商 / 模型两级配置 ──
//
// 结构：提供商 { id, label, baseUrl, models: string[], aliases?: Record<模型名, 别名> }，
// Key 按提供商单独存本机。aliases 是可选的展示别名映射（真实模型名 → 用户友好名），
// 只影响 UI 显示，请求仍用真实模型名。
// 这样用户可以一次配置多个服务商（OpenAI / DeepSeek / 自建网关…），
// 每个服务商下挂多个模型，使用时在右侧栏选「提供商 · 模型」。

let _migrated = false;

const _generateProviderId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const _readProviders = () => {
  const raw = _readSync(STORAGE_KEYS.providers);
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        id: String(item.id || _generateProviderId()),
        label: String(item.label || ''),
        baseUrl: String(item.baseUrl || ''),
        models: Array.isArray(item.models) ? item.models.map((m) => String(m)).filter(Boolean) : [],
        // 别名映射：仅展示用，key=真实模型名，value=别名；老配置无此字段时为空
        aliases: item.aliases && typeof item.aliases === 'object' && !Array.isArray(item.aliases)
          ? Object.fromEntries(Object.entries(item.aliases).filter(([k, v]) => k && typeof v === 'string').map(([k, v]) => [String(k), String(v)]))
          : {}
      }));
  } catch {
    console.warn('[AI_CONFIG] 提供商配置解析失败，按空配置处理');
    return [];
  }
};

const _writeProviders = (providers) => _writeSync(STORAGE_KEYS.providers, JSON.stringify(providers));

/**
 * Teaven AI 虚拟服务商：登录账号后按次消耗积分，由后端中转，不存本机 Key。
 *
 * 它不是用户配置出来的服务商，因此不进入持久化存储，只在读取视图里注入，
 * 也不允许增删改（见 updateProvider/removeProvider/addModel/removeModel 的守卫）。
 * id 与 ai/TeavenCloudProvider.js 的 TEAVEN_CLOUD_PROVIDER_ID 保持一致；
 * 这里不反过来 import Provider，避免 AI_CONFIG ↔ Provider 循环依赖。
 */
const TEAVEN_CLOUD_PROVIDER = {
  id: 'teaven-cloud',
  label: 'Teaven AI（登录使用积分）',
  baseUrl: '',
  models: ['auto'],
  aliases: { auto: '自动' },
  virtual: true,
  hasKey: true
};

/**
 * 宿主内置 AI 虚拟服务商（uTools / ZTools 免 Key 模型直连）。
 *
 * 与 Teaven Cloud 一样不持久化、不需要 Key、不进编辑表单；区别是模型列表
 * 来自宿主动态上报（utools.allAiModels / ztools.allAiModels），只有真正提供
 * 该能力的平台才会注入它。由 App 启动时调 setHostAiSupport() 装配。
 */
const HOST_AI_PROVIDER = {
  id: 'host-ai',
  label: '宿主 AI',
  baseUrl: '',
  models: ['auto'],
  aliases: { auto: '自动' },
  virtual: true,
  hostAi: true,
  hasKey: true
};

/** 宿主 AI 是否已装配（未装配时不出现在列表里）。 */
let _hostAiSupported = false;

/**
 * 模型别名权威映射的内置部分：不依赖用户存储，永远生效。
 * - auto → 自动：Teaven AI 虚拟服务商的默认模型，由服务端自动选模型。
 */
const BUILTIN_MODEL_ALIASES = {
  auto: '自动'
};

/**
 * 装配宿主内置 AI 能力（由 App 启动时调用）。
 * 只有支持该能力的平台才会注入虚拟服务商；模型列表取宿主实时上报的值，
 * 空列表时至少保留 auto（走宿主默认模型）。
 * @param {object} params
 * @param {string} params.hostName 宿主显示名（如 uTools / ZTools）
 * @param {Array<{id:string,label:string,value?:string}>} [params.models] 宿主上报模型
 */
export function setHostAiSupport({ hostName, models = [] } = {}) {
  if (!hostName) {
    _hostAiSupported = false;
    return;
  }
  const list = (Array.isArray(models) ? models : [])
    .map((m) => String(m?.value || m?.id || '').trim())
    .filter(Boolean);
  HOST_AI_PROVIDER.label = `${hostName} AI（免配置）`;
  HOST_AI_PROVIDER.models = list.length ? list : ['auto'];
  HOST_AI_PROVIDER.aliases = {};
  if (list.length) {
    // 用宿主返回的 label 做展示别名，value/id 作真实执行模型名
    for (const m of models) {
      const value = String(m?.value || m?.id || '').trim();
      const label = String(m?.label || '').trim();
      if (value && label) {
        HOST_AI_PROVIDER.aliases[value] = label;
      }
    }
  } else {
    HOST_AI_PROVIDER.aliases = { auto: '自动（宿主默认）' };
  }
  _hostAiSupported = true;
}

/** 已持久化的服务商 + 虚拟服务商（读取视图，仅供展示与选择）。 */
const _allProviders = () => {
  const virtuals = [TEAVEN_CLOUD_PROVIDER];
  if (_hostAiSupported) {
    virtuals.push(HOST_AI_PROVIDER);
  }
  return [...virtuals, ..._readProviders()];
};

/**
 * 旧版单套配置 → 新版两级配置的一次性迁移。
 * 已存在新版配置时不动；旧配置迁移后保留原键（只读，不再写入）。
 */
function _migrateLegacyConfig() {
  if (_migrated) {
    return;
  }
  _migrated = true;
  if (_readProviders().length > 0) {
    return;
  }
  const baseUrl = _readSync(STORAGE_KEYS.baseUrl) || '';
  const model = _readSync(STORAGE_KEYS.model) || '';
  const apiKey = _readLocal(STORAGE_KEYS.apiKeyLocal) || '';
  if (!baseUrl && !model && !apiKey) {
    return;
  }
  const provider = {
    id: _generateProviderId(),
    label: matchPresetId(baseUrl) ? String(matchPresetId(baseUrl)) : (baseUrl ? '自定义服务商' : '默认服务商'),
    baseUrl,
    models: model ? [model] : []
  };
  _writeProviders([provider]);
  if (apiKey) {
    _writeLocal(`${PROVIDER_KEY_PREFIX}${provider.id}`, apiKey);
  }
  if (baseUrl) {
    _writeSync(STORAGE_KEYS.activeProvider, provider.id);
  }
  if (model) {
    _writeSync(STORAGE_KEYS.activeModel, model);
  }
}

/**
 * 读取全部提供商（含 Key 与本机是否有 Key 的标记），UI 直接渲染用。
 * @returns {Array<{id:string,label:string,baseUrl:string,models:string[],key:string,hasKey:boolean}>}
 */
export function listProviders() {
  _migrateLegacyConfig();
  return _allProviders().map((provider) => {
    // 虚拟服务商不需要 Key，hasKey 直接标记为真，避免 UI 显示「缺 Key」
    if (provider.virtual) {
      return { ...provider };
    }
    const key = getProviderKey(provider.id);
    return { ...provider, key, hasKey: !!key };
  });
}

/**
 * 按 id 取提供商（不含 Key）。
 * @param {string} providerId
 * @returns {object|null}
 */
export function getProvider(providerId) {
  return _allProviders().find((provider) => provider.id === providerId) || null;
}

/**
 * 取模型的展示别名（唯一权威来源）：内置别名（auto→自动）优先，
 * 其次用户为该服务商配置的别名，都没有时返回真实模型名。
 *
 * 只对展示生效——执行请求仍用真实模型名，别名的增删改不影响调用。
 * @param {string} providerId 服务商 id
 * @param {string} model 真实模型名
 * @returns {string} 展示名
 */
export function getModelAlias(providerId, model) {
  const name = String(model || '');
  if (Object.prototype.hasOwnProperty.call(BUILTIN_MODEL_ALIASES, name)) {
    return BUILTIN_MODEL_ALIASES[name];
  }
  const provider = providerId ? getProvider(providerId) : null;
  const alias = provider?.aliases?.[name];
  return alias && String(alias).trim() ? String(alias) : name;
}

/**
 * 是否为「不可增删改模型/别名」的虚拟服务商。
 * Teaven Cloud 与宿主 AI 都是运行时注入的虚拟项，不进持久化存储，
 * 因此不能被改名、删除或增删改模型。
 * @param {string} providerId
 * @returns {boolean}
 */
const _isImmutableVirtual = (providerId) => (
  providerId === TEAVEN_CLOUD_PROVIDER.id || providerId === HOST_AI_PROVIDER.id
);

/**
 * 给某服务商的模型设置/清除别名。传空串清除别名（恢复显示真实模型名）。
 * 虚拟服务商（Teaven Cloud / 宿主 AI）不允许设置——别名由内置/宿主提供。
 * @param {string} providerId
 * @param {string} model 真实模型名
 * @param {string} alias 别名（空串 = 清除）
 * @returns {boolean} 是否成功
 */
export function setModelAlias(providerId, model, alias) {
  if (_isImmutableVirtual(providerId)) {
    return false;
  }
  const name = String(model || '').trim();
  if (!name) {
    return false;
  }
  const providers = _readProviders();
  const target = providers.find((provider) => provider.id === providerId);
  if (!target || !target.models.includes(name)) {
    return false;
  }
  const aliases = { ...(target.aliases || {}) };
  const value = String(alias || '').trim();
  if (value) {
    aliases[name] = value;
  } else {
    delete aliases[name];
  }
  target.aliases = aliases;
  _writeProviders(providers);
  return true;
}

/**
 * 新增一个提供商。
 * @param {object} params { label, baseUrl }
 * @returns {object} 新增的提供商（不含 Key）
 */
export function addProvider({ label = '', baseUrl = '' } = {}) {
  const providers = _readProviders();
  const provider = {
    id: _generateProviderId(),
    label: String(label || '').trim() || '未命名服务商',
    baseUrl: normalizeAiBaseUrl(baseUrl),
    models: []
  };
  providers.push(provider);
  _writeProviders(providers);
  return provider;
}

/**
 * 修改提供商的基础信息（label / baseUrl）。
 * @param {string} providerId
 * @param {object} patch { label?, baseUrl? }
 * @returns {boolean}
 */
export function updateProvider(providerId, patch = {}) {
  if (_isImmutableVirtual(providerId)) {
    return false;
  }
  const providers = _readProviders();
  const target = providers.find((provider) => provider.id === providerId);
  if (!target) {
    return false;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'label')) {
    target.label = String(patch.label || '').trim();
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'baseUrl')) {
    target.baseUrl = normalizeAiBaseUrl(patch.baseUrl);
  }
  _writeProviders(providers);
  return true;
}

/**
 * 删除提供商（连带删除本机 Key 与当前选中项指向它的引用）。
 * @param {string} providerId
 * @returns {boolean}
 */
export function removeProvider(providerId) {
  if (_isImmutableVirtual(providerId)) {
    return false;
  }
  const providers = _readProviders();
  const next = providers.filter((provider) => provider.id !== providerId);
  if (next.length === providers.length) {
    return false;
  }
  _writeProviders(next);
  _writeLocal(`${PROVIDER_KEY_PREFIX}${providerId}`, '');
  if ((_readSync(STORAGE_KEYS.activeProvider) || '') === providerId) {
    _writeSync(STORAGE_KEYS.activeProvider, next[0] ? next[0].id : '');
    _writeSync(STORAGE_KEYS.activeModel, next[0] && next[0].models[0] ? next[0].models[0] : '');
  }
  return true;
}

/**
 * 读取某提供商的 API Key（仅本机存储）。
 * @param {string} providerId
 * @returns {string}
 */
export function getProviderKey(providerId) {
  if (!providerId) {
    return '';
  }
  return _readLocal(`${PROVIDER_KEY_PREFIX}${providerId}`) || '';
}

/**
 * 写入某提供商的 API Key（仅本机，不随宿主账号同步）。
 * @param {string} providerId
 * @param {string} apiKey
 * @returns {boolean}
 */
export function setProviderKey(providerId, apiKey) {
  if (!providerId) {
    return false;
  }
  return _writeLocal(`${PROVIDER_KEY_PREFIX}${providerId}`, apiKey || '');
}

/**
 * 给提供商添加一个模型（重名忽略）。
 * @param {string} providerId
 * @param {string} modelName
 * @returns {boolean} 是否真的新增了
 */
export function addModel(providerId, modelName) {
  if (_isImmutableVirtual(providerId)) {
    return false;
  }
  const name = String(modelName || '').trim();
  if (!name) {
    return false;
  }
  const providers = _readProviders();
  const target = providers.find((provider) => provider.id === providerId);
  if (!target) {
    return false;
  }
  if (target.models.includes(name)) {
    return false;
  }
  target.models.push(name);
  _writeProviders(providers);
  return true;
}

/**
 * 从提供商删除一个模型；若删的是当前选中模型，自动切到剩余第一个。
 * @param {string} providerId
 * @param {string} modelName
 * @returns {boolean}
 */
export function removeModel(providerId, modelName) {
  if (_isImmutableVirtual(providerId)) {
    return false;
  }
  const providers = _readProviders();
  const target = providers.find((provider) => provider.id === providerId);
  if (!target) {
    return false;
  }
  const next = target.models.filter((model) => model !== modelName);
  if (next.length === target.models.length) {
    return false;
  }
  target.models = next;
  _writeProviders(providers);
  if ((_readSync(STORAGE_KEYS.activeProvider) || '') === providerId
    && (_readSync(STORAGE_KEYS.activeModel) || '') === modelName) {
    _writeSync(STORAGE_KEYS.activeModel, next[0] || '');
  }
  return true;
}

/**
 * 当前选中的「提供商 + 模型」。
 *
 * 选择有优先级：先认用户真正选中的服务商；若它一个模型都没有，就退到
 * 第一个有模型的服务商。历史缺陷：用户点预设建的空服务商（0 模型）
 * 会一直占着「使用中」，后来在另一个自定义服务商下加了模型也轮不到它，
 * 属性面板因此永远说未配置——用户看着填好的地址和 Key 一头雾水。
 * @returns {{providerId:string, model:string}}
 */
export function getActiveSelection() {
  _migrateLegacyConfig();
  const storedProviders = _readProviders();
  const selectedProviderId = _readSync(STORAGE_KEYS.activeProvider) || '';
  const selectedModel = _readSync(STORAGE_KEYS.activeModel) || '';

  // 虚拟服务商仅在用户显式选中时生效，不参与自动回退——
  // 否则新用户（或选中项失效的用户）会被默认切到它，违背「点击启用」的约定。
  if (selectedProviderId === TEAVEN_CLOUD_PROVIDER.id) {
    // 历史上这里存的是 'default'；虚拟服务商现统一为 'auto'，读取时平滑迁移。
    return { providerId: TEAVEN_CLOUD_PROVIDER.id, model: 'auto' };
  }
  if (selectedProviderId === HOST_AI_PROVIDER.id && _hostAiSupported) {
    const model = HOST_AI_PROVIDER.models.includes(selectedModel)
      ? selectedModel
      : HOST_AI_PROVIDER.models[0];
    return { providerId: HOST_AI_PROVIDER.id, model: model || 'auto' };
  }

  if (storedProviders.length === 0) {
    return { providerId: '', model: '' };
  }
  const selected = storedProviders.find((item) => item.id === selectedProviderId);

  if (selected && selected.models.length > 0) {
    const model = selected.models.includes(selectedModel) ? selectedModel : selected.models[0];
    return { providerId: selected.id, model };
  }

  const usable = storedProviders.find((item) => item.models.length > 0);
  if (usable) {
    const model = usable.models.includes(selectedModel) ? selectedModel : usable.models[0];
    return { providerId: usable.id, model };
  }

  const provider = selected || storedProviders[0];
  return { providerId: provider.id, model: '' };
}

/**
 * 保存当前选中的「提供商 + 模型」。
 * @param {string} providerId
 * @param {string} model
 * @returns {boolean}
 */
export function setActiveSelection(providerId, model) {
  _writeSync(STORAGE_KEYS.activeProvider, providerId || '');
  _writeSync(STORAGE_KEYS.activeModel, model || '');
  return true;
}

/**
 * 解析当前可用的执行目标（提供商 + 模型 + Key）。
 * @returns {{provider:object, model:string, apiKey:string}|null}
 */
export function resolveActiveTarget() {
  const { providerId, model } = getActiveSelection();
  const provider = providerId ? getProvider(providerId) : null;
  if (!provider || !model) {
    return null;
  }
  return { provider, model, apiKey: getProviderKey(provider.id) };
}

/**
 * 读取执行用配置（对上层保持「扁平」视图，避免每个调用方都处理两级结构）。
 * @returns {{ baseUrl:string, apiKey:string, model:string, systemPrompt:string, draft:string }}
 */
export function getAiConfig() {
  const systemPrompt = _readSync(STORAGE_KEYS.systemPrompt) || '';
  const draft = _readSync(STORAGE_KEYS.draft) || '';
  const target = resolveActiveTarget();
  if (!target) {
    return { baseUrl: '', apiKey: '', model: '', systemPrompt, draft };
  }
  return {
    baseUrl: target.provider.baseUrl,
    apiKey: target.apiKey,
    model: target.model,
    systemPrompt,
    draft
  };
}

/**
 * 写入一个字段（按字段的存储分层自动路由）。
 *
 * 只接受全局面板字段（systemPrompt / draft）。baseUrl / apiKey / model 属于
 * 提供商+模型两级结构，必须经 addProvider / setProviderKey / addModel 写入，
 * 用扁平接口直写会让两级数据不同步。
 *
 * @param {string} fieldKey AI_CONFIG_FIELDS 的键
 * @param {string} value
 * @returns {boolean} 是否成功持久化
 */
export function setAiConfigField(fieldKey, value) {
  if (fieldKey === 'baseUrl' || fieldKey === 'apiKey' || fieldKey === 'model') {
    console.warn(`[AI_CONFIG] 字段 ${fieldKey} 已由提供商/模型两级配置接管，请使用 addProvider/setProviderKey/addModel`);
    return false;
  }
  const field = AI_CONFIG_FIELDS[fieldKey];
  if (!field) {
    console.warn(`[AI_CONFIG] 未知配置字段: ${fieldKey}`);
    return false;
  }
  const text = value === null || value === undefined ? '' : String(value);
  const storageKey = _storageKeyOf(fieldKey);
  return field.storage === 'local' ? _writeLocal(storageKey, text) : _writeSync(storageKey, text);
}

/**
 * 判断主机是否属于「本机 / 局域网」范围。
 *
 * 只用于放宽 http：这类地址通常没有证书（路由器、NAS、内网网关、
 * 本机 Ollama 等），而流量根本不出内网，不存在公网明文泄露面。
 * 公网地址仍然强制 https。
 *
 * @param {string} host 主机名或 IP（不含端口）
 * @returns {boolean}
 */
function _isPrivateHost(host) {
  const name = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!name) {
    return false;
  }
  if (name === 'localhost' || name.endsWith('.localhost') || name === '::1') {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 127 || a === 10) {
      return true;
    }
    if (a === 192 && b === 168) {
      return true;
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return true;
    }
    // 169.254/16：链路本地，常见于直连设备的自建服务；
    // 但云厂商元数据端点（169.254.169.254）不是 AI 服务，排除掉
    if (a === 169 && b === 254) {
      return name !== '169.254.169.254';
    }
    return false;
  }
  // .local（mDNS）/ .lan / .internal / .home 等内网后缀
  return /\.(local|lan|internal|home)$/.test(name);
}

/**
 * 从地址文本里取主机名；解析失败返回空串。
 * @param {string} text
 * @returns {string}
 */
function _hostOf(text) {
  const raw = String(text || '').trim();
  if (!raw) {
    return '';
  }
  try {
    return new URL(raw).hostname || '';
  } catch {
    return '';
  }
}

/**
 * 规范化服务商根地址：去空格、去尾部斜杠，缺 scheme 时补上。
 *
 * 补 scheme 时会看主机：本机 / 局域网地址补 http://（这类设备几乎都没有
 * 证书，补 https 只会让人对着一个必然失败的地址排查），公网地址仍补
 * https://（Key 与图片不得走明文公网通道）。
 * @param {string} baseUrl
 * @returns {string}
 */
export function normalizeAiBaseUrl(baseUrl) {
  let text = String(baseUrl || '').trim();
  if (!text) {
    return '';
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    text = `${_isPrivateHost(_hostOf(`http://${text}`)) ? 'http' : 'https'}://${text}`;
  }
  return text.replace(/\/+$/, '');
}

/**
 * Chat Completions 端点：根地址已带 /chat/completions 则原样，否则补上。
 * @param {string} baseUrl
 * @returns {string}
 */
export function resolveChatCompletionsUrl(baseUrl) {
  const root = normalizeAiBaseUrl(baseUrl);
  if (!root) {
    return '';
  }
  return /\/chat\/completions$/i.test(root) ? root : `${root}/chat/completions`;
}

/**
 * 配置状态码（UI 文案与执行前置判断共用）。
 * @type {{READY:string, NO_PROVIDER:string, NO_MODEL:string, NO_BASE_URL:string, INSECURE_BASE_URL:string}}
 */
export const AI_CONFIG_STATUS = {
  READY: 'ready',
  NO_PROVIDER: 'no-provider',
  NO_MODEL: 'no-model',
  NO_BASE_URL: 'no-base-url',
  INSECURE_BASE_URL: 'insecure-base-url'
};

/**
 * 服务地址的问题码（空 / 明文公网），没问题返回空串。
 *
 * 抽成单一函数是因为「校验」（validateAiConfig）、「诊断文案」
 * （getAiConfigStatus）与「配置页输入提示」必须同一个口径：
 * 以前两处各自判断 https，一旦规则改动就会一边放行一边拒绝。
 *
 * 规则：本机 / 局域网地址允许 http（通常无证书、流量不出内网），
 * 公网地址必须 https（Key 与图片不得走明文公网通道）。
 *
 * @param {string} baseUrl
 * @returns {''|'no-base-url'|'insecure-base-url'}
 */
export function getAiBaseUrlIssue(baseUrl) {
  const root = normalizeAiBaseUrl(baseUrl);
  if (!root) {
    return AI_CONFIG_STATUS.NO_BASE_URL;
  }
  if (/^https:\/\//i.test(root)) {
    return '';
  }
  if (/^http:\/\//i.test(root) && _isPrivateHost(_hostOf(root))) {
    return '';
  }
  return AI_CONFIG_STATUS.INSECURE_BASE_URL;
}

/**
 * 配置完整性与合法性校验（保存前与执行前共用）。
 * @param {object} [config] 缺省自动读取
 * @returns {ok:boolean, errors:Record<string,string>}
 */
export function validateAiConfig(config = getAiConfig()) {
  const errors = {};
  // 虚拟服务商（Teaven Cloud 走后端中转、宿主 AI 走宿主模型）baseUrl 为空属正常；
  // 登录态检查放在执行入口，这里只校验「选中了模型」这一条，
  // 保持 AI_CONFIG 不依赖 IdentityClient / HostAdapter。
  const selectedId = getActiveSelection().providerId;
  const isVirtual = selectedId === 'teaven-cloud' || selectedId === 'host-ai';
  if (!isVirtual) {
    const issue = getAiBaseUrlIssue(config.baseUrl);
    if (issue === AI_CONFIG_STATUS.NO_BASE_URL) {
      errors.baseUrl = '请填写服务地址';
    } else if (issue === AI_CONFIG_STATUS.INSECURE_BASE_URL) {
      errors.baseUrl = '公网服务地址需要以 https:// 开头（本机或局域网地址可用 http://）';
    }
  }
  if (!String(config.model || '').trim()) {
    errors.model = '请填写模型名';
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

/**
 * 服务商是否已配置到可用程度（不要求填 Key：自建网关可能免鉴权）。
 * @param {object} [config]
 * @returns {boolean}
 */
export function isAiConfigReady(config = getAiConfig()) {
  return validateAiConfig(config).ok;
}

/**
 * 配置就绪状态 + 面向用户的诊断文案（唯一来源）。
 *
 * 为什么需要它：过去 UI 只有 isAiConfigReady() 一个布尔值，「没配服务商」
 * 「没加模型」「没填服务地址」「地址不是 https」四种完全不同的情况都被
 * 渲染成同一句「尚未配置服务商」。于是用户在配置页明明已经加好服务商与
 * 模型（右侧栏模型下拉都能选），属性面板却坚持说他没配置，谁也看不出
 * 还差的是服务地址。
 *
 * 文案里的入口统一写「头像 → AI 配置」，与编辑器属性面板的实际路径一致。
 *
 * @param {object} [config] 缺省自动读取
 * @returns {{ready:boolean, code:string, message:string, providerId:string, model:string}}
 */
export function getAiConfigStatus(config = getAiConfig()) {
  const selection = getActiveSelection();
  const providerId = selection.providerId || '';
  const model = String(config.model || '').trim();

  if (!providerId || listProviders().length === 0) {
    return {
      ready: false,
      code: AI_CONFIG_STATUS.NO_PROVIDER,
      message: '尚未添加服务商：请到「头像 → AI 配置」添加服务商与模型。',
      providerId,
      model
    };
  }
  if (!model) {
    return {
      ready: false,
      code: AI_CONFIG_STATUS.NO_MODEL,
      message: '服务商还没有模型：请到「头像 → AI 配置」添加一个模型名。',
      providerId,
      model
    };
  }

  // 虚拟服务商（Teaven Cloud / 宿主 AI）无 baseUrl/Key 要求，选中模型即为就绪。
  // 登录态 / 宿主能力检查放在 AI 执行入口，保持 AI_CONFIG 不依赖外部模块。
  if (providerId === 'teaven-cloud' || providerId === 'host-ai') {
    return { ready: true, code: AI_CONFIG_STATUS.READY, message: '', providerId, model };
  }

  const issue = getAiBaseUrlIssue(config.baseUrl);
  if (issue === AI_CONFIG_STATUS.NO_BASE_URL) {
    return {
      ready: false,
      code: AI_CONFIG_STATUS.NO_BASE_URL,
      message: '服务商缺少服务地址：请到「头像 → AI 配置」填写该服务商的服务地址。',
      providerId,
      model
    };
  }
  if (issue === AI_CONFIG_STATUS.INSECURE_BASE_URL) {
    return {
      ready: false,
      code: AI_CONFIG_STATUS.INSECURE_BASE_URL,
      message: '服务地址暂不可用：公网地址需要 https://，本机或局域网地址（如 http://192.168.1.10:8326）可以用 http。请到「头像 → AI 配置」检查服务地址。',
      providerId,
      model
    };
  }

  return { ready: true, code: AI_CONFIG_STATUS.READY, message: '', providerId, model };
}

/**
 * 命中预设时返回预设 id，供 UI 高亮。
 * @param {string} baseUrl
 * @returns {string|null}
 */
export function matchPresetId(baseUrl) {
  const root = normalizeAiBaseUrl(baseUrl);
  if (!root) {
    return null;
  }
  const hit = AI_SERVICE_PRESETS.find((preset) => preset.baseUrl && normalizeAiBaseUrl(preset.baseUrl) === root);
  return hit ? hit.id : null;
}

/**
 * 把 Key 打码用于界面展示（只留前后各 2 位）。
 * @param {string} apiKey
 * @returns {string}
 */
export function maskApiKey(apiKey) {
  const text = String(apiKey || '');
  if (!text) {
    return '';
  }
  if (text.length <= 7) {
    return '••••';
  }
  return `${text.slice(0, 2)}${'•'.repeat(7)}${text.slice(-2)}`;
}
