const PROJECT_NAME_DISPLAY_LIMIT = 16;

/** 仅缩短界面标签，项目数据和悬浮提示继续使用完整名称。 */
export function formatProjectDisplayName(name: string): string {
  const characters = Array.from(name);
  return characters.length > PROJECT_NAME_DISPLAY_LIMIT
    ? `${characters.slice(0, PROJECT_NAME_DISPLAY_LIMIT).join('')}…`
    : name;
}
