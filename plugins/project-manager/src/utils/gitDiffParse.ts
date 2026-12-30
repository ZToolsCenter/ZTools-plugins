/**
 * Git 补丁解析。
 *
 * 一次遍历同时产出 header、hunk、行号与增删统计，替换原先在组件里对同一段
 * 文本做三次 split 的写法。解析带硬上限：历史记录里的大文件（尤其是压缩成
 * 一行的 JSON）会产生几十万行 / 单行几 MB 的补丁，全量渲染会把 WebView 卡死。
 */

/** 最多渲染多少行 diff（超过部分不进入 DOM） */
export const DIFF_RENDER_LINE_LIMIT = 4000;
/** 单行最多展示多少字符（压缩后的 JSON 可能一整行就是几 MB） */
export const DIFF_LINE_DISPLAY_LIMIT = 2000;
const ELLIPSIS = '…';

export interface DiffLine {
  type: 'add' | 'del' | 'context';
  content: string;
  oldNum?: number;
  newNum?: number;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
  /** 原始行（用于拼接 hunk 补丁），内容不做截断 */
  rawLines: string[];
}

export interface ParsedGitDiff {
  /** 第一个 hunk 之前的文件头，拼接补丁时需要 */
  headers: string[];
  hunks: DiffHunk[];
  adds: number;
  dels: number;
  /** 超出渲染行数上限：hunk 内容不完整，此时不允许按 hunk 操作 */
  truncated: boolean;
  /** 被截断展示的超长行数量 */
  clampedLines: number;
}

const EMPTY_RESULT: ParsedGitDiff = {
  headers: [],
  hunks: [],
  adds: 0,
  dels: 0,
  truncated: false,
  clampedLines: 0,
};

function clampContent(content: string, limit: number): { text: string; clamped: boolean } {
  if (content.length <= limit) return { text: content, clamped: false };
  return { text: content.slice(0, limit) + ELLIPSIS, clamped: true };
}

/** 解析 `@@ -a,b +c,d @@` 的起始行号；解析不出来时返回 null */
function parseHunkStart(header: string): { oldStart: number; newStart: number } | null {
  const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(header);
  if (!match) return null;
  return { oldStart: Number(match[1]), newStart: Number(match[2]) };
}

export function parseGitDiff(
  raw: string,
  options: { maxLines?: number; maxLineLength?: number } = {},
): ParsedGitDiff {
  if (!raw) return { ...EMPTY_RESULT, headers: [], hunks: [] };

  const maxLines = Math.max(1, options.maxLines ?? DIFF_RENDER_LINE_LIMIT);
  const maxLineLength = Math.max(1, options.maxLineLength ?? DIFF_LINE_DISPLAY_LIMIT);

  const headers: string[] = [];
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldNum = 0;
  let newNum = 0;
  let adds = 0;
  let dels = 0;
  let rendered = 0;
  let truncated = false;
  let clampedLines = 0;
  let seenHunk = false;

  // split 只做一次；统计与渲染共用同一份数组
  const lines = raw.split('\n');
  const lastIndex = lines.length - 1;

  for (let index = 0; index <= lastIndex; index += 1) {
    const line = lines[index];
    // 结尾换行会多切出一个空串，不能当成一行空上下文
    if (index === lastIndex && line.length === 0) break;

    if (line.startsWith('@@')) {
      const starts = parseHunkStart(line);
      if (starts) {
        oldNum = starts.oldStart - 1;
        newNum = starts.newStart - 1;
      }
      seenHunk = true;
      if (rendered >= maxLines) {
        truncated = true;
        continue;
      }
      current = { header: line, lines: [], rawLines: [line] };
      hunks.push(current);
      continue;
    }

    if (!seenHunk) {
      // 文件头必须完整保留，拼接补丁要靠它
      if (line.length > 0) headers.push(line);
      continue;
    }

    if (line.startsWith('\\')) {
      // "\ No newline at end of file"：不代表一行内容，不能推进行号
      if (current && rendered < maxLines) current.rawLines.push(line);
      continue;
    }

    if (!current) continue;

    // 统计始终走全量，保证 +N/-N 与真实改动一致
    let type: DiffLine['type'] = 'context';
    if (line.startsWith('+')) {
      type = 'add';
      newNum += 1;
      adds += 1;
    } else if (line.startsWith('-')) {
      type = 'del';
      oldNum += 1;
      dels += 1;
    } else {
      oldNum += 1;
      newNum += 1;
    }

    if (rendered >= maxLines) {
      truncated = true;
      continue;
    }

    const content = type === 'context'
      ? (line.startsWith(' ') ? line.slice(1) : line)
      : line.slice(1);
    const clamped = clampContent(content, maxLineLength);
    if (clamped.clamped) clampedLines += 1;

    current.rawLines.push(line);
    current.lines.push({
      type,
      content: clamped.text,
      ...(type === 'add' ? { newNum } : type === 'del' ? { oldNum } : { oldNum, newNum }),
    });
    rendered += 1;
  }

  return { headers, hunks, adds, dels, truncated, clampedLines };
}
