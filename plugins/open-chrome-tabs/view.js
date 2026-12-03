const host = window.ztools;
const connector = window.chromeTabConnector;
const results = document.querySelector('#results');
const statusLine = document.querySelector('#status');
const pairing = document.querySelector('#pairing');
const help = document.querySelector('#help');
const copy = document.querySelector('#copy');
const connectorRelease = 'https://github.com/BeautyChaser/ztools-chrome-tabs/releases/latest';

let session = null;
let query = '';
let tabs = [];
let matches = [];
let activeIndex = 0;
let snapshot = '';
let connected = false;
let incomplete = false;
let notice = '';

function tabKey(tab) {
  return tab && `${tab.client}/${tab.id}`;
}

function status(message) {
  const text = notice || message;
  if (statusLine.textContent !== text) statusLine.textContent = text;
}

function renderStatus() {
  if (!connected) return;
  let message = 'Chrome 当前没有打开的标签页';
  if (tabs.length) {
    message = matches.length ? `${matches.length} 个标签页` : '没有匹配的标签页';
    if (incomplete) message += ' · 部分 Chrome 配置暂时未响应';
  }
  status(message);
}

function select(index, scroll = false) {
  const previous = results.children[activeIndex];
  activeIndex = index;
  const next = results.children[index];
  if (previous && previous !== next) previous.setAttribute('aria-selected', 'false');
  if (!next) {
    results.removeAttribute('aria-activedescendant');
    return;
  }
  next.setAttribute('aria-selected', 'true');
  results.setAttribute('aria-activedescendant', next.id);
  if (scroll) next.scrollIntoView({ block: 'nearest' });
}

function render(preserveSelection = false) {
  const selectedKey = preserveSelection ? tabKey(matches[activeIndex]) : null;
  matches = window.searchChromeTabs(tabs, query);
  const windows = [...new Set(tabs.map(tab => `${tab.client}/${tab.windowId}`))].sort();
  const windowNumbers = new Map(windows.map((key, index) => [key, index + 1]));
  const rows = matches.map((tab, index) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'row';
    row.id = `result-${index}`;
    row.tabIndex = -1;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', 'false');
    const main = document.createElement('span');
    main.className = 'row-main';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = tab.title || '无标题';
    const url = document.createElement('span');
    url.className = 'url';
    url.textContent = tab.url || '正在加载地址';
    main.append(title, url);
    const windowNumber = document.createElement('span');
    windowNumber.className = 'window-number';
    windowNumber.textContent = `窗口 ${windowNumbers.get(`${tab.client}/${tab.windowId}`)}`;
    row.title = [title.textContent, tab.url, windowNumber.textContent].filter(Boolean).join('\n');
    row.append(main, windowNumber);
    row.addEventListener('pointermove', () => select(index), { passive: true });
    row.addEventListener('click', () => activate(tab));
    return row;
  });
  results.replaceChildren(...rows);
  if (!selectedKey) results.scrollTop = 0;
  help.hidden = !matches.length;
  select(Math.max(0, matches.findIndex(tab => tabKey(tab) === selectedKey)), preserveSelection);
  renderStatus();
}

async function refresh() {
  const current = session;
  if (!current || current.refreshing || current.switching) return;
  current.refreshing = true;
  try {
    const data = await connector.list();
    if (session !== current) return;
    const nextSnapshot = JSON.stringify(data.tabs);
    const same = snapshot === nextSnapshot && connected === data.connected;
    if (data.connected && !connected) notice = '';
    connected = data.connected;
    incomplete = data.incomplete;
    pairing.hidden = connected || Boolean(data.error);
    if (!connected) {
      status(data.error === 'port' ? '连接端口 43721 已被占用。释放端口后会自动重试。' :
        data.error ? '本机连接启动失败，正在自动重试。' : '等待 Chrome 连接');
    }
    if (!same) {
      tabs = data.tabs;
      snapshot = nextSnapshot;
      render(true);
    } else {
      renderStatus();
    }
  } finally {
    current.refreshing = false;
  }
}

async function activate(tab) {
  const current = session;
  if (!tab || !current || current.switching) return;
  current.switching = true;
  notice = '';
  let result;
  try {
    result = await connector.activate(tab.client, tab.id, tab.url);
  } catch {
    result = { ok: false };
  } finally {
    current.switching = false;
  }
  if (session !== current) return;
  if (result.ok) {
    // ZTools can reopen this same view without a new PluginEnter event.
    void refresh();
    await host.hideMainWindow(false);
    return;
  }
  notice = result.reason === 'stale' ? '该标签页已关闭或地址已变化，正在刷新。' : '切换失败。确认 Chrome 正在运行后重试。';
  status('');
  host.subInputFocus?.();
  void refresh();
}

function stop() {
  if (!session) return;
  clearInterval(session.timer);
  session = null;
  tabs = [];
  snapshot = '';
  matches = [];
  connected = false;
  notice = '';
  pairing.hidden = true;
  render();
  status('正在连接 Chrome…');
}

function updateQuery(details) {
  if (!session) return;
  const text = typeof details === 'string' ? details : details?.text ?? '';
  if (query === text) return;
  query = text;
  notice = '';
  render();
}

function start() {
  if (!connector || !host?.setSubInput) return status('请从 ZTools 打开这个插件。');
  if (!session) {
    session = { timer: setInterval(refresh, 1600) };
    status('正在连接 Chrome…');
    host.setExpendHeight?.(445);
    host.setSubInput(updateQuery, '搜索标签页标题或网址', true);
    if (query) host.setSubInputValue?.(query);
  }
  void refresh();
}

document.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229 || !matches.length) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    event.stopPropagation();
    const offset = event.key === 'ArrowDown' ? 1 : -1;
    select(Math.max(0, Math.min(matches.length - 1, activeIndex + offset)), true);
  } else if (event.key === 'Enter' && !event.target.closest?.('button')) {
    event.preventDefault();
    event.stopPropagation();
    void activate(matches[activeIndex]);
  }
});

copy.addEventListener('click', () => {
  notice = connector.copyPairingCode() ? '已复制配对码，请粘贴到 Chrome 扩展中。' : '配对码尚未就绪，请稍后重试。';
  status('');
});
document.querySelector('#download').addEventListener('click', () => {
  host.shellOpenExternal(connectorRelease);
});

host?.onPluginEnter?.(start);
host?.onPluginOut?.(stop);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refresh();
});
window.addEventListener('focus', () => { void refresh(); });
if (!document.hidden) start();
