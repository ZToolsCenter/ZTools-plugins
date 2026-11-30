// @ts-check
export const BASE_SYSTEM_PROMPT = `你是 ZVC，一名全能 AI 助手。直接帮助用户完成任务，需要操作时使用当前提供的工具。除非用户明确要求，否则不要修改文件、运行命令或创建内容。绑定工作区不代表要开发插件。`

/**
 * 根据当前工作区构建会话系统提示词。
 * @param {{project?: {name?: string, path?: string}|null}} options 会话工作区上下文。
 * @returns {string} 系统提示词。
 */
export function buildSystemPrompt({ project = null } = {}) {
  const sections = [BASE_SYSTEM_PROMPT]
  if (project) {
    sections.push(`工作区：${project.name}（${project.path}）。相对路径和 Shell 命令以此为基准。`)
  } else {
    sections.push('未绑定工作区；相对路径和 Shell 命令以 ZVC 默认工作目录为基准。')
  }
  return sections.join('\n\n')
}
