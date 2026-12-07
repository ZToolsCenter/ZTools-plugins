declare const ztools: any;

// 与 src/types.ts 中的 RecentItem 同步（内联以避免 ESM/CJS 编译产物在 sandboxed renderer 中报错）
interface RecentItem {
  id: string;
  kind: 'folder' | 'workspace' | 'remote';
  title: string;
  subtitle: string;
  rawPath: string;
  exists: boolean;
}

interface UIState {
  items: RecentItem[];
  view: RecentItem[];
  highlighted: number;
  loading: boolean;
  fuse: any;
  list: HTMLUListElement;
  empty: HTMLDivElement;
  diag: HTMLPreElement;
  diagText: string;
}

const HINT_NO_ITEMS = '没有找到最近的 VSCode 项目。先在 VSCode 中打开一次项目，再回来试试。';
const HINT_LOADING = '正在读取 VSCode 最近项目…';

let state: UIState | null = null;

document.addEventListener('keydown', (e: KeyboardEvent) => {
  if ((e.target as HTMLElement | null)?.closest?.('button')) return;
  if (!state || state.view.length === 0) return;
  if (e.key === 'ArrowDown') {
    state.highlighted = Math.min(state.highlighted + 1, state.view.length - 1);
    render();
    e.preventDefault();
  } else if (e.key === 'ArrowUp') {
    state.highlighted = Math.max(state.highlighted - 1, 0);
    render();
    e.preventDefault();
  } else if (e.key === 'Enter') {
    select(state.view[state.highlighted]);
    e.preventDefault();
  }
});

function render(): void {
  if (!state) return;
  const { list, empty, diag, view, highlighted, diagText, loading } = state;

  if (view.length === 0) {
    list.hidden = true;
    empty.hidden = false;
    empty.textContent = loading ? HINT_LOADING : HINT_NO_ITEMS;
    if (diagText && !loading) {
      diag.textContent = diagText;
      diag.hidden = false;
    } else {
      diag.hidden = true;
    }
  } else {
    list.hidden = false;
    empty.hidden = true;
    diag.hidden = true;

    list.innerHTML = '';
    view.forEach((it, idx) => {
      const li = document.createElement('li');
      if (idx === highlighted) li.classList.add('active');

      const t = document.createElement('div');
      t.className = 'title';
      t.textContent = it.title;
      li.appendChild(t);

      const s = document.createElement('div');
      s.className = 'subtitle';
      s.textContent = it.subtitle;
      li.appendChild(s);

      li.addEventListener('click', () => select(it));
      list.appendChild(li);
    });

    const active = list.querySelector('.active');
    if (active) (active as HTMLElement).scrollIntoView({ block: 'nearest' });
  }

  // Defer height adjustment until after DOM layout. Double rAF avoids the case
  // where a single rAF still races a measurement that depends on subsequent style flush.
  requestAnimationFrame(() => requestAnimationFrame(() => applyHeight()));
}

function applyHeight(): void {
  if (!state) return;
  const { list, empty, diag } = state;

  const listH = list.hidden ? 0 : list.offsetHeight;
  const emptyH = empty.hidden ? 0 : empty.offsetHeight;
  const diagH = diag.hidden ? 0 : diag.offsetHeight;
  const padding = 8;

  ztools.setExpendHeight(listH + emptyH + diagH + padding);
}

async function select(item: RecentItem): Promise<void> {
  // KEEP-IN-SYNC with src/select-actions.ts:decideSelectActions — the
  // sandboxed plugin view has no module loader so the policy lives inline
  // here AND as a pure function in src/ (tested). When you change one,
  // change the other.
  let r: { ok: boolean; reason?: string };
  try {
    r = await (window as any).recentApi.open(item);
  } catch (e) {
    ztools.showNotification(
      '启动 VSCode 失败（IPC 异常）：' + (e instanceof Error ? e.message : String(e))
    );
    return;
  }
  if (r.ok) {
    // 关闭 ztool 主窗口（不仅退出插件视图），让用户专注于刚启动的 VSCode
    ztools.hideMainWindow?.(false);
    ztools.outPlugin();
  } else {
    ztools.showNotification(
      '无法启动 VSCode：' + r.reason +
      '。请确认已安装稳定版 Visual Studio Code；Windows 用户可点击页面右上角按钮手动选择 Code.exe，Linux 用户需确保 code 命令可用。'
    );
  }
}

async function configureWindowsVSCode(button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  try {
    const result = await (window as any).recentApi.configureWindowsExecutable();
    if (result.ok) {
      ztools.showNotification('已设置 VSCode：' + result.path);
    } else if (!result.canceled) {
      ztools.showNotification('设置 VSCode 失败：' + result.reason);
    }
  } catch (e) {
    ztools.showNotification('设置 VSCode 失败（IPC 异常）：' + (e instanceof Error ? e.message : String(e)));
  } finally {
    button.disabled = false;
  }
}

function formatDiag(d: { diag: any }): string {
  const lines: string[] = ['诊断信息（list 为空时显示）:'];
  for (const p of d.diag.probes) {
    if (p.error) {
      lines.push(`  [${p.name}] ERROR: ${p.error}`);
    } else if (p.rawCount === null) {
      lines.push(`  [${p.name}] 源不存在或无法读取`);
    } else {
      lines.push(`  [${p.name}] 原始 ${p.rawCount} 条`);
    }
  }
  lines.push(`  mapper 输出: ${d.diag.mappedCount} 条`);
  lines.push(`  最终展示: ${d.diag.finalCount} 条 (因路径不存在丢弃 ${d.diag.droppedNonexistent} 条)`);
  if (d.diag.examplePath) {
    lines.push(`  样本路径: ${d.diag.examplePath}`);
  }
  return lines.join('\n');
}

ztools.onPluginEnter(async () => {
  const list = document.getElementById('list') as HTMLUListElement;
  const empty = document.getElementById('empty') as HTMLDivElement;
  const diag = document.getElementById('diag') as HTMLPreElement;
  const toolbar = document.getElementById('toolbar') as HTMLDivElement | null;
  const configureButton = document.getElementById('configure-vscode') as HTMLButtonElement | null;

  const isWindows = (window as any).recentApi?.platform === 'win32';
  if (toolbar) toolbar.hidden = !isWindows;
  if (configureButton) configureButton.onclick = () => configureWindowsVSCode(configureButton);

  const fuse = new (window as any).Fuse([], { keys: ['title', 'subtitle'], threshold: 0.4, includeScore: true });

  // 先渲染加载态：即使读取数据卡住，窗口也不会是一片空白（历史上因此表现为“转圈、点不动”）。
  state = { items: [], view: [], highlighted: 0, loading: true, fuse, list, empty, diag, diagText: '' };
  render();

  let items: RecentItem[] = [];
  let diagText = '';
  try {
    items = await (window as any).recentApi.list();
  } catch (e) {
    ztools.showNotification('读取 VSCode 历史失败：' + (e instanceof Error ? e.message : String(e)));
  }

  if (items.length === 0) {
    try {
      diagText = formatDiag(await (window as any).recentApi.diagnose());
    } catch (e) {
      diagText = '诊断失败: ' + (e instanceof Error ? e.message : String(e));
    }
  }

  state.items = items;
  state.view = items;
  state.highlighted = 0;
  state.loading = false;
  state.diagText = diagText;
  state.fuse = new (window as any).Fuse(items, { keys: ['title', 'subtitle'], threshold: 0.4, includeScore: true });

  ztools.setSubInput((arg: { text: string }) => {
    if (!state) return;
    const text = arg.text.trim();
    state.view = text ? state.fuse.search(text).map((r: any) => r.item) : state.items;
    state.highlighted = 0;
    render();
  }, '搜索 VSCode 项目');

  render();
});
