/**
 * 用户 Skill 库：同步随包内置 Skill、扫描元数据、构建 Skill 工具定义并加载指令。
 */

const fs = require("node:fs");
const path = require("node:path");
const { getPluginDataPaths } = require("./plugin-data");

const BUNDLED_SKILL_REVISIONS = { "develop-ztools-plugin": "15" };

let skillRootReady = false;

/**
 * 解析 Skill frontmatter 常用的 YAML 标量子集。
 * @param {unknown} rawValue frontmatter 原始值。
 * @returns {unknown} 规范化后的标量或数组。
 */
function parseYamlScalar(rawValue) {
  const value = String(rawValue ?? "").trim();
  if (value === "true") return true;
  if (value === "false") return false;
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  )
    return value.slice(1, -1);
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    return inner ? inner.split(",").map((item) => parseYamlScalar(item)) : [];
  }
  return value;
}

/**
 * 从 SKILL.md 中解析元数据和指令正文。
 * @param {unknown} content 原始 Markdown 文档。
 * @returns {{metadata: Record<string, unknown>, body: string}} 解析后的文档。
 */
function parseSkillFrontmatter(content) {
  const normalized = String(content || "").replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  if (!match) return { metadata: {}, body: normalized };
  const lines = match[1].split("\n");
  const metadata = {};
  for (let index = 0; index < lines.length; index += 1) {
    const item = lines[index].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!item) continue;
    const key = item[1];
    const rawValue = item[2].trim();
    if (rawValue === "|" || rawValue === ">") {
      const block = [];
      for (
        index += 1;
        index < lines.length &&
        (/^\s+/.test(lines[index]) || !lines[index].trim());
        index += 1
      )
        block.push(lines[index].replace(/^\s{2}/, "").replace(/^\t/, ""));
      index -= 1;
      metadata[key] = block.join(rawValue === ">" ? " " : "\n").trim();
      continue;
    }
    if (!rawValue) {
      const list = [];
      let cursor = index + 1;
      while (cursor < lines.length) {
        const listItem = lines[cursor].match(/^\s*-\s+(.*)$/);
        if (!listItem) break;
        list.push(parseYamlScalar(listItem[1]));
        cursor += 1;
      }
      if (list.length) index = cursor - 1;
      metadata[key] = list.length ? list : "";
      continue;
    }
    metadata[key] = parseYamlScalar(rawValue);
  }
  return { metadata, body: match[2] };
}

/**
 * 在目标不存在时递归复制内置 Skill 目录。
 * @param {string} source 源目录。
 * @param {string} target 目标目录。
 * @returns {void} 无返回值。
 */
function copyDirectoryIfMissing(source, target) {
  if (!fs.existsSync(source) || fs.existsSync(target)) return;
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const sourcePath = path.join(source, entry.name);
    const targetPath = path.join(target, entry.name);
    if (entry.isDirectory()) copyDirectoryIfMissing(sourcePath, targetPath);
    else if (entry.isFile()) fs.copyFileSync(sourcePath, targetPath);
  }
}

/**
 * 同步 ZVC 随包提供的指定版本内置 Skill。
 * @param {string} source 随插件打包的 Skill 源目录。
 * @param {string} target 用户目录中的 Skill 目标目录。
 * @param {string} skillId Skill 目录标识。
 * @returns {void} 无返回值。
 * @throws {Error} 内置 Skill 目录无法更新时抛出。
 */
function syncBundledSkill(source, target, skillId) {
  const revision = BUNDLED_SKILL_REVISIONS[skillId];
  if (!revision) {
    copyDirectoryIfMissing(source, target);
    return;
  }

  const revisionFile = path.join(target, ".zvc-bundled-revision");
  let installedRevision = "";
  try {
    installedRevision = fs.readFileSync(revisionFile, "utf8").trim();
  } catch {
    // 旧版内置 Skill 没有版本标记，需要在本次启动时刷新一次。
  }
  if (installedRevision === revision) return;

  // 只处理 ZVC 自己管理的内置 Skill 目录，不触碰其他用户 Skill。
  if (fs.existsSync(target))
    fs.rmSync(target, { recursive: true, force: true });
  copyDirectoryIfMissing(source, target);
  // 记录已安装版本，后续启动避免重复覆盖用户目录。
  fs.writeFileSync(revisionFile, revision, "utf8");
}

/**
 * 创建用户 Skill 根目录并补充尚未安装的内置 Skill。
 * @returns {void} 无返回值。
 */
function ensureSkillRoot() {
  if (skillRootReady) return;
  const skillRoot = getPluginDataPaths().skillRoot;
  // 用户目录仍是动态来源；仅补充缺失或版本过期的随包内置 Skill。
  fs.mkdirSync(skillRoot, { recursive: true });
  // 内置 Skill 与 preload 同属插件根目录 src-ztools/，位于 preload/ 的上一级。
  const bundledSkills = path.join(__dirname, "..", "skills");
  if (fs.existsSync(bundledSkills)) {
    for (const entry of fs.readdirSync(bundledSkills, {
      withFileTypes: true,
    })) {
      if (entry.isDirectory())
        syncBundledSkill(
          path.join(bundledSkills, entry.name),
          path.join(skillRoot, entry.name),
          entry.name,
        );
    }
  }
  // 当前 preload 生命周期内只同步一次内置 Skill，后续刷新仅扫描用户目录。
  skillRootReady = true;
}

/**
 * 扫描用户 ZVC Skill 库中的有效 Skill 目录。
 * @returns {Array<Record<string, unknown>>} Skill 元数据记录。
 */
function getSkills() {
  ensureSkillRoot();
  const skillRoot = getPluginDataPaths().skillRoot;
  const skills = [];
  for (const entry of fs.readdirSync(skillRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const skillPath = path.join(skillRoot, entry.name);
    const filePath = path.join(skillPath, "SKILL.md");
    if (!fs.existsSync(filePath)) continue;
    try {
      const { metadata } = parseSkillFrontmatter(
        fs.readFileSync(filePath, "utf8"),
      );
      skills.push({
        id: entry.name,
        name: String(metadata.name || entry.name),
        description: String(
          metadata.description || "加载此 Skill 的专业工作规范。",
        ),
        path: skillPath,
        context: metadata.context === "fork" ? "fork" : "normal",
        userInvocable: metadata["user-invocable"] !== false,
        disabled: metadata["disable-model-invocation"] === true,
        allowedTools: Array.isArray(metadata["allowed-tools"])
          ? metadata["allowed-tools"].map(String)
          : String(metadata["allowed-tools"] || ""),
      });
    } catch {
      /* 跳过损坏或格式错误的 Skill 目录。 */
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 有界递归枚举 Skill 目录中的附属资源。
 * @param {string} skillPath Skill 绝对目录。
 * @param {string} currentPath 当前扫描目录。
 * @param {number} depth 当前递归深度。
 * @param {Array<Record<string, unknown>>} output 已累计的资源记录。
 * @returns {Array<Record<string, unknown>>} Skill 相对资源记录。
 */
function listSkillAssets(
  skillPath,
  currentPath = skillPath,
  depth = 0,
  output = [],
) {
  if (depth > 8 || output.length >= 300) return output;
  for (const entry of fs.readdirSync(currentPath, { withFileTypes: true })) {
    if (
      output.length >= 300 ||
      entry.name.startsWith(".") ||
      entry.name === "node_modules"
    )
      continue;
    const absolutePath = path.join(currentPath, entry.name);
    const relativePath = path
      .relative(skillPath, absolutePath)
      .split(path.sep)
      .join("/");
    if (relativePath.toLowerCase() === "skill.md" || entry.isSymbolicLink())
      continue;
    if (entry.isDirectory()) {
      output.push({ path: relativePath, type: "directory" });
      listSkillAssets(skillPath, absolutePath, depth + 1, output);
    } else if (entry.isFile()) {
      output.push({
        path: relativePath,
        type: "file",
        size: fs.statSync(absolutePath).size,
      });
    }
  }
  return output;
}

/**
 * 将 Skill 资源渲染为提供给模型的紧凑目录列表。
 * @param {Array<Record<string, unknown>>} assets Skill 资源记录。
 * @returns {string} 相对路径 Markdown 列表。
 */
function formatSkillAssets(assets) {
  return assets
    .map((asset) => {
      const depth = String(asset.path).split("/").length - 1;
      const suffix = asset.type === "directory" ? "/" : "";
      return `${"  ".repeat(depth)}- ${asset.path}${suffix}`;
    })
    .join("\n");
}

/**
 * 根据当前会话选中的 Skill 动态构建工具定义。
 * @param {string[]} enabledSkillNames 已选中的 Skill 目录标识。
 * @returns {Record<string, unknown>|null} Skill 工具定义；未选择时返回 null。
 */
function getSkillToolDefinition(enabledSkillNames = []) {
  const active = getSkills().filter(
    (skill) => !skill.disabled && enabledSkillNames.includes(skill.id),
  );
  if (!active.length) return null;
  const available = active
    .map(
      (skill) =>
        `- ${skill.id}${skill.context === "fork" ? " [Sub-Agent]" : " [Direct]"}: ${skill.description}`,
    )
    .join("\n");
  return {
    type: "function",
    function: {
      name: "Skill",
      description: `Execute a selected Skill in the current conversation. When a selected Skill is relevant, invoke this tool as the first action before answering or using other tools. Do not invoke a Skill that is not listed below.\n\nAvailable skills:\n${available}`,
      parameters: {
        type: "object",
        properties: {
          skill: {
            type: "string",
            enum: active.map((skill) => skill.id),
            description: "要加载的 Skill 目录名称。",
          },
          args: { type: "string", description: "可选的 Skill 输入参数。" },
          task: { type: "string", description: "可选的当前任务说明。" },
          context: { type: "string", description: "可选的任务背景信息。" },
        },
        required: ["skill"],
        additionalProperties: false,
      },
    },
  };
}

/**
 * 为模型加载已选择 Skill 的指令和资源清单。
 * @param {string} skillName Skill 目录标识或显示名称。
 * @param {Record<string, unknown>} args Skill 参数和任务上下文。
 * @returns {{skill: string, name: string, description: string, skillPath: string, assets: Array<Record<string, unknown>>, instructions: string}} 已加载的指令和资源。
 * @throws {Error} Skill 未启用、目录缺失或文档不可用时抛出。
 */
function resolveSkillInvocation(skillName, args = {}) {
  const skill = getSkills().find(
    (item) => item.id === skillName || item.name === skillName,
  );
  if (!skill) throw new Error(`Skill "${skillName}" 不存在或未启用`);
  const raw = fs.readFileSync(path.join(skill.path, "SKILL.md"), "utf8");
  const { metadata, body } = parseSkillFrontmatter(raw);
  let instructions = body;
  const assets = listSkillAssets(skill.path);
  const argument = String(args.args || "");
  if (instructions.includes("$ARGUMENTS"))
    instructions = instructions.replace(/\$ARGUMENTS/g, argument);
  else if (argument) instructions += `\n\n### Input Arguments\n${argument}`;
  if (args.task)
    instructions += `\n\n### Current Task Request\n${String(args.task)}`;
  instructions += `\n\n### Skill Directory\n${skill.path}\nResolve relative paths mentioned by this Skill against the directory above. Read referenced files from references/ when needed, and execute relevant scripts from scripts/ using their absolute paths. Do not modify the Skill directory unless the user explicitly asks.`;
  if (assets.length)
    instructions += `\n\n### Skill Directory Assets\n${formatSkillAssets(assets)}`;
  return {
    skill: skill.id,
    name: String(metadata.name || skill.name),
    description: skill.description,
    skillPath: skill.path,
    assets,
    instructions,
  };
}

module.exports = {
  BUNDLED_SKILL_REVISIONS,
  parseYamlScalar,
  parseSkillFrontmatter,
  getSkills,
  listSkillAssets,
  formatSkillAssets,
  getSkillToolDefinition,
  resolveSkillInvocation,
};
