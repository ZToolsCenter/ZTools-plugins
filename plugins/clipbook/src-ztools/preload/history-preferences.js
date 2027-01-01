const RULES_KEY = 'clipbook-retention';
const PINS_KEY = 'clipbook-pinned-ids';
const MOTION_KEY = 'clipbook-motion';

const validId = id => Number.isSafeInteger(id) || (typeof id === 'string' && id.trim().length > 0);

function validateRules(value) {
    if (!Number.isInteger(value?.days) || value.days < 0 || value.days > 3650 ||
        !Number.isInteger(value?.limit) || value.limit < 0 || value.limit > 100000) {
        throw new TypeError('清理规则无效');
    }
    return { days: value.days, limit: value.limit };
}

function createHistoryPreferences(storage) {
    function save(key, value) {
        const result = storage.setItem(key, value);
        if (result === false || result?.ok === false || result?.success === false || result?.error) {
            throw new Error('设置保存失败');
        }
        return value;
    }

    function readPins() {
        const ids = storage.getItem(PINS_KEY) ?? [];
        if (!Array.isArray(ids) || !ids.every(validId)) throw new Error('读取置顶失败');
        return ids;
    }

    return {
        readPins,
        togglePin(id) {
            if (!validId(id)) throw new TypeError('记录编号无效');
            const ids = readPins();
            return save(PINS_KEY, ids.includes(id) ? ids.filter(item => item !== id) : [id, ...ids]);
        },
        readRules: () => validateRules(storage.getItem(RULES_KEY) ?? { days: 0, limit: 0 }),
        saveRules: value => save(RULES_KEY, validateRules(value)),
        readMotion: () => storage.getItem(MOTION_KEY) ?? 'system',
        saveMotion(value) {
            if (!['system', 'standard', 'subtle', 'off'].includes(value)) throw new TypeError('动画设置无效');
            return save(MOTION_KEY, value);
        }
    };
}

module.exports = { createHistoryPreferences };
