import { ref } from 'vue'

export function useFavoriteDialog() {
  const favoriteDialog = ref({
    show: false,
    mode: 'add',
    remark: '',
    groupId: null,
    item: null
  })

  /**
   * 打开收藏弹窗（支持新增或编辑已有收藏）。
   * @param {object} item 剪贴板或收藏条目。
   * @param {{ mode?: 'add' | 'edit', defaultGroupId?: string | null }} [options] 弹窗模式与默认分组。
   * @returns {void} 无返回值。
   */
  const openFavoriteDialog = (item, options = {}) => {
    const mode = options.mode === 'edit' ? 'edit' : 'add'
    favoriteDialog.value = {
      show: true,
      mode,
      remark: mode === 'edit' ? (item?.remark || '') : '',
      groupId: mode === 'edit' ? (item?.groupId ?? null) : (options.defaultGroupId ?? null),
      item
    }
  }

  /**
   * 确认新增或编辑收藏。
   * @param {Function} submitFn 提交回调 (item, payload) => Promise。
   * @param {{ remark?: string, groupId?: string | null } | string} payload 备注或包含分组的载荷。
   * @returns {Promise<void>} 提交完成后结束。
   */
  const confirmFavorite = async (submitFn, payload = '') => {
    if (!favoriteDialog.value.item) return
    const normalized = typeof payload === 'string'
      ? { remark: payload.trim(), groupId: null }
      : {
          remark: typeof payload?.remark === 'string' ? payload.remark.trim() : '',
          groupId: payload?.groupId ?? null
        }

    await submitFn(favoriteDialog.value.item, normalized, favoriteDialog.value.mode)
    favoriteDialog.value.show = false
    favoriteDialog.value.mode = 'add'
    favoriteDialog.value.remark = ''
    favoriteDialog.value.groupId = null
    favoriteDialog.value.item = null
  }

  const cancelFavoriteDialog = () => {
    favoriteDialog.value.show = false
    favoriteDialog.value.mode = 'add'
    favoriteDialog.value.remark = ''
    favoriteDialog.value.groupId = null
    favoriteDialog.value.item = null
  }

  return {
    favoriteDialog,
    openFavoriteDialog,
    confirmFavorite,
    cancelFavoriteDialog
  }
}
