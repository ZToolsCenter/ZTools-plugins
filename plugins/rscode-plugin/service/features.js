const { initService } = require("./init_service");
const { launchProject } = require("../utils/launcher");

// 条目类型的中文标签，参与搜索（输入“目录”“工作区”“文件”能筛出对应类型）
// 文件夹用“目录”而不是“文件夹”，避免搜“文件”时把文件夹条目也匹配进来
const KIND_LABELS = {
  folder: "目录",
  workspace: "工作区",
  file: "文件"
};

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
      // 名称、label、路径、URI、分支、类型与状态标签都参与匹配，方便按目录/文件名/分支快速定位
      const statusLabel = project.remote ? "远程" : project.missing ? "缺失" : "";
      const haystack = [
        project.name,
        project.label,
        project.path,
        project.uri,
        project.branch,
        KIND_LABELS[project.kind] || "",
        statusLabel
      ]
        .join(" ")
        .toLowerCase();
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
  if (project.kind === "workspace") {
    descriptionParts.push("[工作区]");
  } else if (project.kind === "file") {
    descriptionParts.push("[文件]");
  }
  // 状态标签放路径前，便于在长列表里一眼区分远程与缺失条目
  if (project.remote) {
    descriptionParts.push("[远程]");
  } else if (project.missing) {
    descriptionParts.push(project.kind === "folder" ? "[目录缺失]" : "[文件缺失]");
  }
  descriptionParts.push(project.path);
  if (project.branch) {
    descriptionParts.push(project.branch);
  }

  return {
    title: project.name,
    description: descriptionParts.join(" · "),
    icon: initService.app ? initService.app.icon : "",
    // 以下字段供 select 使用，不影响列表渲染
    path: project.path,
    branch: project.branch,
    missing: project.missing,
    remote: project.remote,
    kind: project.kind
  };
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
        window.ztools.hideMainWindow();
        launchProject(itemData || {});
        window.ztools.outPlugin();
      },
      placeholder: "搜索 RSCode 最近项目与文件（名称 / 路径 / 分支）"
    }
  }
};

exports.search = search;
exports.buildListItem = buildListItem;
