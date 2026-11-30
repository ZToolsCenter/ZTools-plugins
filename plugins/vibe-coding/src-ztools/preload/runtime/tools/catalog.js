/**
 * 内置工具目录的唯一来源：分组、模型可见定义、平台 Shell 方言、并发模式和超时策略。
 * 页面通过 window.zvcBridge.getToolCatalog() 读取，preload 的分发表也以这里的名称为准。
 */

const { SHELL_TIMEOUTS } = require('./shell-policy');

/**
 * 创建 OpenAI 兼容的函数工具定义。
 * @param {string} name 工具函数名称。
 * @param {string} description 工具用途说明。
 * @param {Record<string, unknown>} properties 参数属性定义。
 * @param {string[]} required 必填参数名称。
 * @returns {Record<string, unknown>} 函数工具定义。
 */
const functionTool = (name, description, properties = {}, required = []) => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: { type: 'object', properties, required, additionalProperties: false },
  },
});

const TOOL_GROUPS = [
  {
    id: 'files',
    label: 'File Operations',
    tools: [
      functionTool('read', '读取文本文件或图片。文本默认最多返回 2000 行或 50 KB，可使用 offset/limit 按行继续；图片会在模型支持视觉时作为图片内容提供。编辑前必须先读取。', {
        path: { type: 'string', description: '文件绝对路径，或相对于当前工作区/默认工作区根目录的路径。' },
        offset: { type: 'integer', description: '从第几行开始读取，从 1 开始。', minimum: 1 },
        limit: { type: 'integer', description: '最多读取多少行，最大 2000。', minimum: 1, maximum: 2000 },
      }, ['path']),
      functionTool('write', '创建或完整覆盖本机文本文件，并自动创建父目录。', {
        path: { type: 'string', description: '文件绝对路径，或相对于当前工作区/默认工作区根目录的路径。' },
        content: { type: 'string', description: '要写入的完整文件内容。' },
      }, ['path', 'content']),
      functionTool('edit', '对单个文件执行精确文本替换。每个 oldText 必须在原文件中唯一匹配，多个编辑不能重叠；调用前请先读取文件。', {
        path: { type: 'string', description: '文件绝对路径，或相对于当前工作区/默认工作区根目录的路径。' },
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: {
            type: 'object',
            properties: {
              oldText: { type: 'string', description: '必须唯一匹配的原始文本。' },
              newText: { type: 'string', description: '替换后的文本。' },
            },
            required: ['oldText', 'newText'],
            additionalProperties: false,
          },
        },
      }, ['path', 'edits']),
    ],
  },
  {
    id: 'search',
    label: 'Search',
    tools: [
      functionTool('grep', '使用 ripgrep 搜索文件内容，返回文件路径、行号和匹配文本；遵循 .gitignore。', {
        pattern: { type: 'string', description: '正则表达式或字面量搜索词。' },
        path: { type: 'string', description: '可选文件或目录，默认当前工作区。' },
        glob: { type: 'string', description: '可选文件 Glob，例如 **/*.vue。' },
        ignoreCase: { type: 'boolean', description: '是否忽略大小写，默认 false。' },
        literal: { type: 'boolean', description: '是否按字面量而不是正则搜索，默认 false。' },
        context: { type: 'integer', description: '匹配前后附带的上下文行数，最大 20。', minimum: 0, maximum: 20 },
        limit: { type: 'integer', description: '最大匹配数量，默认 100。', minimum: 1, maximum: 1000 },
      }, ['pattern']),
      functionTool('find', '使用 fd 按 Glob 查找文件和目录；遵循 .gitignore。', {
        pattern: { type: 'string', description: 'Glob 模式，例如 **/*.vue。' },
        path: { type: 'string', description: '可选搜索目录，默认当前工作区。' },
        limit: { type: 'integer', description: '最大结果数量，默认 1000。', minimum: 1, maximum: 10000 },
      }, ['pattern']),
      functionTool('ls', '列出单层目录内容，包含隐藏文件，目录名称以 / 结尾。', {
        path: { type: 'string', description: '可选目录，默认当前工作区。' },
        limit: { type: 'integer', description: '最大条目数量，默认 500。', minimum: 1, maximum: 5000 },
      }),
    ],
  },
  {
    id: 'shell',
    label: 'Shell Executor',
    tools: [
      functionTool('bash', '执行当前平台的本机 Shell 命令并实时返回过程输出。模型请求会根据宿主平台将该能力装配为 Bash 或 PowerShell。绑定工作区时默认在工作区执行，否则默认在插件数据目录的 workspace/ 子目录执行。开发服务器等长任务必须设置 background=true。', {
        command: { type: 'string' },
        background: { type: 'boolean', description: '后台执行时立即返回任务标识，不应用前台超时。', default: false },
        timeoutMs: {
          type: 'integer',
          description: '前台命令超时时间，单位毫秒。默认 120000（120 秒），最大 600000（10 分钟）。不要传入秒数。',
          minimum: SHELL_TIMEOUTS.minMs,
          maximum: SHELL_TIMEOUTS.maxMs,
          default: SHELL_TIMEOUTS.defaultMs,
        },
      }, ['command']),
      functionTool('list_background_shells', '列出 ZVC 启动的后台 Shell 进程。'),
      functionTool('read_background_shell_output', '读取后台 Shell 的输出。', {
        shell_id: { type: 'string' }, offset: { type: 'integer' },
      }, ['shell_id']),
      functionTool('kill_background_shell', '终止一个后台 Shell 进程。', {
        shell_id: { type: 'string' },
      }, ['shell_id']),
    ],
  },
  {
    id: 'tasks',
    label: 'Task Manager',
    tools: [
      functionTool('task_read', '读取当前会话的任务清单。任务仅属于本会话，并在新一轮用户消息开始时清空。'),
      functionTool('task_write', '覆盖当前会话的完整任务清单。每次必须提交完整列表，不能只提交变化项。', {
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              content: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
            },
            required: ['content', 'status'],
            additionalProperties: false,
          },
        },
      }, ['tasks']),
    ],
  },
  {
    id: 'web',
    label: 'Web Toolkit',
    tools: [
      functionTool('builtin_web_search', '搜索互联网并返回网页标题、链接和摘要。回答中必须引用结果链接。', {
        query: { type: 'string', description: '搜索关键词。' },
        count: { type: 'integer', description: '返回结果数量，默认 5，最多 10。' },
        language: { type: 'string', description: '语言或地区代码，例如 zh-CN、en-US、ja。默认 zh-CN。' },
      }, ['query']),
      functionTool('builtin_web_fetch', '读取并提取指定网页的正文。用户提供 URL 或搜索结果需要深入阅读时使用。', {
        url: { type: 'string', description: '以 http:// 或 https:// 开头的网页地址。' },
        offset: { type: 'integer', description: '从正文的字符位置开始读取，默认 0。' },
        length: { type: 'integer', description: '读取字符数，默认 30000，最多 30000。' },
      }, ['url']),
    ],
  },
];

// 模型侧 Shell 工具按宿主平台装配为唯一方言；能力面板仍只展示一个逻辑 bash 开关。
const SHELL_MODEL_TOOL_CONFIGS = Object.freeze({
  darwin: {
    name: 'bash',
    description: '在 macOS 中执行 Bash 命令并实时返回过程输出。每次调用使用独立的 Bash 兼容 POSIX Shell；不会保留 cd、变量或函数状态。绑定工作区时默认在工作区执行，否则默认在插件数据目录的 workspace/ 子目录执行。开发服务器等长任务必须设置 background=true。',
  },
  linux: {
    name: 'bash',
    description: '在 Linux 中执行 Bash 命令并实时返回过程输出。每次调用使用独立的 Bash 兼容 POSIX Shell；不会保留 cd、变量或函数状态。绑定工作区时默认在工作区执行，否则默认在插件数据目录的 workspace/ 子目录执行。开发服务器等长任务必须设置 background=true。',
  },
  win32: {
    name: 'powershell',
    description: '在 Windows 中执行 PowerShell 命令并实时返回过程输出。每次调用使用独立的 PowerShell 进程；不会保留位置、变量或函数状态。直接使用 PowerShell 语法，不要再次嵌套 powershell -Command 或 pwsh -Command；需要保留 $ 变量时优先使用单引号。绑定工作区时默认在工作区执行，否则默认在插件数据目录的 workspace/ 子目录执行。开发服务器等长任务必须设置 background=true。',
  },
});

// 只读工具允许同组并行，有副作用工具默认独占。
const PARALLEL_TOOL_NAMES = new Set([
  'read',
  'grep',
  'find',
  'ls',
  'task_read',
  'builtin_web_search',
  'builtin_web_fetch',
  'list_background_shells',
  'read_background_shell_output',
]);

// 普通会话保持纯对话；用户可在能力面板手动启用 Web 或本地工具。
const DEFAULT_ENABLED_TOOLS = Object.freeze([]);
const PLUGIN_DEVELOPMENT_TOOL_GROUPS = Object.freeze(['files', 'search', 'shell', 'tasks', 'web']);
// 页面等待工具结果的安全上限：非 Shell 工具固定等待，Shell 工具在命令超时之外预留收尾时间。
const TOOL_TIMEOUTS = Object.freeze({
  defaultMs: 130000,
  graceMs: 10000,
});

/**
 * 规范化宿主运行平台，避免未知值导致模型套用错误的 Shell 规则。
 * @param {unknown} platform 宿主进程提供的平台标识。
 * @returns {'darwin'|'linux'|'win32'|'unknown'} 受支持的平台标识。
 */
function normalizeRuntimePlatform(platform) {
  const value = String(platform || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(SHELL_MODEL_TOOL_CONFIGS, value) ? value : 'unknown';
}

/**
 * 获取逻辑工具的并发执行模式，未知工具采用独占策略并失败关闭。
 * @param {unknown} toolName 逻辑工具名称。
 * @returns {'parallel'|'exclusive'} 工具执行模式。
 */
function getToolExecutionMode(toolName) {
  return PARALLEL_TOOL_NAMES.has(String(toolName || '')) ? 'parallel' : 'exclusive';
}

/**
 * 生成当前平台的完整工具目录；返回值是可直接交给页面的普通 JSON 副本。
 * @param {unknown} platform 宿主进程平台标识。
 * @returns {{platform: string, groups: Array<{id: string, label: string, tools: Array<{name: string, modelName: string, mode: 'parallel'|'exclusive', description: string, definition: Record<string, unknown>}>}>, shellModelNames: string[], defaultEnabledTools: string[], pluginDevelopmentGroups: string[], timeouts: {defaultMs: number, graceMs: number, shell: {defaultMs: number, minMs: number, maxMs: number}}}} 工具目录。
 */
function getToolCatalog(platform = process.platform) {
  const normalizedPlatform = normalizeRuntimePlatform(platform);
  const shellConfig = SHELL_MODEL_TOOL_CONFIGS[normalizedPlatform] || null;
  const groups = TOOL_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    tools: group.tools.flatMap((tool) => {
      const name = tool.function.name;
      // 平台未知时不暴露可能使用错误方言的 Shell 工具。
      if (name === 'bash' && !shellConfig) return [];
      const definition = name === 'bash'
        ? { ...tool, function: { ...tool.function, name: shellConfig.name, description: shellConfig.description } }
        : tool;
      return [{
        name,
        modelName: definition.function.name,
        mode: getToolExecutionMode(name),
        description: tool.function.description,
        definition: JSON.parse(JSON.stringify(definition)),
      }];
    }),
  }));
  return {
    platform: normalizedPlatform,
    groups,
    // 历史会话可能来自其他平台，页面按全部 Shell 方言名识别终端卡片和超时策略。
    shellModelNames: [...new Set(Object.values(SHELL_MODEL_TOOL_CONFIGS).map((config) => config.name))],
    defaultEnabledTools: [...DEFAULT_ENABLED_TOOLS],
    pluginDevelopmentGroups: [...PLUGIN_DEVELOPMENT_TOOL_GROUPS],
    timeouts: {
      defaultMs: TOOL_TIMEOUTS.defaultMs,
      graceMs: TOOL_TIMEOUTS.graceMs,
      shell: { ...SHELL_TIMEOUTS },
    },
  };
}

/**
 * 列出目录中全部逻辑工具名称，供分发表校验覆盖范围。
 * @returns {string[]} 逻辑工具名称。
 */
function getLogicalToolNames() {
  return TOOL_GROUPS.flatMap((group) => group.tools.map((tool) => tool.function.name));
}

module.exports = {
  TOOL_GROUPS,
  SHELL_MODEL_TOOL_CONFIGS,
  PARALLEL_TOOL_NAMES,
  DEFAULT_ENABLED_TOOLS,
  PLUGIN_DEVELOPMENT_TOOL_GROUPS,
  TOOL_TIMEOUTS,
  normalizeRuntimePlatform,
  getToolExecutionMode,
  getToolCatalog,
  getLogicalToolNames,
};
