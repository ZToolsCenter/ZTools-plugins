/** 资源管理器默认折叠的重目录，打开「显示依赖/构建目录」后才可见。 */
export const HIDDEN_DIRS = new Set([
  'node_modules', 'dist', 'build', 'out', 'target', 'coverage', 'vendor', '.next', '.nuxt',
  '.cache', '.gradle', '.idea', '__pycache__',
]);

/** 点文件也值得在默认视图展示的常见配置。 */
export const COMMON_CONFIG = /^(\.env(?:\..*)?|\.gitignore|\.editorconfig|\.npmrc|\.nvmrc|\.prettierrc|\.eslintrc|\.gitattributes|\.gitmodules|\.dockerignore|\.prettierignore|\.eslintignore|\.stylelintignore)$/i;

export interface ExplorerVisibilityOptions {
  showHidden: boolean;
  showHeavy: boolean;
}

/**
 * 目录项是否应该渲染。
 *
 * 必须在 ProjectExplorerNode 与 FileTreeNode 之间保持一致，
 * 否则 reveal 会展开了一个「渲染时被过滤掉」的目录，文件永远定位不到。
 */
export function isExplorerEntryVisible(
  entry: { name: string; isDirectory: boolean },
  options: ExplorerVisibilityOptions,
): boolean {
  if (entry.name === '.git') return false;
  if (!options.showHeavy && entry.isDirectory && HIDDEN_DIRS.has(entry.name.toLowerCase())) return false;
  if (!options.showHidden && entry.name.startsWith('.') && !COMMON_CONFIG.test(entry.name)) return false;
  return true;
}

/**
 * reveal 到指定文件时，需要额外打开的显示开关。
 * 例如从 Git 面板打开 `.github/workflows/ci.yml` 就需要先显示隐藏目录。
 */
export function explorerVisibilityForPath(relativePath: string): ExplorerVisibilityOptions {
  const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
  // 最后一段是目标文件自身，不参与目录过滤判断
  const directories = parts.slice(0, -1);
  let showHidden = false;
  let showHeavy = false;
  for (const part of directories) {
    if (HIDDEN_DIRS.has(part.toLowerCase())) {
      // 重目录即使以 . 开头也只看 showHeavy 分支，避免误开 showHidden
      showHeavy = true;
    } else if (part.startsWith('.') && !COMMON_CONFIG.test(part)) {
      showHidden = true;
    }
  }
  return { showHidden, showHeavy };
}
