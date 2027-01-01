import { ref } from 'vue'

export function useContextMenu() {
  const contextMenu = ref({
    show: false,
    x: 0,
    y: 0,
    item: null,
    activeTab: 'all'
  })

  const showContextMenu = (event, item, activeTab) => {
    event.preventDefault()

    // 防止右键菜单在窗口边缘溢出不可见。
    const menuWidth = 176
    const menuHeight = 196
    const maxX = Math.max(8, window.innerWidth - menuWidth - 8)
    const maxY = Math.max(8, window.innerHeight - menuHeight - 8)

    contextMenu.value = {
      show: true,
      x: Math.min(event.clientX, maxX),
      y: Math.min(event.clientY, maxY),
      item,
      activeTab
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
