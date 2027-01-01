const STORAGE_KEY = 'clipbook-view-preferences';

function validPercent(value) {
    return Number.isFinite(value) && value >= 30 && value <= 65;
}

const THEME_KEY = 'clipbook-theme-color';
const ORDER_KEY = 'clipbook-tab-order';
const validColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const validOrder = value => Array.isArray(value) && value.length <= 32 &&
    value.every(key => typeof key === 'string' && /^[a-z-]{1,32}$/.test(key)) &&
    new Set(value).size === value.length;

function createViewPreferences(storage) {
    function store(key, value) {
        const result = storage.setItem(key, value);
        if (result === false || result?.ok === false || result?.success === false || result?.error) {
            throw new Error('剪贴簿显示设置保存失败');
        }
        return value;
    }

    function read() {
        const stored = storage.getItem(STORAGE_KEY);
        return {
            layout: stored?.layout === 'split' ? 'split' : 'compact',
            hoverPreview: stored?.hoverPreview === true,
            splitPercent: validPercent(stored?.splitPercent) ? stored.splitPercent : 40
        };
    }

    function save(layout, hoverPreview = read().hoverPreview, splitPercent = read().splitPercent) {
        if (layout !== 'compact' && layout !== 'split') {
            throw new TypeError('无效的剪贴簿布局');
        }
        if (typeof hoverPreview !== 'boolean') throw new TypeError('无效的悬停预览设置');
        if (!validPercent(splitPercent)) throw new TypeError('无效的分栏比例');
        return store(STORAGE_KEY, { layout, hoverPreview, splitPercent });
    }

    return {
        read, save,
        readTheme() {
            const color = storage.getItem(THEME_KEY);
            return validColor(color) ? color.toLowerCase() : null;
        },
        saveTheme(color) {
            if (!validColor(color)) throw new TypeError('主题颜色无效');
            return store(THEME_KEY, color.toLowerCase());
        },
        readOrder() {
            const keys = storage.getItem(ORDER_KEY);
            return validOrder(keys) ? keys : [];
        },
        saveOrder(keys) {
            if (!validOrder(keys)) throw new TypeError('标签顺序无效');
            return store(ORDER_KEY, keys);
        }
    };
}

module.exports = { createViewPreferences };
