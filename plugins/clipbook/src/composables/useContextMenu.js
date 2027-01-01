import { ref } from 'vue'

export function useContextMenu() {
  const contextMenu = ref({
    show: false,
    x: 0,
    y: 0,
    item: null
  })

  const showContextMenu = (event, item, activeTab) => {
    // 收藏Tab不支持右键菜单
    if (activeTab === 'favorite') return

    event.preventDefault()
    contextMenu.value = {
      show: true,
      x: Math.max(0, Math.min(event.clientX, window.innerWidth - 148)),
      y: Math.max(0, Math.min(event.clientY, window.innerHeight - 132)),
      item: item
    }
  }

  const hideContextMenu = () => {
    contextMenu.value.show = false
  }

  return {
    contextMenu,
    showContextMenu,
    hideContextMenu
  }
}
