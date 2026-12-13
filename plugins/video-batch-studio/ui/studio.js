const $ = id => document.getElementById(id);
const api = window.videoStudio;
const items = new Map();
const modes = document.querySelectorAll('[data-mode]');
const labels = { queued: '等待处理', running: '处理中', done: '已完成', error: '失败', canceled: '已取消' };
let mode = 'video';
let busy = false;
let stopping = false;
let hasLogo = false;
let previousDuration = '';
let previousWidth = '0';

function say(text, error = false) {
  $('summary').textContent = text;
  $('summary').classList.toggle('error', error);
}

function safe(handler) {
  return async event => {
    try { await handler(event); }
    catch (error) { say(error.message || String(error), true); }
  };
}

function selectMode(next) {
  if (mode === next) return;
  if (mode === 'video') {
    previousDuration = $('duration').value;
    previousWidth = $('width').value;
  }
  mode = next;
  for (const el of modes) el.setAttribute('aria-pressed', String(el.dataset.mode === mode));
  $('videoOptions').hidden = mode !== 'video';
  $('gifOptions').hidden = mode !== 'gif';
  $('durationField').hidden = mode === 'jpg';
  $('coverTip').hidden = mode !== 'jpg';
  $('startLabel').textContent = mode === 'jpg' ? '取帧位置（秒）' : '开始位置（秒）';
  $('duration').disabled = mode === 'jpg';
  $('duration').required = mode === 'gif';
  $('duration').max = mode === 'gif' ? '60' : '86400';
  $('duration').value = mode === 'gif' ? '5' : previousDuration;
  $('width').value = mode === 'gif' ? '480' : previousWidth;
}

function settings() {
  return {
    format: mode === 'video' ? $('format').value : mode,
    quality: $('quality').value,
    fps: Number($('fps').value),
    width: Number($('width').value),
    crop: $('crop').value,
    start: Number($('start').value),
    duration: mode === 'jpg' ? 0 : Number($('duration').value),
    watermark: hasLogo,
    position: $('position').value
  };
}

function bytes(value) {
  if (value < 1024) return value + ' B';
  const unit = Math.min(3, Math.floor(Math.log2(value) / 10));
  return (value / 1024 ** unit).toFixed(1) + ' ' + ['B', 'KB', 'MB', 'GB'][unit];
}

function updateRow(item) {
  const { state, row, file, result, percent, error } = item;
  row.dataset.state = state;
  const info = row.querySelector('small');
  const bar = row.querySelector('progress');
  const action = row.querySelector('.action');
  const size = bytes(file.size) + (result ? ' → ' + bytes(result.size) : '');
  info.textContent = size + ' · ' + labels[state] +
    (error ? ' · ' + error : '') + (state === 'running' && percent ? ' ' + percent + '%' : '');
  info.title = result?.path || error || '';
  bar.hidden = state !== 'running';
  if (percent) bar.value = percent;
  else bar.removeAttribute('value');
  action.hidden = state === 'queued';
  action.disabled = busy && !['running', 'done'].includes(state);
  action.textContent = state === 'running' ? '取消' : state === 'done' ? '定位' : '重试';
  row.querySelector('.remove').disabled = busy;
}

function refresh() {
  const all = [...items.values()];
  const remaining = all.filter(item => item.state !== 'done').length;
  $('count').textContent = all.length;
  $('empty').hidden = !!all.length;
  $('list').hidden = !all.length;
  $('run').hidden = busy;
  $('stop').hidden = !busy;
  $('stop').disabled = stopping;
  $('stop').textContent = stopping ? '正在停止…' : '停止全部';
  $('run').disabled = !all.length;
  $('run').textContent = !all.length ? '开始处理' : remaining ? '开始处理 (' + remaining + ')' : '重新导出全部';
  $('clear').disabled = busy || !all.length;
  for (const key of ['folder', 'settings', 'reset', 'add', 'empty', 'openSettings']) $(key).disabled = busy;
  for (const item of all) updateRow(item);
}

function remove(item) {
  api.remove(item.file.id);
  item.row.remove();
  items.delete(item.file.id);
}

function addFiles({ added, skipped, mode: requestedMode }) {
  if (requestedMode) {
    if (!busy) selectMode(requestedMode);
    return;
  }
  for (const file of added) {
    const row = $('entry').content.firstElementChild.cloneNode(true);
    const item = { file, row, state: 'queued' };
    row.querySelector('.type').textContent = file.name.split('.').at(-1).toUpperCase();
    const title = row.querySelector('strong');
    title.textContent = file.name;
    title.title = file.path;
    row.querySelector('progress').setAttribute('aria-label', file.name + ' 的处理进度');
    row.querySelector('.remove').onclick = safe(() => {
      remove(item);
      refresh();
      say('已从队列移除，文件保留在磁盘上。');
    });
    row.querySelector('.action').onclick = safe(() => {
      if (item.state === 'running') return api.cancel();
      if (item.state === 'done') return api.reveal(file.id);
      return run([item]);
    });
    items.set(file.id, item);
    $('list').append(row);
  }
  if (added.length || skipped) {
    let note = '已添加 ' + added.length + ' 个视频。';
    if (skipped) note += '跳过 ' + skipped + ' 项（重复、无效或超出 100 个上限）。';
    if (busy) note += '新文件将在下一批处理。';
    say(note, skipped > 0);
  }
  refresh();
}

async function run(batch) {
  if (busy || !batch.length || !$('options').reportValidity()) return;
  const recipe = settings();
  busy = true;
  stopping = false;
  for (const item of batch) {
    Object.assign(item, { state: 'queued', error: null, result: null, percent: 0 });
  }
  refresh();
  try {
    for (const [index, item] of batch.entries()) {
      if (stopping) { item.state = 'canceled'; continue; }
      say('正在处理 ' + (index + 1) + ' / ' + batch.length + ' · ' + item.file.name);
      item.state = 'running';
      updateRow(item);
      try {
        item.result = await api.start(item.file.id, recipe, percent => {
          item.percent = percent;
          updateRow(item);
        });
        item.state = 'done';
      } catch (error) {
        const message = error.message || String(error);
        item.state = message === '已取消' ? 'canceled' : 'error';
        if (item.state === 'error') item.error = message.slice(-480);
      }
      updateRow(item);
    }
    const count = state => batch.filter(item => item.state === state).length;
    const failed = count('error');
    say('完成 ' + count('done') + ' 项 · 失败 ' + failed + ' 项 · 取消 ' + count('canceled') + ' 项', failed > 0);
  } finally {
    stopping = false;
    busy = false;
    refresh();
  }
}

for (const button of modes) button.onclick = () => selectMode(button.dataset.mode);
$('add').onclick = $('empty').onclick = safe(async () => addFiles(await api.choose()));
$('clear').onclick = () => {
  for (const item of items.values()) remove(item);
  refresh();
  say('队列已清空，原片及导出文件均已保留。');
};
$('folder').onclick = safe(() => {
  const folder = api.chooseDirectory();
  if (!folder) return;
  $('folder').textContent = $('folder').title = folder;
  $('reset').hidden = false;
});
$('reset').onclick = () => {
  api.resetDirectory();
  $('folder').textContent = '原视频所在目录';
  $('folder').title = '';
  $('reset').hidden = true;
};
$('logo').onclick = safe(async () => {
  const name = await api.chooseLogo();
  if (!name) return;
  hasLogo = true;
  $('logo').textContent = name;
  $('clearLogo').hidden = $('positionField').hidden = false;
});
$('clearLogo').onclick = safe(async () => {
  await api.clearLogo();
  hasLogo = false;
  $('logo').textContent = '＋ 选择 PNG / JPG 图片';
  $('clearLogo').hidden = $('positionField').hidden = true;
});
$('options').onsubmit = event => event.preventDefault();
$('run').onclick = safe(() => {
  const all = [...items.values()];
  const remaining = all.filter(item => item.state !== 'done');
  return run(remaining.length ? remaining : all);
});
$('stop').onclick = () => {
  stopping = true;
  api.cancel();
  refresh();
};
window.addEventListener('dragover', event => {
  event.preventDefault();
  if (!busy && !$('engineSettings').open) $('queue').classList.add('dropping');
});
window.addEventListener('dragleave', event => {
  if (!event.relatedTarget) $('queue').classList.remove('dropping');
});
window.addEventListener('drop', safe(async event => {
  event.preventDefault();
  $('queue').classList.remove('dropping');
  if (!busy && !$('engineSettings').open) addFiles(await api.drop(event.dataTransfer.files));
}));

if (api) api.onImport(addFiles);
else {
  for (const id of ['settings', 'folder', 'empty', 'add']) $(id).disabled = true;
  say('请在 ZTools 中打开此插件，以访问本地视频。', true);
}
