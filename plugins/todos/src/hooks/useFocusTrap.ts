import { useEffect, useRef, RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  '[tabindex]'
].join(',');

interface FocusTrapOptions {
  active: boolean;
  onClose: () => void;
}

/**
 * 弹层通用键盘行为：
 * - 打开时把焦点移入弹层（优先 [data-autofocus]，否则第一个可聚焦元素）
 * - Tab / Shift+Tab 在弹层内循环
 * - Esc 关闭弹层
 * - 关闭后把焦点还给打开弹层前的元素
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, { active, onClose }: FocusTrapOptions) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) {
      return;
    }

    const container = ref.current;
    if (!container) {
      return;
    }

    const previousActive = document.activeElement as HTMLElement | null;

    const getFocusable = () =>
      Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
        .filter(el => !el.hasAttribute('disabled') && el.tabIndex >= 0 && el.getAttribute('aria-hidden') !== 'true');

    if (!container.contains(document.activeElement)) {
      const initial =
        container.querySelector<HTMLElement>('[data-autofocus]') ||
        getFocusable()[0] ||
        container;
      if (initial === container && !container.hasAttribute('tabindex')) {
        container.setAttribute('tabindex', '-1');
      }
      initial.focus();
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab') {
        return;
      }

      const focusable = getFocusable();
      if (focusable.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement as HTMLElement | null;

      if (event.shiftKey) {
        if (current === first || current === container || !container.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else if (current === last || !container.contains(current)) {
        event.preventDefault();
        first.focus();
      }
    };

    // 使用捕获阶段，确保弹层的 Esc 优先于全局快捷键处理
    document.addEventListener('keydown', handleKeyDown, true);

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      if (previousActive && previousActive !== document.body && document.contains(previousActive)) {
        previousActive.focus();
      }
    };
  }, [active, ref]);
}
