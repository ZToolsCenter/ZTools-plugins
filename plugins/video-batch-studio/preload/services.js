const { webUtils, shell } = require('electron');
const path = require('node:path');
const { createQueue } = require('./files');
const { VIDEO_EXTENSIONS } = require('./recipe');

const host = window.ztools;
const queue = createQueue(host);
const pick = options => host.showOpenDialog(options) || [];
const pending = [];
let notify;

window.videoStudio = Object.freeze({
  onImport(handler) {
    notify = handler;
    while (pending.length) notify(pending.shift());
  },
  choose() {
    return queue.add(pick({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '视频', extensions: VIDEO_EXTENSIONS }]
    }));
  },
  drop(files) {
    return queue.add(Array.from(files, file => {
      try { return host.getPathForFile?.(file) || webUtils.getPathForFile(file); }
      catch { return ''; }
    }));
  },
  chooseDirectory() {
    const [folder] = pick({ properties: ['openDirectory', 'createDirectory'] });
    if (folder) queue.setDirectory(folder);
    return folder;
  },
  resetDirectory() { queue.setDirectory(undefined); },
  async chooseLogo() {
    const [file] = pick({ properties: ['openFile'], filters: [{ name: '水印图片', extensions: ['png', 'jpg', 'jpeg'] }] });
    if (!file) return;
    await queue.setLogo(file);
    return path.basename(file);
  },
  clearLogo() { return queue.setLogo(undefined); },
  start: (id, settings, report) => queue.start(id, settings, report),
  cancel: () => queue.cancel(),
  remove: id => queue.remove(id),
  reveal(id) {
    const output = queue.output(id);
    if (output) shell.showItemInFolder(output);
  }
});

host.onPluginEnter(async action => {
  let result;
  if (action?.type === 'files' && Array.isArray(action.payload)) {
    result = await queue.add(action.payload.map(item => item?.path || item?.filePath || item));
  } else if (['gif', 'cover', 'video-batch'].includes(action?.code)) {
    result = { mode: { gif: 'gif', cover: 'jpg', 'video-batch': 'video' }[action.code] };
  } else return;
  if (notify) notify(result);
  else pending.push(result);
});
host.onPluginOut?.(kill => { if (kill) queue.cancel(); });
window.addEventListener('beforeunload', () => queue.cancel());
