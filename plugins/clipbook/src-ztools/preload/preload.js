const fs = require("fs/promises");
const { createActionPreferences } = require("./action-preferences.js");
const { createViewPreferences } = require("./view-preferences.js");
const { createHistoryPreferences } = require("./history-preferences.js");
const { compareImages } = require("./compare-images.js");

// ZTools 3.3.0 在分发回调前会把参数对象写入当前插件窗口的控制台。
// 仅这三种日志保留事件名，避免在 DevTools 中展开正文、路径或关键词。
const inputLogs = new Set(['插件进入参数:', '子输入框变化:', '插件设置子输入框值:']);
const log = window.console?.log;
if (log) {
    window.console.log = function (...args) {
        if (inputLogs.has(args[0])) args.length = 1;
        return log.apply(this, args);
    };
}

window.clipbookActionPreferences = createActionPreferences(window.ztools.dbStorage);
window.clipbookViewPreferences = createViewPreferences(window.ztools.dbStorage);
window.clipbookHistoryPreferences = createHistoryPreferences(window.ztools.dbStorage);
window.clipbookCompareImages = compareImages;
// 仅在预览本地图片时查询字节数，列表加载不逐条访问文件系统。
window.clipbookImageSize = imagePath => {
    if (typeof imagePath !== 'string' || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(imagePath)) return;
    if (!/\.(?:png|jpe?g|gif|webp|bmp|svg|tiff?|avif|heic|ico)$/i.test(imagePath)) return;
    return getImageSize(imagePath);
};

const MAX_TEXT_LENGTH = 5000;
const MAX_FILE_ITEMS = 20;

function normalizeToolType(type) {
    if (type === 'text' || type === 'image' || type === 'files') return type;
    return 'all';
}

function normalizeLimit(limit) {
    const parsed = Number(limit);
    if (!Number.isFinite(parsed)) return 10;
    return Math.min(100, Math.max(1, Math.floor(parsed)));
}

async function getImageSize(imagePath) {
    if (!imagePath) return undefined;
    try {
        const stat = await fs.stat(imagePath);
        return stat.size;
    } catch {
        return undefined;
    }
}

function mapTextItem(item) {
    const text = item.content || item.preview || '';
    return {
        id: item.id,
        type: 'text',
        text: text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text,
        timestamp: item.timestamp,
        truncated: text.length > MAX_TEXT_LENGTH,
        size: text.length
    };
}

async function mapImageItem(item) {
    return {
        id: item.id,
        type: 'image',
        image: item.imagePath,
        timestamp: item.timestamp,
        truncated: false,
        size: await getImageSize(item.imagePath)
    };
}

function mapFileItem(item) {
    const files = Array.isArray(item.files) ? item.files : [];
    const truncated = files.length > MAX_FILE_ITEMS;
    return {
        id: item.id,
        type: 'files',
        files: files.slice(0, MAX_FILE_ITEMS).map(file => ({
            name: file.name,
            path: file.path,
            type: file.isDirectory ? 'folder' : 'file',
            exist: !!file.exists
        })),
        timestamp: item.timestamp,
        truncated,
        size: files.length
    };
}

async function mapHistoryItem(item) {
    if (item.type === 'text') return mapTextItem(item);
    if (item.type === 'image') return await mapImageItem(item);
    if (item.type === 'file') return mapFileItem(item);
    return null;
}

window.ztools.registerTool('search_clipbook_history', async (params = {}) => {
    const query = typeof params.query === 'string' ? params.query.trim() : '';
    const type = normalizeToolType(params.type);
    const limit = normalizeLimit(params.limit);

    const filterType = type === 'files' ? 'file' : type;
    const options = type === 'all' ? undefined : { type: filterType };
    const items = [];
    let total = 0;

    // 新宿主直接给出分类总数，旧宿主按混合页遍历，最多保留 limit 条结果。
    const pageSize = 100;
    for (let page = 1; ; page++) {
        const result = await window.ztools.clipboard.getHistory(page, pageSize, query || undefined, options);
        for (const item of result.items) {
            if (options && item.type !== filterType) continue;
            total++;
            if (items.length < limit) items.push(item);
        }
        if (!options || result.type === filterType) {
            total = result.total;
            break;
        }
        if (!result.items.length || page * pageSize >= result.total) break;
    }
    const mappedItems = await Promise.all(items.map(mapHistoryItem));
    return { items: mappedItems.filter(Boolean), total };
});

