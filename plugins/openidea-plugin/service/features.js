const { initService } = require("./init_service");
const { launchProject } = require("../utils/launcher");

/**
 * 搜索项目
 * @param searchWord 搜索词（空格分隔多关键词，需全部命中）
 * @returns 项目列表
 */
function search(searchWord) {
  const keywordList = String(searchWord || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  if (!keywordList.length) {
    return initService.projects.map(buildListItem);
  }

  return initService.projects
    .filter((project) => {
      // 项目名、路径、分支都参与匹配，方便按目录或分支快速定位
      const haystack = (
        project.name + " " + project.path + " " + project.branch + " " + project.group
      ).toLowerCase();
      return keywordList.every((keyword) => haystack.includes(keyword));
    })
    .map(buildListItem);
}

/**
 * 组装列表项（宿主列表模式只渲染 title / description / icon）
 * @param project 项目数据
 * @returns 列表项
 */
function buildListItem(project) {
  const descriptionParts = [];
  // 分组标签放最前，便于在长列表里按组扫读
  if (project.group) {
    descriptionParts.push("[" + project.group + "]");
  }
  if (project.remote) {
    descriptionParts.push("[远程]");
  } else if (project.missing) {
    descriptionParts.push("[目录缺失]");
  }
  descriptionParts.push(project.path);
  if (project.branch) {
    descriptionParts.push(project.branch);
  }
  const openedAtText = formatOpenedAt(project.openedAtMs);
  if (openedAtText) {
    descriptionParts.push(openedAtText);
  }

  return {
    title: project.name,
    description: descriptionParts.join(" · "),
    icon: initService.app ? initService.app.icon : "",
    // 以下字段供 select 使用，不影响列表渲染
    path: project.path,
    branch: project.branch,
    missing: project.missing,
    remote: project.remote
  };
}

/**
 * 打开时间格式化：今天/昨天只显示时分，今年省略年份
 * @param openedAtMs 打开时间戳（毫秒）
 * @returns 展示文本；无效时间返回空串
 */
function formatOpenedAt(openedAtMs) {
  const date = new Date(openedAtMs);
  if (!openedAtMs || Number.isNaN(date.getTime())) {
    return "";
  }
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  const timeText = pad(date.getHours()) + ":" + pad(date.getMinutes());

  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isSameDay) {
    return "今天 " + timeText;
  }

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) {
    return "昨天 " + timeText;
  }

  const monthDay = pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  if (date.getFullYear() === now.getFullYear()) {
    return monthDay + " " + timeText;
  }
  return date.getFullYear() + "-" + monthDay;
}

exports.features = {
  all: {
    mode: "list",
    args: {
      // 进入插件应用时调用
      enter: (action, callbackSetList) => {
        if (window.ztools.isDev() && window.ztools.zbrowser) {
          window.ztools.zbrowser.devTools("undocked");
        }
        try {
          initService.init();
        } catch (error) {
          // 初始化失败也要回调，避免插件空白
          console.error("init failed:", error && error.message);
        }
        callbackSetList(search(""));
      },
      search: (action, searchWord, callbackSetList) => {
        callbackSetList(search(searchWord));
      },
      select: (action, itemData) => {
        const projectPath = itemData && typeof itemData.path === "string" ? itemData.path : "";
        window.ztools.hideMainWindow();
        launchProject(projectPath);
        window.ztools.outPlugin();
      },
      placeholder: "搜索 OpenIDEA 最近项目（名称 / 路径 / 分支）"
    }
  }
};

exports.search = search;
exports.formatOpenedAt = formatOpenedAt;
