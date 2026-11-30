/**
 * 文件工具卡片的展示数据：语法语言、带行号的文本行、统一差异片段和结果信封。
 */

const path = require("node:path");

const FILE_LANGUAGE_BY_EXTENSION = {
  ".c": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".css": "css",
  ".go": "go",
  ".html": "html",
  ".htm": "html",
  ".java": "java",
  ".js": "javascript",
  ".jsx": "javascript",
  ".json": "json",
  ".md": "markdown",
  ".php": "php",
  ".py": "python",
  ".rb": "ruby",
  ".rs": "rust",
  ".scss": "scss",
  ".sh": "shell",
  ".sql": "sql",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".vue": "vue",
  ".xml": "xml",
  ".yaml": "yaml",
  ".yml": "yaml",
};

/**
 * 根据文件扩展名推导读取卡片使用的语法语言。
 * @param {string} filePath 文件绝对路径。
 * @returns {string} Highlight.js 可识别的语言标识；未知扩展名时为空。
 */
function resolveFileLanguage(filePath) {
  return FILE_LANGUAGE_BY_EXTENSION[path.extname(filePath).toLowerCase()] || "";
}

/**
 * 将文件文本拆成正文行，避免把单个末尾换行符误算成额外空白行。
 * @param {string} content 文件或读取窗口文本。
 * @returns {string[]} 不包含末尾行终止符的正文行。
 */
function splitFileLines(content) {
  if (!content) return [];
  return String(content)
    .replace(/\r?\n$/, "")
    .split(/\r?\n/);
}

/**
 * 将一段文件文本转换为保留原文件行号的结构化行数据。
 * @param {string} content 待读取的文本窗口。
 * @param {number} firstLine 第一行在原文件中的一基行号。
 * @returns {Array<{number: number, text: string}>} 可直接渲染的文件行。
 */
function createFileLines(content, firstLine = 1) {
  return splitFileLines(content).map((text, index) => ({
    number: firstLine + index,
    text,
  }));
}

/**
 * 使用统一差异算法计算带三行上下文的真实文件变更片段。
 * @param {string} filePath 发生变更的文件绝对路径。
 * @param {string} before 修改前文本。
 * @param {string} after 修改后文本。
 * @returns {Array<{path: string, oldText: string|null, newText: string}>} 按文件顺序排列的差异片段。
 */
function computeFileDiffs(filePath, before, after) {
  // diff 仅在写入或编辑文件后使用，延迟加载可缩短空会话 preload 执行时间。
  const { structuredPatch } = require("diff");
  const patch = structuredPatch("", "", before, after, undefined, undefined, {
    context: 3,
  });
  const diffs = [];
  for (const hunk of patch.hunks) {
    const oldLines = [];
    const newLines = [];
    for (const line of hunk.lines) {
      // 忽略补丁中的“末尾无换行”标记，它不是文件正文的一部分。
      if (line.startsWith("\\")) continue;
      const text = line.slice(1);
      if (line.startsWith("-")) oldLines.push(text);
      else if (line.startsWith("+")) newLines.push(text);
      else {
        oldLines.push(text);
        newLines.push(text);
      }
    }
    diffs.push({
      path: filePath,
      oldText: oldLines.length ? oldLines.join("\n") : null,
      newText: newLines.join("\n"),
    });
  }
  return diffs;
}

/**
 * 将模型可读结果与仅供界面使用的结构化卡片数据分开返回。
 * @param {unknown} output 发送给模型并保存为工具消息的结果。
 * @param {Record<string, unknown>} presentation 文件卡片展示数据。
 * @param {Array<Record<string, unknown>>} modelContext 需要注入下一模型步骤的多模态内容块。
 * @returns {{output: unknown, presentation: Record<string, unknown>, modelContext: Array<Record<string, unknown>>}} 工具结果信封。
 */
function createPresentedToolResult(output, presentation, modelContext = []) {
  return { output, presentation, modelContext };
}

module.exports = {
  FILE_LANGUAGE_BY_EXTENSION,
  resolveFileLanguage,
  splitFileLines,
  createFileLines,
  computeFileDiffs,
  createPresentedToolResult,
};
