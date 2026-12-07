/**
 * EditorShell — App 的界面装配与浏览器事件适配层
 *
 * 存在的理由
 * ----------
 * App 过去一手包办了 UI 组件构造（11 处 getElementById）、全局事件绑定
 * （drag/drop/paste/keydown/wheel）、Toast 渲染（createElement + innerHTML）、
 * 面板显隐（classList 操作）以及偏好读写（localStorage）。这让 App 这个
 * 「应用编排器」同时扮演了视图层，也是 core 无法脱离浏览器运行的直接原因
 * （见 AGENTS.md §3）。
 *
 * 本模块把「界面」这一侧的全部知识集中到这里：
 *   - 需要哪些元素 id、长什么样、怎么显隐；
 *   - 哪些浏览器事件要绑、绑到哪儿、如何翻译成 EventBus 事件；
 *   - Toast 的 DOM 结构。
 *
 * App 只与它交互，拿到的是语义化结果（如 onZoomIn、showToast），
 * 不再出现 document / window。
 *
 * 设计取舍：没有把这些直接搬进 `ui/` 组件，是因为装配顺序与跨组件协调
 * （先建画布 → 再建面板 → 最后绑全局事件）属于应用启动流程；而绑定全局
 * 事件需要同时操纵多个组件。集中在 Shell 里比散进各组件更不易失配。
 */

import { getDomPort } from '../ports/DomPort.js';
import { eventBus } from '../index.js';
import { renderMarkdown } from '../utils/markdown.js';

/** 界面元素 id 清单 —— 与各端 index.html 的约定，集中一处便于核对 */
export const ELEMENT_IDS = {
  TOOLBAR: 'toolbar',
  OPTIONS_BAR: 'optionsbar',
  PANEL_AREA: 'panel-area',
  PROPERTY_PANEL: 'property-panel',
  LAYER_PANEL: 'layer-panel',
  HISTORY_PANEL: 'history-panel',
  STATUS_BAR: 'statusbar',
  ACCOUNT_PAGE: 'account-page',
  APP_ROOT: 'app',
  WELCOME: 'welcome',
  WELCOME_BTN: 'welcome-btn',
  WELCOME_DROP: 'welcome-drop',
  CANVAS_CONTAINER: 'canvas-container',
  CANVAS_AREA: 'canvas-area',
  ZOOM_CONTROL: 'zoom-control',
  ZOOM_IN: 'zoom-in',
  ZOOM_OUT: 'zoom-out',
  ZOOM_VALUE: 'zoom-value'
};

const TOAST_ICONS = {
  success: '<svg class="toast__icon" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.5"/><path d="M5 8l2 2 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  error: '<svg class="toast__icon" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.5"/><path d="M8 5v4M8 11h0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
};

class EditorShell {
  constructor() {
    this._bound = null;
    // 协议授权模态框的控制器（同时只允许存在一个）
    this._agreementModal = null;
  }

  // ── 元素查找 ──

  /** @param {string} id */
  el(id) {
    return getDomPort()?.getElementById?.(id) ?? null;
  }

  /** 取 SidePanelTabs 构造前就存在的静态挂载元素，一次性交给 App */
  getMountPoints() {
    return {
      toolbar: this.el(ELEMENT_IDS.TOOLBAR),
      optionsBar: this.el(ELEMENT_IDS.OPTIONS_BAR),
      sidePanel: this.el(ELEMENT_IDS.PANEL_AREA),
      statusBar: this.el(ELEMENT_IDS.STATUS_BAR),
      accountPage: this.el(ELEMENT_IDS.ACCOUNT_PAGE),
      appRoot: this.el(ELEMENT_IDS.APP_ROOT)
    };
  }

  /**
   * 取由 SidePanelTabs._render() 动态生成的面板挂载元素。
   * #property-panel / #layer-panel 不在初始 HTML 中，而是 SidePanelTabs
   * 构造时写入 DOM，因此必须在 SidePanelTabs 构造之后调用。
   */
  getPanelMountPoints() {
    return {
      propertyPanel: this.el(ELEMENT_IDS.PROPERTY_PANEL),
      layerPanel: this.el(ELEMENT_IDS.LAYER_PANEL),
      historyPanel: this.el(ELEMENT_IDS.HISTORY_PANEL)
    };
  }

  // ── 面板显隐 ──

  /**
   * 切换「欢迎页 ↔ 编辑区」的可见性。
   * @param {boolean} visible true = 显示编辑区（隐藏欢迎页）
   */
  setEditorVisible(visible) {
    const toggle = (id, hidden) => {
      const el = this.el(id);
      el?.classList?.toggle?.('hidden', hidden);
    };

    toggle(ELEMENT_IDS.WELCOME, visible);
    toggle(ELEMENT_IDS.CANVAS_CONTAINER, !visible);
    toggle(ELEMENT_IDS.ZOOM_CONTROL, !visible);
  }

  /**
   * 在 #app 上切换一个布局类。
   * @param {string} className
   * @param {boolean} on
   */
  toggleAppClass(className, on) {
    this.el(ELEMENT_IDS.APP_ROOT)?.classList?.toggle?.(className, !!on);
  }

  /**
   * 更新缩放百分比显示。
   * @param {number} zoomLevel
   */
  setZoomLabel(zoomLevel) {
    const label = this.el(ELEMENT_IDS.ZOOM_VALUE);
    if (label) {
      label.textContent = Math.round(zoomLevel * 100) + '%';
    }
  }

  /**
   * Fabric.js 未加载时的失败页。
   * @param {string} html
   */
  showFatalError(html) {
    const body = getDomPort()?.getBody?.();
    if (body) {
      body.innerHTML = html;
    }
  }

  // ── Toast ──

  /**
   * 显示一条 Toast。
   * @param {string} message
   * @param {'success'|'error'} [type]
   */
  showToast(message, type = 'success') {
    const port = getDomPort();
    const body = port?.getBody?.();
    if (!body) {
      return;
    }

    // 同时只保留一条，避免叠字
    const existing = port.querySelector?.('.toast');
    existing?.remove?.();

    const toast = port.createElement?.('div');
    if (!toast) {
      return;
    }

    toast.className = `toast toast--${type}`;
    toast.innerHTML = TOAST_ICONS[type] || '';

    const textEl = port.createElement?.('span');
    if (textEl) {
      textEl.textContent = message;
      toast.appendChild(textEl);
    }

    body.appendChild(toast);

    port.onElement?.(toast, 'animationend', () => {
      if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
    });
  }

  /**
   * 显示一条带操作按钮的提示条（如 AI 就地修改后的「应用 / 查看原图 / 撤销」）。
   *
   * 与 Toast 的区别：不自动消失——直到用户点了某个按钮，或进行了其它画布
   * 操作（视为默认同意，收起提示条）。按钮点击后通过 EventBus 触发约定的
   * 事件；收起时 emit 'toast:action:dismiss' 通知发起方做状态清理。
   *
   * @param {object} payload
   * @param {string} payload.message 提示正文
   * @param {Array<{label:string, event:string}>} [payload.actions] 按钮组
   * @param {number} [payload.timeoutMs] 可选超时（不传则不自动收起）
   */
  showActionToast({ message, actions = [], timeoutMs = 0 } = {}) {
    const port = getDomPort();
    const body = port?.getBody?.();
    if (!body || !message || actions.length === 0) {
      return;
    }

    // 同时只保留一条，避免叠字
    port.querySelector?.('.action-toast')?.remove?.();

    const bar = port.createElement?.('div');
    if (!bar) {
      return;
    }
    bar.className = 'action-toast';

    const renderContent = (contentMessage, contentActions) => {
      bar.innerHTML = '';
      const textEl = port.createElement?.('span');
      if (textEl) {
        textEl.className = 'action-toast__text';
        textEl.textContent = contentMessage;
        bar.appendChild(textEl);
      }
      contentActions.forEach((action) => {
        const btnEl = port.createElement?.('button');
        if (!btnEl) {
          return;
        }
        btnEl.type = 'button';
        btnEl.className = `action-toast__btn${action.primary ? ' action-toast__btn--primary' : ''}`;
        btnEl.textContent = action.label;
        bar.appendChild(btnEl);
        port.onElement?.(btnEl, 'click', () => {
          // keepOpen 的按钮（如「查看原图 ↔ 查看更改」切换）只派发事件，
          // 不收起提示条——它只是切换视图，不代表用户做出了最终决定。
          if (!action.keepOpen) {
            dismiss();
          }
          eventBus.emit(action.event);
        });
      });
    };

    body.appendChild(bar);
    renderContent(message, actions);

    // 「用户进行了其它操作」的判定信号：确认条以外的任何手势（点击画布/
    // 图层面板/工具栏、键盘快捷键）。刻意不用 canvas:objectModified 这类
    // 画布事件——AI 应用指令自身会触发异步的滤镜重算等事件回声，把监听
    // 挂在那里会在确认条出现的瞬间就被误触发，导致查看原图状态被提前清空。
    // pointerdown 走捕获阶段：先于画布交互处理，保证查看原图态下点其它
    // 位置时先把画面恢复到更改后（默认同意的对象是修改后的结果）。
    const unsubs = [];
    let dismissed = false;
    const detachGesture = () => {
      unsubs.forEach((off) => {
        if (typeof off === 'function') {
          off();
        }
      });
      unsubs.length = 0;
    };

    let timer = null;
    const dismiss = () => {
      if (dismissed) {
        return;
      }
      dismissed = true;
      if (timer) {
        clearTimeout(timer);
      }
      detachGesture();
      detachPointer();
      this._actionToastUpdate = null;
      if (bar.parentNode) {
        bar.parentNode.removeChild(bar);
      }
      eventBus.emit('toast:action:dismiss');
    };

    // 确认条以内的点击不算其它操作（查看原图/查看更改切换、应用、撤销）
    const onOutsidePointerDown = (e) => {
      if (e.target?.closest?.('.action-toast')) {
        return;
      }
      dismiss();
    };
    port.onElement?.(body, 'pointerdown', onOutsidePointerDown, true);
    const detachPointer = () => {
      port.offElement?.(body, 'pointerdown', onOutsidePointerDown);
    };

    // 无手势的键盘路径：切工具、Ctrl+Z / Ctrl+Y（手势路径的补充）
    ['tool:changed', 'history:undo', 'history:redo'].forEach((name) => {
      unsubs.push(eventBus.on(name, dismiss));
    });

    if (timeoutMs > 0) {
      timer = setTimeout(dismiss, timeoutMs);
    }

    // 查看原图/查看更改切换时更新文案与按钮（不重建提示条、不打断状态）
    unsubs.push(
      eventBus.on('toast:action:update', (payload) => {
        if (dismissed) {
          return;
        }
        if (typeof payload?.message === 'string') {
          message = payload.message;
        }
        if (Array.isArray(payload?.actions) && payload.actions.length > 0) {
          actions = payload.actions;
        }
        renderContent(message, actions);
      })
    );
  }

  // ── 全局事件绑定 ──

  /**
   * 绑定全局交互事件，把浏览器原生事件翻译成语义回调。
   *
   * @param {object} handlers
   * @param {(file: File) => void} handlers.onImageFile 拖拽/粘贴进来的图片文件
   * @param {(file: File) => void} handlers.onOraFile 拖拽/粘贴进来的 ORA 工程文件
   * @param {() => void} handlers.onPickImage 点击「选择图片」
   * @param {() => void} handlers.onZoomIn
   * @param {() => void} handlers.onZoomOut
   * @param {() => void} handlers.onZoomReset
   * @param {(e: KeyboardEvent) => void} handlers.onKeyDown 未被内部消化的按键
   * @param {(e: KeyboardEvent) => void} handlers.onKeyUp 按键释放（空格平移用）
   * @param {() => void} handlers.onWindowBlur 窗口失焦（避免空格状态卡住）
   * @param {(e: MouseEvent) => void} handlers.onCanvasMouseDown 画布区鼠标按下（捕获阶段，空格平移用）
   * @param {(e: MouseEvent) => void} handlers.onCanvasMouseMove 文档级鼠标移动（捕获阶段）
   * @param {(e: MouseEvent) => void} handlers.onCanvasMouseUp 文档级鼠标抬起（捕获阶段）
   * @param {(delta: number, pointer: object) => void} handlers.onWheelZoom
   * @returns {object} 解绑句柄，传给 unbindGlobalEvents
   */
  bindGlobalEvents(handlers) {
    const port = getDomPort();

    const isOra = (name) => String(name || '').toLowerCase().endsWith('.ora');
    const isPsd = (name) => String(name || '').toLowerCase().endsWith('.psd');

    const onDragOver = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };

    const onDrop = (e) => {
      e.preventDefault();
      e.stopPropagation();

      const file = e.dataTransfer?.files?.[0];
      if (!file) {
        return;
      }

      if (isOra(file.name)) {
        handlers.onOraFile?.(file);
        return;
      }
      if (isPsd(file.name)) {
        handlers.onPsdFile?.(file);
        return;
      }
      if (file.type?.startsWith('image/')) {
        handlers.onImageFile?.(file);
      }
    };

    const onPaste = (e) => {
      const items = e.clipboardData?.items;
      if (!items) {
        return;
      }

      for (const item of items) {
        if (item.type?.startsWith('image/')) {
          const file = item.getAsFile?.();
          if (file) {
            handlers.onImageFile?.(file);
          }
          break;
        }
      }
    };

    const onKeyDown = (e) => handlers.onKeyDown?.(e);
    const onKeyUp = (e) => handlers.onKeyUp?.(e);
    const onWindowBlur = () => handlers.onWindowBlur?.();

    // 空格平移：mousedown 绑在画布区祖先的**捕获阶段**，先于 Fabric 的
    // upperCanvasEl 监听器执行，这样按住空格时绘制/选择工具不会误响应。
    // mousemove/mouseup 绑在 document 捕获阶段，保证拖出画布仍能继续平移。
    const canvasArea = this.el(ELEMENT_IDS.CANVAS_AREA);
    const onCanvasMouseDown = (e) => handlers.onCanvasMouseDown?.(e);
    const onCanvasMouseMove = (e) => handlers.onCanvasMouseMove?.(e);
    const onCanvasMouseUp = (e) => handlers.onCanvasMouseUp?.(e);

    const onWheel = (e) => {
      e.preventDefault();
      // 滚轮向上 = 放大，与原实现一致
      const delta = e.deltaY > 0 ? -0.05 : 0.05;
      handlers.onWheelZoom?.(delta, e);
    };

    // 欢迎页按钮：选择图片
    const welcomeBtn = this.el(ELEMENT_IDS.WELCOME_BTN);
    const onWelcomeClick = () => handlers.onPickImage?.();
    port?.onElement?.(welcomeBtn, 'click', onWelcomeClick);

    // 欢迎图标等价于按钮
    const welcomeDrop = this.el(ELEMENT_IDS.WELCOME_DROP);
    const onWelcomeDropClick = () => welcomeBtn?.click?.();
    port?.onElement?.(welcomeDrop, 'click', onWelcomeDropClick);

    // 缩放控件
    const zoomIn = this.el(ELEMENT_IDS.ZOOM_IN);
    const onZoomInClick = () => handlers.onZoomIn?.();
    port?.onElement?.(zoomIn, 'click', onZoomInClick);

    const zoomOut = this.el(ELEMENT_IDS.ZOOM_OUT);
    const onZoomOutClick = () => handlers.onZoomOut?.();
    port?.onElement?.(zoomOut, 'click', onZoomOutClick);

    const zoomValue = this.el(ELEMENT_IDS.ZOOM_VALUE);
    const onZoomValueClick = () => handlers.onZoomReset?.();
    port?.onElement?.(zoomValue, 'click', onZoomValueClick);

    // 文档级与画布区事件
    port?.onDocument?.('dragover', onDragOver);
    port?.onDocument?.('drop', onDrop);
    port?.onDocument?.('paste', onPaste);
    port?.onDocument?.('keydown', onKeyDown);
    port?.onDocument?.('keyup', onKeyUp);
    port?.onWindow?.('blur', onWindowBlur);
    port?.onDocument?.('mousemove', onCanvasMouseMove, true);
    port?.onDocument?.('mouseup', onCanvasMouseUp, true);

    port?.onElement?.(canvasArea, 'mousedown', onCanvasMouseDown, true);
    port?.onElement?.(canvasArea, 'wheel', onWheel, { passive: false });

    this._bound = {
      onDragOver, onDrop, onPaste, onKeyDown, onKeyUp, onWindowBlur,
      onCanvasMouseDown, onCanvasMouseMove, onCanvasMouseUp, onWheel,
      onWelcomeClick, onWelcomeDropClick,
      onZoomInClick, onZoomOutClick, onZoomValueClick,
      welcomeBtn, welcomeDrop, zoomIn, zoomOut, zoomValue, canvasArea
    };

    return this._bound;
  }

  /** 解绑 bindGlobalEvents 注册的全部监听器 */
  unbindGlobalEvents() {
    const b = this._bound;
    if (!b) {
      return;
    }

    const port = getDomPort();
    port?.offDocument?.('dragover', b.onDragOver);
    port?.offDocument?.('drop', b.onDrop);
    port?.offDocument?.('paste', b.onPaste);
    port?.offDocument?.('keydown', b.onKeyDown);
    port?.offDocument?.('keyup', b.onKeyUp);
    port?.offWindow?.('blur', b.onWindowBlur);
    port?.offDocument?.('mousemove', b.onCanvasMouseMove, true);
    port?.offDocument?.('mouseup', b.onCanvasMouseUp, true);

    port?.offElement?.(b.canvasArea, 'mousedown', b.onCanvasMouseDown, true);
    port?.offElement?.(b.welcomeBtn, 'click', b.onWelcomeClick);
    port?.offElement?.(b.welcomeDrop, 'click', b.onWelcomeDropClick);
    port?.offElement?.(b.zoomIn, 'click', b.onZoomInClick);
    port?.offElement?.(b.zoomOut, 'click', b.onZoomOutClick);
    port?.offElement?.(b.zoomValue, 'click', b.onZoomValueClick);
    port?.offElement?.(b.canvasArea, 'wheel', b.onWheel);

    this._bound = null;
  }

  // ── 键盘辅助 ──

  /**
   * 当前焦点是否在文本输入控件里（用于放行快捷键给输入框）。
   * @returns {boolean}
   */
  isTextInputFocused() {
    const el = getDomPort()?.getActiveElement?.();
    if (!el) {
      return false;
    }

    const tagName = el.tagName?.toUpperCase?.();
    if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
      return true;
    }
    return !!el.isContentEditable;
  }

  /**
   * 打开系统文件选择框（无宿主能力时的降级方案）。
   * @param {string} accept
   * @param {(file: File) => void} onPick
   * @returns {boolean} 是否成功创建了选择框
   */
  openFilePicker(accept, onPick) {
    const port = getDomPort();
    const input = port?.createElement?.('input');
    if (!input) {
      return false;
    }

    input.type = 'file';
    input.accept = accept;
    input.onchange = (e) => {
      const file = e.target?.files?.[0];
      if (file) {
        onPick?.(file);
      }
    };
    input.click?.();
    return true;
  }

  // ── 用户协议授权模态框 ──

  /**
   * 打开用户协议授权模态框（两份协议各自勾选、一次授权）。
   *
   * 为什么在 EditorShell：创建 DOM、绑浏览器事件、切 class 是本层职责；
   * 「该不该弹、弹哪几份」由 AgreementGate/AgreementService 判定，
   * 「同意了之后怎么上报」由 App 调用 AgreementService 完成。
   *
   * 交互约定（策划 §6.1 / §6.2）
   * --------------------------
   * - 协议全文可滚动阅读；每份协议**独立勾选**，全部勾选后「同意并继续」才可用；
   * - 「在线查看」在新窗口打开服务端协议页（viewUrl）；没有 viewUrl 时不出现；
   * - 「暂不，仅使用本地功能」：关闭弹窗，本地编辑继续可用，在线服务受限；
   * - 「不同意并退出登录」：关闭弹窗，由 App 执行退出登录；
   * - 点遮罩不产生任何决定（防误触把「点一下」当成同意或拒绝）；
   * - Esc 等同「暂不」——任何情况下都不许把用户锁死在弹窗里。
   *
   * @param {object} options
   * @param {Array<object>} options.items 协议条目
   *   [{ type, title, version, text, viewUrl, status, textStale, textMismatch }]
   * @param {string} [options.notice] 顶部提示文案
   * @param {(url:string)=>void} [options.openUrl] 打开外链（宿主优先）
   * @param {boolean} [options.readOnly] 只读查看模式：隐藏决策按钮、只留「关闭」，
   *   用于用户在登录页主动点击协议链接阅读全文（不产生同意/暂不/拒绝动作）。
   * @returns {{nextAction: () => Promise<string>, update: Function, setBusy: Function, setError: Function, close: Function}}
   *   动作取值：'accepted' | 'deferred' | 'declined' | 'closed'
   */
  openAgreementModal(options = {}) {
    // 已经开着就复用，避免叠出两层弹窗
    if (this._agreementModal) {
      this._agreementModal.update(options);
      return this._agreementModal.controller;
    }

    const port = getDomPort();
    const body = port?.getBody?.();
    const modal = port?.createElement?.('div');
    if (!body || !modal) {
      // 无 DOM 环境（Node 冒烟/纯逻辑测试）：视作「暂不」，绝不让流程挂起
      const noop = () => {};
      return {
        nextAction: () => Promise.resolve('deferred'),
        update: noop,
        setBusy: noop,
        setError: noop,
        close: noop
      };
    }

    modal.id = 'agreement-modal';
    modal.className = 'agreement-modal';
    modal.setAttribute?.('role', 'presentation');
    // 骨架全部是静态标记；协议标题、版本、正文一律用 textContent 写入，
    // 服务端下发的文本不经过 innerHTML，杜绝把协议页当 HTML 执行的可能
    modal.innerHTML = `
      <div class="agreement-modal__backdrop"></div>
      <div class="agreement-modal__card" role="dialog" aria-modal="true" aria-labelledby="agreement-modal-title">
        <div class="agreement-modal__header">
          <h3 class="agreement-modal__title" id="agreement-modal-title">用户协议授权</h3>
          <p class="agreement-modal__subtitle">使用登录、官方 AI 编辑、积分等在线服务前，请先阅读并同意以下协议。不同意不影响本地编辑功能。</p>
        </div>
        <p class="agreement-modal__notice" hidden></p>
        <div class="agreement-modal__body"></div>
        <p class="agreement-modal__error" hidden></p>
        <div class="agreement-modal__footer">
          ${options.readOnly ? `
            <button type="button" class="agreement-modal__btn agreement-modal__btn--primary" data-role="close">关闭</button>
          ` : `
            <button type="button" class="agreement-modal__btn agreement-modal__btn--ghost" data-role="decline">不同意，退出登录</button>
            <button type="button" class="agreement-modal__btn" data-role="defer">暂不，仅使用本地功能</button>
            <button type="button" class="agreement-modal__btn agreement-modal__btn--primary" data-role="accept" disabled>同意并继续</button>
          `}
        </div>
      </div>`;
    if (options.readOnly) {
      modal.classList?.add?.('agreement-modal--readonly');
    }

    const readOnly = !!options.readOnly;
    const bodyEl = modal.querySelector?.('.agreement-modal__body');
    const noticeEl = modal.querySelector?.('.agreement-modal__notice');
    const errorEl = modal.querySelector?.('.agreement-modal__error');
    const acceptBtn = modal.querySelector?.('[data-role="accept"]');
    const deferBtn = modal.querySelector?.('[data-role="defer"]');
    const declineBtn = modal.querySelector?.('[data-role="decline"]');
    const closeBtn = modal.querySelector?.('[data-role="close"]');

    if (!bodyEl) {
      const noop = () => {};
      return {
        nextAction: () => Promise.resolve('deferred'),
        update: noop,
        setBusy: noop,
        setError: noop,
        close: noop
      };
    }

    const state = {
      items: Array.isArray(options.items) ? options.items.slice() : [],
      checked: new Map(),
      inputs: [],
      busy: false,
      closed: false
    };

    let resolveAction = null;
    let actionPromise = new Promise((resolve) => {
      resolveAction = resolve;
    });

    const emit = (action) => {
      const resolve = resolveAction;
      actionPromise = new Promise((resolve) => {
        resolveAction = resolve;
      });
      resolve?.(action);
    };

    const pendingItems = () => state.items.filter((item) => item.status !== 'ok');

    const allChecked = () => {
      const list = pendingItems();
      return list.length > 0 && list.every((item) => state.checked.get(item.type) === true);
    };

    const syncButtons = () => {
      if (acceptBtn) {
        acceptBtn.disabled = state.busy || !allChecked();
        acceptBtn.textContent = state.busy ? '正在确认…' : '同意并继续';
      }
      if (deferBtn) deferBtn.disabled = state.busy;
      if (declineBtn) declineBtn.disabled = state.busy;
      state.inputs.forEach((input) => {
        input.disabled = state.busy;
      });
      modal.classList?.toggle?.('agreement-modal--busy', state.busy);
    };

    const setError = (message) => {
      if (!errorEl) {
        return;
      }
      errorEl.textContent = message || '';
      errorEl.hidden = !message;
    };

    const setNotice = (message) => {
      if (!noticeEl) {
        return;
      }
      noticeEl.textContent = message || '';
      noticeEl.hidden = !message;
    };

    const renderItems = () => {
      bodyEl.innerHTML = '';
      state.inputs = [];

      state.items.forEach((item) => {
        const section = port.createElement?.('section');
        if (!section) {
          return;
        }
        section.className = 'agreement-modal__item';
        if (item.status === 'ok') {
          section.classList?.add?.('agreement-modal__item--accepted');
        }
        if (item.textMismatch) {
          section.classList?.add?.('agreement-modal__item--warn');
        }

        const head = port.createElement?.('div');
        head.className = 'agreement-modal__item-head';

        const titleEl = port.createElement?.('span');
        titleEl.className = 'agreement-modal__item-title';
        titleEl.textContent = `《${item.title || item.type}》`;
        head.appendChild(titleEl);

        const versionEl = port.createElement?.('span');
        versionEl.className = 'agreement-modal__item-version';
        versionEl.textContent = item.version ? `版本 ${item.version}` : '版本未知';
        head.appendChild(versionEl);

        if (item.status === 'ok') {
          const badge = port.createElement?.('span');
          badge.className = 'agreement-modal__badge';
          badge.textContent = '已同意';
          head.appendChild(badge);
        }

        if (item.viewUrl) {
          const link = port.createElement?.('a');
          link.className = 'agreement-modal__link';
          link.href = item.viewUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = '在线查看';
          port.onElement?.(link, 'click', (event) => {
            event?.preventDefault?.();
            if (typeof options.openUrl === 'function') {
              options.openUrl(item.viewUrl);
            } else {
              port.openExternalWindow?.(item.viewUrl);
            }
          });
          head.appendChild(link);
        }

        section.appendChild(head);

        const textEl = port.createElement?.('div');
        textEl.className = 'agreement-modal__text agreement-modal__markdown';
        textEl.tabIndex = 0;
        // 协议原文是 Markdown：先经 safe markdown 渲染（原文 HTML 已转义、
        // 危险链接已拦），再把「我们生成的 HTML」写入 innerHTML。
        // 绝不能把远程原文直接 innerHTML —— 那是 XSS 入口。
        const agreementHtml = item.text
          ? renderMarkdown(item.text)
          : '协议文本暂不可用，请点击「在线查看」阅读全文。';
        textEl.innerHTML = agreementHtml;
        section.appendChild(textEl);

        if (item.textMismatch) {
          const warn = port.createElement?.('p');
          warn.className = 'agreement-modal__warn';
          warn.textContent = '本地协议文本与服务端登记的内容不一致，请以「在线查看」的页面为准。';
          section.appendChild(warn);
        } else if (item.textStale) {
          const warn = port.createElement?.('p');
          warn.className = 'agreement-modal__warn';
          warn.textContent = '本地协议文本不是最新版本，建议升级客户端后重新确认。';
          section.appendChild(warn);
        }

        if (item.status !== 'ok' && !readOnly) {
          const label = port.createElement?.('label');
          label.className = 'agreement-modal__check';

          const input = port.createElement?.('input');
          input.type = 'checkbox';
          input.checked = state.checked.get(item.type) === true;
          port.onElement?.(input, 'change', () => {
            state.checked.set(item.type, !!input.checked);
            syncButtons();
          });

          const labelText = port.createElement?.('span');
          labelText.textContent = `我已阅读并同意《${item.title || item.type}》`;

          label.appendChild(input);
          label.appendChild(labelText);
          section.appendChild(label);
          state.inputs.push(input);
        }

        bodyEl.appendChild(section);
      });

      syncButtons();
    };

    const close = () => {
      if (state.closed) {
        return;
      }
      state.closed = true;
      this._agreementModal = null;
      modal.parentNode?.removeChild(modal);
      // 还在等动作的调用方（App）要能收到「弹窗已被关闭」而不是永远挂着
      emit('closed');
    };

    const update = (next = {}) => {
      if (state.closed) {
        return;
      }
      if (Array.isArray(next.items)) {
        state.items = next.items.slice();
      }
      // 被服务端驳回的条目版本/哈希已变，勾选必须重来：
      // 保留仍然有效的勾选，其余一律清空
      const valid = new Set(state.items.filter((item) => item.status !== 'ok').map((item) => item.type));
      for (const type of [...state.checked.keys()]) {
        if (!valid.has(type)) {
          state.checked.delete(type);
        }
      }
      state.busy = false;
      setError('');
      if (next.notice !== undefined) {
        setNotice(next.notice);
      }
      renderItems();
    };

    const setBusy = (flag) => {
      state.busy = !!flag;
      syncButtons();
    };

    // 只读查看模式：只有「关闭」按钮，Esc/遮罩都只关闭，不产生任何决策动作。
    if (readOnly) {
      port.onElement?.(closeBtn, 'click', () => {
        emit('closed');
        close();
      });
      port.onElement?.(modal.querySelector?.('.agreement-modal__backdrop'), 'click', () => {
        emit('closed');
        close();
      });
      port.onDocument?.('keydown', (event) => {
        if (event?.key !== 'Escape' || state.closed) {
          return;
        }
        emit('closed');
        close();
      });
    } else {
      port.onElement?.(deferBtn, 'click', () => {
        if (state.busy) {
          return;
        }
        emit('deferred');
        close();
      });

      port.onElement?.(declineBtn, 'click', () => {
        if (state.busy) {
          return;
        }
        emit('declined');
        close();
      });

      port.onElement?.(acceptBtn, 'click', () => {
        if (state.busy || !allChecked()) {
          return;
        }
        // 不在这里关闭：上报由 App 负责，失败时要停留在弹窗里让用户重试
        emit('accepted');
      });

      // Esc = 暂不。任何情况下都不让用户被弹窗锁死。
      port.onDocument?.('keydown', (event) => {
        if (event?.key !== 'Escape' || state.busy || state.closed) {
          return;
        }
        emit('deferred');
        close();
      });
    }

    setNotice(options.notice || '');
    renderItems();
    body.appendChild(modal);

    const controller = {
      nextAction: () => actionPromise,
      update,
      setBusy,
      setError,
      close
    };

    this._agreementModal = { controller, update };

    return controller;
  }

  /** 关闭协议授权模态框（若开着）。退出登录等场景使用。 */
  closeAgreementModal() {
    if (this._agreementModal) {
      this._agreementModal.controller.close();
    }
  }

  /**
   * 在新窗口打开外部链接（协议「在线查看」等）。
   * @param {string} url
   * @returns {boolean} 是否发起了打开动作
   */
  openExternalUrl(url) {
    if (!url) {
      return false;
    }
    try {
      return !!getDomPort()?.openExternalWindow?.(url);
    } catch {
      return false;
    }
  }
}

export default EditorShell;
