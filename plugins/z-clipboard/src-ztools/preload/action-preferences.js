const STORAGE_KEY = 'clipboard-action-preferences'
const TRIGGERS = ['doubleClick', 'enter']
const ACTIONS = ['copy', 'paste']

/**
 * 提供剪贴板操作偏好的专用读取和保存入口。
 * @param {{getItem: Function, setItem: Function}} storage ZTools 插件存储。
 * @returns {{read: Function, save: Function}} 当前插件的偏好操作。
 */
function createActionPreferences(storage) {
    /**
     * 读取偏好，无效或缺失的设置沿用执行粘贴。
     * @returns {{doubleClick: string, enter: string}} 规范化后的操作偏好。
     */
    function read() {
        const stored = storage.getItem(STORAGE_KEY);
        return {
            doubleClick: stored?.doubleClick === 'copy' ? 'copy' : 'paste',
            enter: stored?.enter === 'copy' ? 'copy' : 'paste'
        };
    }

    /**
     * 更新一个触发方式，保留另一个触发方式的最新设置。
     * @param {'doubleClick' | 'enter'} trigger 要更新的触发方式。
     * @param {'copy' | 'paste'} action 要执行的动作。
     * @returns {{doubleClick: string, enter: string}} 保存后的操作偏好。
     * @throws 操作值无效或宿主存储失败时抛出错误。
     */
    function save(trigger, action) {
        // 保存前校验类型，防止意外写入无效偏好。
        if (!TRIGGERS.includes(trigger) || !ACTIONS.includes(action)) {
            throw new TypeError('无效的剪贴板操作设置');
        }
        const next = { ...read(), [trigger]: action };
        const result = storage.setItem(STORAGE_KEY, next);
        if (result === false || result?.ok === false || result?.error) {
            throw new Error('剪贴板设置保存失败');
        }
        return next;
    }

    return { read, save };
}

module.exports = { createActionPreferences };
