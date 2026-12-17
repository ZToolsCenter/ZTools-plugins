import { useEffect, useCallback } from 'react';

interface ShortcutHandlers {
  onSave?: () => void;
  onDelete?: () => void;
  onSearch?: () => void;
  onToggleView?: () => void;
  onEscape?: () => void;
  onShowShortcuts?: () => void;
  onCalendarPrev?: () => void;
  onCalendarNext?: () => void;
  onCalendarToday?: () => void;
}

export function useKeyboardShortcuts(handlers: ShortcutHandlers) {
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    // Ctrl/Cmd + S: 保存
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      handlers.onSave?.();
    }

    // Ctrl/Cmd + D: 删除
    if ((e.ctrlKey || e.metaKey) && e.key === 'd') {
      e.preventDefault();
      handlers.onDelete?.();
    }

    // Ctrl/Cmd + F: 搜索
    if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
      e.preventDefault();
      handlers.onSearch?.();
    }

    // Ctrl/Cmd + E: 切换视图
    if ((e.ctrlKey || e.metaKey) && e.key === 'e') {
      e.preventDefault();
      handlers.onToggleView?.();
    }

    // Alt + ←/→: 日历翻页；Alt + T: 今天（输入框内不拦截）
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const target = e.target as HTMLElement | null;
      const isEditable = !!target && (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable
      );
      if (!isEditable) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          handlers.onCalendarPrev?.();
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          handlers.onCalendarNext?.();
          return;
        }
        if (e.key.toLowerCase() === 't') {
          e.preventDefault();
          handlers.onCalendarToday?.();
          return;
        }
      }
    }

    // Escape: 取消/关闭
    if (e.key === 'Escape') {
      handlers.onEscape?.();
    }

    // ?: 显示操作指引
    if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const target = e.target as HTMLElement;
      if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA' && !target.isContentEditable) {
        handlers.onShowShortcuts?.();
      }
    }
  }, [handlers]);

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);
}
