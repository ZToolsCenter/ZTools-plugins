/**
 * 创建动态 Skill 工具；只有当前会话启用且未禁用模型调用的 Skill 才能加载。
 * @param {{getSkills: () => Array<Record<string, unknown>>, resolveSkillInvocation: (name: string, args: Record<string, unknown>) => Record<string, unknown>}} dependencies Skill 库接口。
 * @returns {{execute: Function}} Skill 工具执行接口。
 */
function createSkillTool(dependencies) {
  /**
   * 加载已启用 Skill 的指令和资源清单。
   * @param {Record<string, unknown>} args 包含 skill 名称和可选任务上下文的工具参数。
   * @param {{enabledSkills?: string[]}} context 当前会话能力上下文。
   * @returns {Record<string, unknown>} Skill 指令与资源。
   * @throws {Error} Skill 不存在、已禁用或未在当前会话中启用时抛出。
   */
  function execute(args, context = {}) {
    const skillName = String(args.skill || '');
    const enabledSkills = Array.isArray(context.enabledSkills) ? context.enabledSkills : [];
    const skill = dependencies.getSkills().find((item) => item.id === skillName || item.name === skillName);
    if (!skill || skill.disabled || (!enabledSkills.includes(skill.id) && !enabledSkills.includes(skill.name))) {
      throw new Error(`Skill "${skillName}" 未在当前会话中启用`);
    }
    return dependencies.resolveSkillInvocation(skillName, args);
  }

  return { execute };
}

module.exports = {
  createSkillTool,
};
