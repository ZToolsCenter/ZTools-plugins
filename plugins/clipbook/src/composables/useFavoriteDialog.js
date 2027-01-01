import { ref } from 'vue'

const createDialog = (item = null) => ({
  show: !!item,
  item,
  remark: '',
  group: '',
  tags: '',
  template: false,
  editing: false,
  creating: false,
  saving: false,
  saveFailed: false,
  saveError: ''
})

export function useFavoriteDialog() {
  const favoriteDialog = ref(createDialog())

  const openFavoriteDialog = (item, mode = 'add') => {
    const editing = mode === 'edit'
    favoriteDialog.value = {
      ...createDialog(item), editing, creating: mode === 'create',
      remark: editing ? item.remark || '' : '',
      group: editing ? item.group || '' : '',
      tags: editing ? item.tags?.join(', ') || '' : '',
      template: editing ? !!item.template : mode === 'create'
    }
  }

  const confirmFavorite = async (addFn, remark = favoriteDialog.value.remark) => {
    const dialog = favoriteDialog.value
    if (!dialog.item || dialog.saving) return false
    dialog.remark = remark
    dialog.saving = true
    dialog.saveFailed = false
    dialog.saveError = ''
    let saved
    try {
      saved = await addFn(dialog.item, remark.trim())
    } catch {
      saved = false
    }
    // 旧请求只能更新发起它的弹窗。
    dialog.saving = false
    dialog.saveFailed = saved !== true
    dialog.saveError = saved === 'duplicate' ? '该内容已收藏，无需重复收藏。' :
      saved === 'unavailable' ? '无法比较已有收藏，请检查图片或文件是否可访问。' : '收藏保存失败，请重试。'
    if (saved === true && favoriteDialog.value === dialog) favoriteDialog.value = createDialog()
    return saved === true
  }

  const cancelFavoriteDialog = () => {
    if (!favoriteDialog.value.saving) favoriteDialog.value = createDialog()
  }

  return {
    favoriteDialog,
    openFavoriteDialog,
    confirmFavorite,
    cancelFavoriteDialog
  }
}
