"use strict";

let state = null;

const folderIconPath =
  "M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2Z";
const revealIconPath =
  "M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7a5 5 0 0 0 0 10h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1ZM8 13h8v-2H8v2Zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4a5 5 0 0 0 0-10Z";

function createSvg(pathData) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const pathEl = document.createElementNS(ns, "path");
  pathEl.setAttribute("d", pathData);
  svg.appendChild(pathEl);
  return svg;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatTime(ts) {
  if (!ts) return "";
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (sameDay) return `今天 ${hm}`;
  if (isYesterday) return `昨天 ${hm}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hm}`;
}

function filterItems(items, query) {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const tokens = q.split(/\s+/).filter(Boolean);
  const scored = [];
  for (const item of items) {
    const title = item.title.toLowerCase();
    const haystack = `${title}\n${item.subtitle.toLowerCase()}`;
    if (!tokens.every((token) => haystack.includes(token))) continue;
    let score = 4;
    if (title === q) score = 0;
    else if (title.startsWith(q)) score = 1;
    else if (title.includes(q)) score = 2;
    else if (item.subtitle.toLowerCase().includes(q)) score = 3;
    scored.push({ item, score });
  }
  scored.sort((a, b) => a.score - b.score);
  return scored.map((entry) => entry.item);
}

function formatDiag(diag) {
  if (!diag) return "";
  const lines = ["诊断信息："];
  if (diag.error) {
    lines.push(`  ${diag.error}`);
  }
  if (diag.statePath) {
    lines.push(`  状态文件：${diag.statePath}${diag.stateExists ? "" : "（不存在）"}`);
  }
  const raw = diag.rawCounts || {};
  lines.push(
    `  原始记录：recent ${raw.recent || 0} 条 · 最近目录 ${raw.recentFolderOpened || 0} 个 · 会话 ${raw.sessions || 0} 个`
  );
  lines.push(`  有效项目：${diag.mappedCount || 0} 个`);
  if (diag.droppedNonexistent > 0) {
    lines.push(`  已跳过不存在的目录：${diag.droppedNonexistent} 个`);
  }
  return lines.join("\n");
}

function applyHeight() {
  if (!state) return;
  const { header, list, empty, diag } = state;
  const listH = list.hidden ? 0 : list.offsetHeight;
  const emptyH = empty.hidden ? 0 : empty.offsetHeight;
  const diagH = diag.hidden ? 0 : diag.offsetHeight;
  const headerH = header.hidden ? 0 : header.offsetHeight;
  const desired = Math.max(120, headerH + listH + emptyH + diagH + 4);
  ztools.setExpendHeight(desired);
}

function render() {
  if (!state) return;
  const { items, view, highlighted, list, empty, emptyTitle, emptyHint, diag, diagText, summary, query } = state;
  const filtered = query.trim().length > 0;
  summary.textContent = filtered
    ? `找到 ${view.length} / ${items.length} 个最近项目`
    : `Winc 最近项目 · ${items.length} 个`;

  if (view.length === 0) {
    list.hidden = true;
    list.innerHTML = "";
    empty.hidden = false;
    if (items.length === 0) {
      emptyTitle.textContent = "没有找到 Winc 最近项目";
      emptyHint.textContent = "先在 Winc 中打开一个项目文件夹，再回来刷新。";
      if (diagText) {
        diag.textContent = diagText;
        diag.hidden = false;
      } else {
        diag.hidden = true;
      }
    } else {
      emptyTitle.textContent = "没有匹配的最近项目";
      emptyHint.textContent = "换个目录名或路径关键字试试。";
      diag.hidden = true;
    }
  } else {
    list.hidden = false;
    empty.hidden = true;
    diag.hidden = true;
    list.innerHTML = "";
    const fragment = document.createDocumentFragment();
    view.forEach((item, index) => {
      const li = document.createElement("li");
      if (index === highlighted) li.classList.add("active");
      li.title = `${item.folder}\n回车打开${item.timestamp ? " · " + formatTime(item.timestamp) : ""}`;

      const iconWrap = document.createElement("div");
      iconWrap.className = "row-icon";
      iconWrap.appendChild(createSvg(folderIconPath));
      li.appendChild(iconWrap);

      const main = document.createElement("div");
      main.className = "row-main";

      const titleLine = document.createElement("div");
      titleLine.className = "row-title-line";
      const title = document.createElement("div");
      title.className = "row-title";
      title.textContent = item.title;
      titleLine.appendChild(title);
      if (item.session) {
        const badge = document.createElement("span");
        badge.className = "row-badge";
        badge.textContent = item.tabCount ? `会话 ${item.tabCount}` : "上次会话";
        titleLine.appendChild(badge);
      }
      main.appendChild(titleLine);

      const sub = document.createElement("div");
      sub.className = "row-path";
      sub.textContent = item.subtitle;
      main.appendChild(sub);
      li.appendChild(main);

      const right = document.createElement("div");
      right.className = "row-right";
      const time = document.createElement("div");
      time.className = "row-time";
      time.textContent = formatTime(item.timestamp);
      right.appendChild(time);

      const reveal = document.createElement("button");
      reveal.type = "button";
      reveal.className = "row-reveal";
      reveal.title = "在资源管理器中打开";
      reveal.setAttribute("aria-label", "在资源管理器中打开");
      reveal.appendChild(createSvg(revealIconPath));
      reveal.addEventListener("click", (event) => {
        event.stopPropagation();
        window.wincApi.reveal(item);
      });
      right.appendChild(reveal);
      li.appendChild(right);

      li.addEventListener("click", () => select(item));
      fragment.appendChild(li);
    });
    list.appendChild(fragment);
    const active = list.querySelector(".active");
    if (active) active.scrollIntoView({ block: "nearest" });
  }

  requestAnimationFrame(() => requestAnimationFrame(() => applyHeight()));
}

async function select(item) {
  if (!state || state.busy) return;
  state.busy = true;
  try {
    const result = await window.wincApi.open(item);
    if (result && result.ok) {
      ztools.hideMainWindow?.(false);
      ztools.outPlugin();
    } else {
      ztools.showNotification(`无法打开 Winc 项目：${(result && result.reason) || "未知错误"}`);
    }
  } catch (error) {
    ztools.showNotification(`无法打开 Winc 项目：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    if (state) state.busy = false;
  }
}

async function configureExecutable(button) {
  button.disabled = true;
  try {
    const result = await window.wincApi.configure();
    if (result && result.ok) {
      ztools.showNotification(`Winc 可执行文件已设置：${result.path}`);
    } else if (!result || !result.canceled) {
      ztools.showNotification(`设置 Winc 失败：${(result && result.reason) || "未知错误"}`);
    }
  } catch (error) {
    ztools.showNotification(`设置 Winc 失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    button.disabled = false;
  }
}

async function reload() {
  if (!state) return;
  let items = [];
  let diagText = "";
  try {
    items = await window.wincApi.list();
  } catch (error) {
    ztools.showNotification(`读取 Winc 最近项目失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (items.length === 0) {
    try {
      const detailed = await window.wincApi.diagnose();
      diagText = formatDiag(detailed && detailed.diag);
    } catch (error) {
      diagText = `诊断失败：${error instanceof Error ? error.message : String(error)}`;
    }
  }
  state.items = items;
  state.diagText = diagText;
  applyFilter(state.query || "");
}

function applyFilter(text) {
  if (!state) return;
  const query = typeof text === "string" ? text : "";
  state.query = query;
  state.view = filterItems(state.items, query);
  state.highlighted = 0;
  render();
}

document.addEventListener("keydown", (e) => {
  if (e.target && e.target.closest && e.target.closest("button")) return;
  if (!state || state.view.length === 0) return;
  if (e.key === "ArrowDown") {
    state.highlighted = Math.min(state.highlighted + 1, state.view.length - 1);
    render();
    e.preventDefault();
  } else if (e.key === "ArrowUp") {
    state.highlighted = Math.max(state.highlighted - 1, 0);
    render();
    e.preventDefault();
  } else if (e.key === "Home") {
    state.highlighted = 0;
    render();
    e.preventDefault();
  } else if (e.key === "End") {
    state.highlighted = state.view.length - 1;
    render();
    e.preventDefault();
  } else if (e.key === "Enter") {
    select(state.view[state.highlighted]);
    e.preventDefault();
  }
});

ztools.onPluginEnter(async () => {
  const header = document.getElementById("header");
  const list = document.getElementById("list");
  const empty = document.getElementById("empty");
  const emptyTitle = document.getElementById("empty-title");
  const emptyHint = document.getElementById("empty-hint");
  const diag = document.getElementById("diag");
  const summary = document.getElementById("summary");
  const refreshButton = document.getElementById("refresh");
  const configureButton = document.getElementById("configure");

  state = {
    items: [],
    view: [],
    query: "",
    highlighted: 0,
    busy: false,
    diagText: "",
    header,
    list,
    empty,
    emptyTitle,
    emptyHint,
    diag,
    summary,
  };

  refreshButton.onclick = () => {
    refreshButton.disabled = true;
    reload().finally(() => {
      refreshButton.disabled = false;
    });
  };
  configureButton.onclick = () => configureExecutable(configureButton);

  ztools.setSubInput((arg) => {
    applyFilter((arg && arg.text) || "");
  }, "搜索 Winc 最近项目");

  await reload();
  render();
});
