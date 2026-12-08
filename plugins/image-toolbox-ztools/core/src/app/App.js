/**
 * App — 图片工具箱主入口
 * 跨平台共享的应用初始化逻辑。
 *
 * 各平台 index.js 只需传入 HostAdapter 构造函数即可复用。
 *
 * 架构边界（AGENTS.md §3）
 * -----------------------
 * 本文件**不得**出现 `document` / `window` / `navigator` / `localStorage`。
 * 界面装配与浏览器事件经 `EditorShell`，环境能力经 `ports/` 下的各端口。
 * 需要新增宿主能力时，先补端口再使用 —— 不要在编排层开洞。
 */

import {
  eventBus,
  CanvasManager,
  LayerManager,
  HistoryManager,
  ToolManager
} from '../runtime/fabric.js';

import { exportORA, importORA } from '@moruteaven/img-toolbox_ora';
import { exportPSD, importPSD } from '@moruteaven/img-toolbox_psd';

import Toolbar from '../ui/Toolbar.js';
import OptionsBar from '../ui/OptionsBar.js';
import SidePanelTabs from '../ui/SidePanelTabs.js';
import PropertyPanel from '../ui/PropertyPanel.js';
import LayerPanel from '../ui/LayerPanel.js';
import HistoryPanel from '../ui/HistoryPanel.js';
import StatusBar from '../ui/StatusBar.js';
import AccountPage, {
  EDITOR_BARS_LAYOUT_KEY,
  EDITOR_BARS_LAYOUTS,
  EDITOR_SIDE_PANEL_POSITION_KEY,
  EDITOR_SIDE_PANEL_POSITIONS,
  TOOLBAR_COLLAPSED_KEY,
  TOOLBAR_COLLAPSED
} from '../ui/AccountPage.js';
import { initTheme } from '../utils/theme.js';

import EditorShell from './EditorShell.js';

import { getSharedIdentity } from '../identity/IdentityClient.js';
import UnifiedAgreementClient from '../identity/UnifiedAgreementClient.js';
import AgreementHotUpdater from '../identity/AgreementHotUpdater.js';
import AgreementService from '../identity/AgreementService.js';
import { AGREEMENT_TYPES } from '../identity/AgreementGate.js';
import { IMAGE_TOOLBOX_AGREEMENT } from '../identity/generated/imageToolboxAgreement.js';
import {
  readUnifiedText,
  listUnifiedTextVersions
} from '../identity/agreementCache.js';
import { clearQueryCache } from '../cache/queryClient.js';

import { createBrowserDomPort, setDomPort } from '../ports/DomPort.js';
import { setPreferenceHost, getPreference } from '../utils/preferences.js';
import { setClipboardHost } from '../ports/ClipboardPort.js';
import { setFontHost } from '../ports/FontPort.js';
import { setColorHost } from '../ports/ColorPort.js';
import { setHostAiSupport } from '../ai/AI_CONFIG.js';

const IMAGE_ACCEPT = '.ora,.psd,.png,.jpg,.jpeg,.webp,.bmp,.gif,.svg,image/*,application/zip';
const EDITOR_WINDOW_HEIGHT = 560;

/** 弹窗里展示的协议标题（判定层的 type 是内部标识，不该直接展示给用户）。 */
const AGREEMENT_TITLES = {
  [AGREEMENT_TYPES.IMAGE_TOOLBOX]: '图片工具箱用户服务协议',
  [AGREEMENT_TYPES.UNIFIED_ACCOUNT]: '统一账号服务协议'
};

class App {
  constructor(HostAdapter) {
    this.HostAdapter = HostAdapter;
    this.canvasManager = null;
    this.layerManager = null;
    this.historyManager = null;
    this.toolManager = null;

    this.shell = new EditorShell();

    this.toolbar = null;
    this.optionsBar = null;
    this.sidePanelTabs = null;
    this.propertyPanel = null;
    this.layerPanel = null;
    this.historyPanel = null;
    this.statusBar = null;
    this.accountPage = null;
    this.hostAdapter = null;
    this._destroyed = false;
    this._eventBusUnsubscribers = [];
    this._externalSourceTimer = null;
    this._externalSourceFallbackTimer = null;
    this._saveTimer = null;
    this._historyFlushTimer = null;
    this._historyFlushLabel = null;
    // 空格平移状态：按住空格期间接管画布区鼠标拖动
    this._spaceDown = false;
    this._panning = false;
    this._lastPanPoint = null;
    this._savedCursors = null;
    this._onPluginEnterCallback = null;

    this._init();
  }

  _init() {
    // 注入浏览器环境端口。这是 core 唯一一次「把真实浏览器接进来」的地方，
    // 之后所有非 UI 层都只与端口交互。
    setDomPort(createBrowserDomPort());

    // 确保 Fabric.js 已加载
    if (typeof fabric === 'undefined') {
      console.error('[App] Fabric.js 未加载，请检查 CDN');
      this.shell.showFatalError('<div class="loading">Fabric.js 加载失败，请检查网络连接</div>');
      return;
    }

    try {
      initTheme();
      this._applyEditorBarsLayout(this._getEditorBarsLayout());
      this._applyEditorSidePanelPosition(this._getEditorSidePanelPosition());
      this._applyToolbarCollapsed(this._getToolbarCollapsed());

      // 1. 初始化画布管理器
      this.canvasManager = new CanvasManager('fabric-canvas');
      this.canvasManager.init({
        width: 800,
        height: 600,
        backgroundColor: 'transparent',
        preserveObjectStacking: true,
        selection: true,
        stopContextMenu: true,
        fireRightClick: true
      });

      // 2. 初始化图层管理器
      this.layerManager = new LayerManager(this.canvasManager);

      // 3. 初始化历史记录
      this.historyManager = new HistoryManager(this.canvasManager, 30);

      // 4. 初始化宿主适配器，并把能力域注入各端口
      this.hostAdapter = new this.HostAdapter();
      this._injectHostCapabilities(this.hostAdapter);
      this._setupHostAi(this.hostAdapter);

      // 4.5 身份客户端与协议确认编排。
      //      IdentityClient 只创建一份：AccountPage / Toolbar / AgreementService
      //      共享同一实例，登录态（token、已同意记录）才不会出现两套真相。
      this.identityClient = getSharedIdentity();
      this.agreementHotUpdater = new AgreementHotUpdater({ identityClient: this.identityClient });
      this.agreementService = new AgreementService({
        identityClient: this.identityClient,
        unifiedClient: new UnifiedAgreementClient({ identityClient: this.identityClient }),
        hotUpdater: this.agreementHotUpdater,
        host: this.hostAdapter
      });
      this._agreementState = null;
      this._agreementGateRunning = false;

      // 5. 初始化工具管理器（注入 host adapter）
      this.toolManager = new ToolManager(this.canvasManager, this.historyManager, {
        host: this.hostAdapter
      });

      // 6. 初始化 UI 组件 —— 挂载点由 shell 统一解析
      const mounts = this.shell.getMountPoints();

      this.toolbar = new Toolbar(mounts.toolbar, this.toolManager, this.hostAdapter, this.identityClient);
      this.optionsBar = new OptionsBar(mounts.optionsBar, this.toolManager);
      // SidePanelTabs._render() 会动态写入 #property-panel / #layer-panel，
      // 这两个挂载点必须在它构造之后才能取到。
      this.sidePanelTabs = new SidePanelTabs(mounts.sidePanel, this.layerManager, this.historyManager);
      const panelMounts = this.shell.getPanelMountPoints();
      this.propertyPanel = new PropertyPanel(
        panelMounts.propertyPanel,
        this.toolManager,
        this.canvasManager,
        this.layerManager
      );
      this.layerPanel = new LayerPanel(panelMounts.layerPanel, this.layerManager, this.historyManager);
      this.historyPanel = new HistoryPanel(panelMounts.historyPanel, this.historyManager);
      this.statusBar = new StatusBar(mounts.statusBar, this.canvasManager, this.layerManager);
      this.accountPage = new AccountPage(
        mounts.accountPage,
        mounts.appRoot,
        this.sidePanelTabs,
        this.hostAdapter,
        this.identityClient
      );

      // 7. 绑定全局事件
      this._bindGlobalEvents();

      // 8. 默认激活选择工具
      this.toolManager.activateTool('select');

      // 9. 检查是否有外部传入的图片源
      this._checkExternalSource();

      // 10. 协议确认检查（登录过的用户才需要；异步执行，不阻塞画布初始化）
      this._runAgreementGate().catch((err) => {
        console.warn('[App] 协议确认检查失败:', err);
      });

      console.log('[App] 图片工具箱初始化完成');
    } catch (err) {
      console.error('[App] 初始化失败:', err);
    }
  }

  // ═══════════════════════════════════════
  // 协议确认（AgreementGate 编排）
  // ═══════════════════════════════════════
  //
  // 判定规则在 core/src/identity/AgreementGate.js（纯逻辑），
  // 网络与补偿在 AgreementService，界面在 EditorShell.openAgreementModal。
  // 本层只做流程编排：什么时候查、什么时候弹、用户选了之后做什么。

  /**
   * 跑一次协议确认流程（启动时与每次登录成功后调用）。
   *
   * 未登录直接返回——协议确认只在登录态下有意义。
   * 已登录且存在未确认协议时弹出授权弹窗；全部确认通过则静默放行。
   */
  async _runAgreementGate() {
    if (this._destroyed || !this.agreementService || this._agreementGateRunning) {
      return;
    }

    // 启动检查与登录事件可能撞在一起，只跑一次
    try {
      await this.identityClient?.init();
    } catch {}
    if (this._destroyed || !this.identityClient?.isAuthenticated()) {
      return;
    }

    this._agreementGateRunning = true;
    try {
      const report = await this.agreementService.check();
      this._applyAgreementState(report);
      // 协议确认改为「登录页勾选 + 用户主动点击查看」：不再自动弹授权弹窗。
      // 这里只更新在线服务放行状态，未确认时在线服务受限、本地编辑不受影响。
      if (report?.released) {
        return;
      }
      return;
    } finally {
      this._agreementGateRunning = false;
    }
  }

  /**
   * 打开授权弹窗并处理用户的决定（同意 / 暂不 / 拒绝）。
   * @param {object} report AgreementService.check() 的结果
   */
  async _openAgreementFlow(report) {
    let pending = this._pendingAgreementItems(report);
    if (pending.length === 0) {
      // 没有任何可展示的协议内容（通常是离线且统一账号协议无本地缓存）：
      // 不弹窗，只限制在线服务；本地编辑不受影响，恢复联网后自动补报。
      eventBus.emit('toast:show', {
        message: '暂时无法获取协议内容，登录与在线服务暂不可用；本地编辑不受影响',
        type: 'error'
      });
      return;
    }

    const controller = this.shell.openAgreementModal({
      items: this._toModalAgreementItems(pending),
      notice: report?.offline ? '当前处于离线状态，确认结果将在恢复联网后自动补报。' : '',
      openUrl: (url) => this._openExternalUrl(url)
    });

    for (;;) {
      const action = await controller.nextAction();
      if (action === 'closed') {
        return;
      }

      if (action === 'deferred') {
        // 「暂不」：本地编辑继续可用，在线服务受限（策划 §6.2）
        this._setAgreementOnlineBlocked(true);
        eventBus.emit('toast:show', {
          message: '已暂不确认协议：本地编辑可用，登录与在线服务暂不可用',
          type: 'error'
        });
        return;
      }

      if (action === 'declined') {
        await this._logoutForAgreementDecline();
        return;
      }

      if (action !== 'accepted') {
        return;
      }

      controller.setBusy(true);
      // 两份协议并发上报，互不回滚：一份失败不影响另一份的确认结果
      const settled = await Promise.allSettled(
        pending.map((item) => this.agreementService.submit(item))
      );
      const rejected = settled
        .map((result, index) => ({ result, item: pending[index] }))
        .filter((entry) => entry.result.status === 'rejected');

      if (rejected.length === 0) {
        const fresh = await this.agreementService.check();
        this._applyAgreementState(fresh);
        controller.close();
        if (fresh?.released) {
          eventBus.emit('toast:show', { message: '协议已确认，感谢配合', type: 'success' });
          return;
        }
        // 还有没确认完的（例如统一账号协议此刻拿不到文本）
        const remaining = this._pendingAgreementItems(fresh);
        if (remaining.length > 0) {
          await this._openAgreementFlow(fresh);
        } else {
          eventBus.emit('toast:show', {
            message: '部分协议暂时无法确认，在线服务暂不可用；本地编辑不受影响',
            type: 'error'
          });
        }
        return;
      }

      // 409 = 服务端登记的版本/哈希与本地上报的不一致：
      // 重新拉取该份最新版本并刷新弹窗，要求重新勾选。
      // 客户端绝不自行「猜」一个能过审的哈希。
      const conflict = rejected.find((entry) => entry.result.reason?.status === 409);
      if (conflict) {
        const fresh = await this.agreementService.refreshOne(conflict.item.type);
        pending = pending
          .map((item) => (item.type === fresh.type ? fresh : item))
          .filter((item) => item.status !== 'ok' && item.confirmable);
        if (pending.length === 0) {
          controller.close();
          const freshReport = await this.agreementService.check();
          this._applyAgreementState(freshReport);
          return;
        }
        controller.update({
          items: this._toModalAgreementItems(pending),
          notice: '协议内容已更新，请重新阅读并勾选后确认。'
        });
        continue;
      }

      controller.setBusy(false);
      controller.setError(this._describeAgreementError(rejected[0].result.reason));
      // 停留在弹窗，等待用户重试 / 暂不 / 退出登录
    }
  }

  /** 从判定报告里取「需要用户处理且能展示」的协议条目。 */
  _pendingAgreementItems(report) {
    const items = Array.isArray(report?.items) ? report.items : [];
    return items.filter((item) => item.status !== 'ok' && item.confirmable);
  }

  /** 把判定条目转成弹窗条目（内部 type 不直接展示，换成人读的标题）。 */
  _toModalAgreementItems(items) {
    return items.map((item) => ({
      type: item.type,
      title: AGREEMENT_TITLES[item.type] || item.type,
      version: item.version,
      text: item.text,
      viewUrl: item.viewUrl,
      status: item.status,
      textStale: item.textStale,
      textMismatch: item.textMismatch
    }));
  }

  /** 记录并向外广播协议确认状态（online service 是否受限）。 */
  _applyAgreementState(report) {
    this._agreementState = report;
    eventBus.emit('agreement:stateChanged', {
      released: !!(report?.released),
      onlineBlocked: !!(report?.onlineBlocked),
      offline: !!(report?.offline)
    });
  }

  /** 用户点了「暂不」：只置在线受限状态，本地编辑不受影响。 */
  _setAgreementOnlineBlocked(flag) {
    this._agreementState = { released: false, onlineBlocked: !!flag, offline: false, items: [] };
    eventBus.emit('agreement:stateChanged', {
      released: false,
      onlineBlocked: !!flag,
      offline: false
    });
  }

  /**
   * 用户主动点击协议链接时打开只读全文查看弹窗。
   * 与「登录后自动授权的弹窗」彻底分开：这里不产生同意/暂不/拒绝动作，
   * 只是把协议正文展示给用户读，登录页的勾选才是真正的授权动作。
   *
   * 两个关键点（真机 bug 修复）：
   * 1. type 归一化：登录页链接传短名（image_toolbox/unified），而 AgreementService
   *   的 item.type 是完整名（*_agreement），必须先归一化再匹配，否则统一协议
   *   会 fallback 到第一项（图箱协议）。
   * 2. 同步先弹：不能 await check()（含网络热更新探测，未登录/弱网时数秒），
   *    否则用户点击后要干等，表现为「点了没反应」。先用本地文本立即弹窗，
   *    再异步补充最新版本。
   * @param {string} type 协议类型（image_toolbox / unified 或完整名，均可）
   */
  _openAgreementViewer(type) {
    const fullType = this._normalizeAgreementType(type);

    // 若上一次的协议弹窗还残留（例如退出登录未关干净），先关掉，
    // 否则 openAgreementModal 会走「复用 + update」分支，readOnly 不生效。
    this.shell.closeAgreementModal?.();

    // 1) 同步先弹：用本地已有文本立即展示，零等待。
    const initial = this._builtinAgreementItem(fullType);
    const controller = this.shell.openAgreementModal({
      items: this._toModalAgreementItems([initial]),
      notice: '这是协议全文阅读，勾选同意请在登录弹窗中完成。',
      readOnly: true,
      openUrl: (url) => this._openExternalUrl(url)
    });

    // 2) 异步补充：用最新判定结果刷新正文（图箱协议含热更新覆盖文本，
    //    统一协议含在线拉取并本地缓存的全文）。失败时保持本地文本不变。
    Promise.resolve()
      .then(() => this.agreementService?.check?.())
      .then((report) => {
        const items = Array.isArray(report?.items) ? report.items : [];
        const fresh = items.find((item) => item.type === fullType);
        if (fresh?.text && typeof controller?.update === 'function') {
          controller.update({
            items: this._toModalAgreementItems([fresh]),
            notice: '这是协议全文阅读，勾选同意请在登录弹窗中完成。'
          });
        }
      })
      .catch((err) => {
        console.warn('[App] 协议查看刷新失败，沿用本地文本:', err);
      });
  }

  /**
   * 把协议类型短名/完整名归一化为 AGREEMENT_TYPES 里的完整名。
   * @param {string} type
   * @returns {string} 完整类型名
   */
  _normalizeAgreementType(type) {
    if (type === 'unified' || type === AGREEMENT_TYPES.UNIFIED_ACCOUNT) {
      return AGREEMENT_TYPES.UNIFIED_ACCOUNT;
    }
    return AGREEMENT_TYPES.IMAGE_TOOLBOX;
  }

  /**
   * 只读查看用的本地兜底条目（离线可读）。
   * 图箱协议用构建期内联全文；统一协议优先读本地缓存全文，都没有才提示在线查看。
   * @param {string} fullType 完整类型名
   * @returns {object} 判定条目形状
   */
  _builtinAgreementItem(fullType) {
    if (fullType === AGREEMENT_TYPES.IMAGE_TOOLBOX) {
      const builtin = IMAGE_TOOLBOX_AGREEMENT;
      return {
        type: fullType,
        title: '图片工具箱用户服务协议',
        version: builtin.version,
        text: builtin.text,
        viewUrl: null,
        status: 'ok',
        confirmable: false
      };
    }
    // 统一账号协议：优先读本地缓存全文（同意过/在线拉取过才有）
    let unifiedText = null;
    let unifiedVersion = null;
    try {
      const versions = listUnifiedTextVersions();
      if (versions.length) {
        unifiedVersion = versions[0];
        unifiedText = readUnifiedText(unifiedVersion);
      }
    } catch {}
    return {
      type: fullType,
      title: '统一账号服务协议',
      version: unifiedVersion,
      text: unifiedText || '统一账号服务协议全文正在加载，请稍候；也可点击「在线查看」阅读全文。',
      viewUrl: null,
      status: unifiedText ? 'ok' : 'offline-fallback',
      confirmable: false
    };
  }

  /** 退出登录：复位协议确认状态、清空 Query 缓存并关掉还开着的授权弹窗。 */
  _resetAgreementGate() {
    this._agreementState = null;
    // 账号切换/登出必须清 Query 缓存，防止跨账号数据串味
    clearQueryCache().catch(() => {});
    this.shell.closeAgreementModal();
    eventBus.emit('agreement:stateChanged', { released: false, onlineBlocked: false, offline: false });
  }

  /** 用户明确拒绝协议：退出登录（确认记录保留在服务端，下次登录重新判定）。 */
  async _logoutForAgreementDecline() {
    try {
      await this.identityClient?.logout?.();
    } catch {}
    this._agreementState = null;
    clearQueryCache().catch(() => {});
    eventBus.emit('account:profileChanged', null);
    eventBus.emit('agreement:stateChanged', { released: false, onlineBlocked: false, offline: false });
    eventBus.emit('toast:show', {
      message: '已退出登录：同意用户协议后才能使用登录与在线服务',
      type: 'error'
    });
  }

  /** 把上报/网络失败翻译成用户能读懂的一句话。 */
  _describeAgreementError(error) {
    const status = error?.status;
    const code = error?.code;
    if (status === 409 || code === 'AGREEMENT_VERSION_MISMATCH') {
      return '协议版本已更新，请重新阅读并勾选。';
    }
    if (status === 401 || code === 'UNAUTHORIZED') {
      return '登录状态已失效，请重新登录后再确认协议。';
    }
    if (code === 'AGREEMENT_CONTENT_HASH_MISMATCH') {
      return '协议内容校验失败，请稍后重试或使用「在线查看」。';
    }
    if (!status) {
      return '网络不可用，暂时无法提交确认。本地编辑不受影响，恢复联网后会自动补报。';
    }
    return error?.message || '确认失败，请稍后重试。';
  }

  /** 在新窗口打开外链：优先宿主能力，失败退回浏览器窗口。 */
  _openExternalUrl(url) {
    if (!url) {
      return;
    }
    let opened = false;
    try {
      opened = this.hostAdapter?.system?.openExternal?.(url) === true;
    } catch {
      opened = false;
    }
    if (!opened) {
      this.shell.openExternalUrl?.(url);
    }
  }

  /**
   * 把宿主能力域接到各端口上。
   *
   * 端口保留「注入优先」的设计，所以这里只做接线，不改变端口的降级语义：
   * 宿主没有实现某能力时，端口会自动继续往浏览器原生路径降级。
   * @param {object} host
   */
  _injectHostCapabilities(host) {
    setPreferenceHost(host);
    setClipboardHost(host);
    setFontHost(host);
    setColorHost(host);
  }

  /**
   * 装配宿主内置 AI（uTools / ZTools 免 Key 模型直连）。
   *
   * 先用宿主名同步打上「支持」标记，让 AI 配置页与模型下拉能立即出现该项；
   * 模型列表异步从宿主拉取，成功后回填并刷新面板，失败则保留 auto（走宿主
   * 默认模型）。Web / 无宿主环境不装配，虚拟服务商不会出现。
   */
  _setupHostAi(host) {
    if (!host?.supportHostAi) {
      return;
    }
    const hostName = host.platform?.name || '宿主';
    setHostAiSupport({ hostName, models: [] });
    Promise.resolve(host.ai?.models?.())
      .then((models) => {
        if (Array.isArray(models) && models.length) {
          setHostAiSupport({ hostName, models });
          // 属性面板的宿主 AI 项可能因异步回填而变化，刷新一次；
          // AI 配置页在用户打开时才渲染，届时自然读到最新模型列表。
          eventBus.emit('tool:propertiesChanged');
        }
      })
      .catch((err) => {
        console.warn('[App] 获取宿主 AI 模型列表失败，沿用默认模型:', err);
      });
  }

  _bindGlobalEvents() {
    // ═══ 全局交互事件（由 shell 翻译为语义回调）═══
    this.shell.bindGlobalEvents({
      onImageFile: (file) => this._loadImage(file),
      onOraFile: (file) => eventBus.emit('ora:import', file),
      onPsdFile: (file) => eventBus.emit('psd:import', file),

      onPickImage: () => this._handlePickImage(),

      onZoomIn: () => {
        this.canvasManager?.zoomIn();
        this._updateZoomLabel();
      },
      onZoomOut: () => {
        this.canvasManager?.zoomOut();
        this._updateZoomLabel();
      },
      onZoomReset: () => {
        this.canvasManager?.resetZoom();
        this._updateZoomLabel();
      },

      onWheelZoom: (delta) => {
        const canvas = this.canvasManager?.canvas;
        if (!canvas) {
          return;
        }
        this.canvasManager.zoomIn(delta);
        this._updateZoomLabel();
      },

      onKeyDown: (e) => this._handleKeyDown(e),
      onKeyUp: (e) => this._handleKeyUp(e),
      onWindowBlur: () => this._resetPanState(),
      onCanvasMouseDown: (e) => this._handleCanvasMouseDown(e),
      onCanvasMouseMove: (e) => this._handleCanvasMouseMove(e),
      onCanvasMouseUp: (e) => this._handleCanvasMouseUp(e)
    });

    // ═══ EventBus 订阅 ═══
    //
    // EventBus 是模块级全局单例（EventBus.js），订阅不会随实例消亡。
    // 所有订阅的取消函数必须收进 _eventBusUnsubscribers，由 destroy() 统一解绑；
    // 否则每次 new App()（插件重复进入 / 热重载 / Web 换页）都会把闭包永久留在
    // 单例里，既泄漏整棵已销毁的对象树，又导致旧实例响应事件（重复导出/导入/Toast）。
    this._eventBusUnsubscribers.push(
      eventBus.on('canvas:zoomIn', () => {
        this.canvasManager?.zoomIn();
        this._updateZoomLabel();
      }),
      eventBus.on('canvas:zoomOut', () => {
        this.canvasManager?.zoomOut();
        this._updateZoomLabel();
      })
    );

    // ═══ 登录态 → 协议确认 ═══
    //
    // 登录成功立刻跑一次判定（在线服务放行前必须先确认协议）；
    // 退出登录则复位状态并关掉还开着的授权弹窗（弹窗在登录态下才有意义）。
    this._eventBusUnsubscribers.push(
      eventBus.on('account:loginSuccess', () => {
        // 登录成功只更新协议状态，不再自动弹授权弹窗（勾选已在登录页完成）。
        this._runAgreementGate().catch((err) => {
          console.warn('[App] 登录后的协议确认检查失败:', err);
        });
      }),
      eventBus.on('account:logout', () => this._resetAgreementGate()),
      // 用户主动点击登录页的协议链接时才打开只读全文弹窗。
      eventBus.on('agreement:viewRequested', (payload) => {
        this._openAgreementViewer(payload?.type || 'image_toolbox').catch((err) => {
          console.warn('[App] 协议查看失败:', err);
        });
      })
    );

    // ═══ 导出 ═══
    this._eventBusUnsubscribers.push(
      eventBus.on('export:requested', async (payload) => {
        // 兼容旧调用方式：字符串 'clipboard' 或 { type: 'file', format }
        const type = typeof payload === 'string' ? payload : payload?.type;
        if (type === 'clipboard') {
          await this.toolManager?.export('clipboard');
        } else {
          const exportModule = this.toolManager?.getModule('export');
          if (exportModule) {
            await exportModule.exportToFile(payload?.format);
          }
        }
      })
    );

    // ═══ 打开文件（从状态栏「打开」按钮）═══
    this._eventBusUnsubscribers.push(
      eventBus.on('file:open', async (source) => {
        if (source) {
          await this._loadImage(source);
          this.hostAdapter?.window?.setHeight?.(EDITOR_WINDOW_HEIGHT);
        }
      })
    );

    // ═══ ORA 导出/导入 ═══
    this._eventBusUnsubscribers.push(
      eventBus.on('ora:export', async () => {
        if (!this.canvasManager?.originalImage) {
          eventBus.emit('toast:show', { message: '请先加载图片', type: 'error' });
          return;
        }
        await exportORA(this.canvasManager, this.layerManager, this.hostAdapter);
      }),

      eventBus.on('ora:import', async (file) => {
        if (file instanceof Blob) {
          this.shell.setEditorVisible(true);
          // 历史记录只属于当前图片：导入新工程时清零
          this.historyManager?.reset?.();
          await importORA(file, this.canvasManager, this.layerManager, this.historyManager);
          this.hostAdapter?.window?.setHeight?.(EDITOR_WINDOW_HEIGHT);
        }
      })
    );

    // ═══ PSD 导出/导入 ═══
    this._eventBusUnsubscribers.push(
      eventBus.on('psd:export', async () => {
        if (!this.canvasManager?.originalImage) {
          eventBus.emit('toast:show', { message: '请先加载图片', type: 'error' });
          return;
        }
        await exportPSD(this.canvasManager, this.layerManager, this.hostAdapter);
      }),

      eventBus.on('psd:import', async (file) => {
        if (file instanceof Blob) {
          this.shell.setEditorVisible(true);
          // 历史记录只属于当前图片：导入新工程时清零
          this.historyManager?.reset?.();
          await importPSD(file, this.canvasManager, this.layerManager, this.historyManager);
          this.hostAdapter?.window?.setHeight?.(EDITOR_WINDOW_HEIGHT);
        }
      })
    );

    // ═══ 撤销 / 重做 ═══
    this._eventBusUnsubscribers.push(
      eventBus.on('history:undo', () => {
        this.historyManager?.undo();
      }),
      eventBus.on('history:redo', () => {
        this.historyManager?.redo();
      })
    );

    // ═══ 编辑器布局偏好 ═══
    this._eventBusUnsubscribers.push(
      eventBus.on('sidePanel:layoutChanged', (layout) => {
        this.sidePanelTabs?.applyLayout(layout, false);
      }),

      eventBus.on('editorBars:layoutChanged', (layout) => {
        this._applyEditorBarsLayout(layout);
      }),

      eventBus.on('editorSidePanel:positionChanged', (position) => {
        this._applyEditorSidePanelPosition(position);
      }),

      eventBus.on('toolbar:collapsedChanged', (value) => {
        this._applyToolbarCollapsed(value);
      })
    );

    // ═══ 画布操作后自动保存历史 ═══
    this._eventBusUnsubscribers.push(
      eventBus.on('canvas:objectModified', (target) => {
        if (target?.excludeFromHistory) {
          return;
        }

        // 操作完成后补一条时间线记录（最后一次操作没有后续 saveState）
        this._scheduleHistoryFlush('移动/变换');

        if (this._saveTimer) {
          clearTimeout(this._saveTimer);
        }
        this._saveTimer = setTimeout(() => {
          this.historyManager?.saveState('移动/变换');
        }, 300);
      }),

      eventBus.on('layer:reorderWillChange', () => {
        this.historyManager?.saveState('图层排序');
        this._scheduleHistoryFlush('图层排序');
      }),

      // ═══ 操作结束：把「操作完成后」的画面补进历史时间线 ═══
      eventBus.on('canvas:mouseUp', () => this._scheduleHistoryFlush()),
      eventBus.on('canvas:objectAdded', () => this._scheduleHistoryFlush()),
      eventBus.on('canvas:textEditingExited', () => this._scheduleHistoryFlush('文字')),
      eventBus.on('crop:applied', () => this._scheduleHistoryFlush('裁剪')),
      eventBus.on('ai:taskFinished', () => this._scheduleHistoryFlush('AI 修图')),

      // ═══ 工具自动切换 ═══
      eventBus.on('tool:requestChange', (toolName) => {
        this.toolManager?.activateTool(toolName);
      }),

      // ═══ Toast ═══
      eventBus.on('toast:show', ({ message, type }) => {
        this.shell.showToast(message, type);
      }),

      // ═══ 带操作按钮的提示条（如 AI 就地修改后的「撤销」）═══
      eventBus.on('toast:action', (payload) => {
        this.shell.showActionToast(payload);
      })
    );

    // ═══ 插件重复进入 ═══
    // preload.js 已在插件加载时注册了 onPluginEnter，把首次进入的图片 payload
    // 交给宿主适配器暂存，由此处的回调拾取。此处理后续进入的情况。
    this._onPluginEnterCallback = ({ code, type, payload, from }) => {
      console.log('[App] onPluginEnter:', { code, type, from, payload });
      if (code !== 'image-edit') {
        return;
      }

      // PSD/ORA 工程文件从文件路径直接导入，不走图片加载
      if (type === 'file' || type === 'files') {
        const files = Array.isArray(payload) ? payload : [payload];
        const fileInfo = files.find(item => item && item.path);
        if (fileInfo?.path) {
          const lower = String(fileInfo.path).toLowerCase();
          if (lower.endsWith('.psd') || lower.endsWith('.ora')) {
            this._importProjectFile(fileInfo.path, lower.endsWith('.psd') ? 'psd' : 'ora');
            this.hostAdapter?.window?.setHeight?.(EDITOR_WINDOW_HEIGHT);
            return;
          }
        }
      }

      const source = this._getExternalImageSource(type, payload);
      console.log('[App] 外部图片源:', source ? 'ok' : 'empty', { type, from });

      if (source) {
        this._consumePendingSource(source);
        this._loadImage(source);
      } else if (type === 'img') {
        const fallbackSource = this._consumePendingSource();
        if (fallbackSource) {
          this._loadImage(fallbackSource);
        }
      }

      this.hostAdapter?.window?.setHeight?.(EDITOR_WINDOW_HEIGHT);
    };
    this.hostAdapter?.lifecycle?.onEnter?.(this._onPluginEnterCallback);
  }

  /**
   * 处理「选择图片」：宿主 pickImage 优先，降级到浏览器文件选择框。
   */
  _handlePickImage() {
    const picked = this.hostAdapter?.file?.pickImage?.();
    if (picked) {
      this._loadImage(picked);
      return;
    }

    this.shell.openFilePicker(IMAGE_ACCEPT, (file) => {
      if (String(file.name).toLowerCase().endsWith('.ora')) {
        eventBus.emit('ora:import', file);
        return;
      }
      if (String(file.name).toLowerCase().endsWith('.psd')) {
        eventBus.emit('psd:import', file);
        return;
      }
      this._loadImage(file);
    });
  }

  /**
   * 处理快捷键。只处理编辑器自己关心的键，其余放行给输入控件。
   * @param {KeyboardEvent} e
   */
  _handleKeyDown(e) {
    // Ctrl+B（mac: Cmd+B）打开/收起侧栏。与「返回上一步」等键一样，
    // 在文本编辑态下必须放行给输入框，否则打字时会误触侧栏。
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'b' || e.key === 'B')) {
      if (this.shell.isTextInputFocused()) {
        return;
      }
      const active = this.canvasManager?.getActiveObject();
      if (active?.isEditing) {
        return;
      }
      e.preventDefault();
      eventBus.emit('toolbar:toggleRequested');
      return;
    }

    // Ctrl+Z 撤销
    if (e.ctrlKey && !e.shiftKey && e.key === 'z') {
      e.preventDefault();
      this.historyManager?.undo();
      return;
    }

    // Ctrl+Shift+Z 或 Ctrl+Y 重做
    if ((e.ctrlKey && e.shiftKey && e.key === 'z') || (e.ctrlKey && !e.shiftKey && e.key === 'y')) {
      e.preventDefault();
      this.historyManager?.redo();
      return;
    }

    // Delete 删除选中物件
    if (e.key === 'Delete' || e.key === 'Backspace') {
      const active = this.canvasManager?.getActiveObject();
      if (active && active.isEditing) {
        return;
      }
      if (active && active.excludeFromHistory) {
        return;
      }
      this.historyManager?.saveState('删除图层');
      this.canvasManager?.removeActiveObject();
      this._scheduleHistoryFlush('删除图层');
      return;
    }

    // Ctrl+D（mac: Cmd+D）复制当前选中图层
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'd' || e.key === 'D')) {
      const active = this.canvasManager?.getActiveObject();
      if (!active) {
        return;
      }
      if (active.isEditing) {
        return;
      }                  // 文字编辑中，不拦截
      if (active.excludeFromHistory) {
        return;
      }         // 裁剪框等辅助对象不可复制
      if (active.type === 'activeSelection') {
        return;
      } // 多选暂不支持整体复制

      const meta = this.layerManager?.getLayerByObject(active);
      if (!meta) {
        return;
      }

      e.preventDefault();
      this.historyManager?.saveState('复制图层');
      this.layerManager.duplicateLayer(meta.id);
      this._scheduleHistoryFlush('复制图层');
      return;
    }

    // 工具快捷键：在输入控件里打字时不抢键
    if (!e.ctrlKey && !e.metaKey) {
      if (this.shell.isTextInputFocused()) {
        return;
      }

      const active = this.canvasManager?.getActiveObject();
      if (active && active.isEditing) {
        return;
      }

      // 按住空格进入平移模式：不切换工具，仅记录状态并给画布换抓手光标。
      // preventDefault 同时阻止按钮被空格误激活（回到画布时仍能正常平移）。
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        this._setSpaceDown(true);
        return;
      }

      const key = e.key.toUpperCase();
      const tools = this.toolManager?.getTools() || [];
      const tool = tools.find(t => t.shortcut === key);
      if (tool) {
        e.preventDefault();
        this.toolManager?.activateTool(tool.name);
      }
    }
  }

  /**
   * 松开空格键（或窗口失焦）时退出平移模式。
   * @param {KeyboardEvent} [e]
   */
  _handleKeyUp(e) {
    if (e && (e.code === 'Space' || e.key === ' ')) {
      this._setSpaceDown(false);
    }
  }

  /**
   * 进入/退出空格平移模式，切换画布光标。
   * 光标改动先于绘制工具的 focus 处理，退出时恢复工具自身的光标，
   * 避免画笔工具下按空格后光标永久停留在 grab。
   * @param {boolean} active
   */
  _setSpaceDown(active) {
    if (this._spaceDown === active) {
      return;
    }
    this._spaceDown = active;
    if (!active) {
      this._panning = false;
      this._lastPanPoint = null;
    }
    // 通知画笔等工具：平移期间隐藏自定义光标覆盖层，避免停在旧位置
    eventBus.emit('canvas:panModeChanged', active);

    const canvas = this.canvasManager?.canvas;
    if (!canvas) {
      return;
    }
    if (active) {
      this._savedCursors = {
        default: canvas.defaultCursor,
        hover: canvas.hoverCursor,
        // 画笔绘制模式下，freeDrawingCursor 优先级最高，必须一并覆盖
        freeDrawing: canvas.freeDrawingCursor
      };
      canvas.defaultCursor = 'grab';
      canvas.hoverCursor = 'grab';
      canvas.freeDrawingCursor = 'grab';
    } else if (this._savedCursors) {
      canvas.defaultCursor = this._savedCursors.default;
      canvas.hoverCursor = this._savedCursors.hover;
      canvas.freeDrawingCursor = this._savedCursors.freeDrawing;
      this._savedCursors = null;
    }
    canvas.requestRenderAll?.();
  }

  /**
   * 画布区 mousedown（捕获阶段）。仅空格按下时拦截，阻止工具误响应。
   * @param {MouseEvent} e
   */
  _handleCanvasMouseDown(e) {
    if (!this._spaceDown || e.button !== 0) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    this._panning = true;
    this._lastPanPoint = { x: e.clientX, y: e.clientY };

    const canvas = this.canvasManager?.canvas;
    if (canvas) {
      canvas.defaultCursor = 'grabbing';
      canvas.hoverCursor = 'grabbing';
      canvas.freeDrawingCursor = 'grabbing';
      canvas.requestRenderAll?.();
    }
  }

  /**
   * 文档级 mousemove（捕获阶段）。平移期间按屏幕像素增量移动视口。
   * @param {MouseEvent} e
   */
  _handleCanvasMouseMove(e) {
    if (!this._panning || !this._lastPanPoint) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();

    const dx = e.clientX - this._lastPanPoint.x;
    const dy = e.clientY - this._lastPanPoint.y;
    this._lastPanPoint = { x: e.clientX, y: e.clientY };
    this.canvasManager?.panByScreenDelta(dx, dy);
  }

  /**
   * 文档级 mouseup（捕获阶段），结束平移。
   * @param {MouseEvent} e
   */
  _handleCanvasMouseUp(e) {
    if (!this._panning) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    this._panning = false;
    this._lastPanPoint = null;

    // 空格仍按住 → 回到 grab；已松开 → 交给 _setSpaceDown(false) 恢复
    if (this._spaceDown) {
      const canvas = this.canvasManager?.canvas;
      if (canvas) {
        canvas.defaultCursor = 'grab';
        canvas.hoverCursor = 'grab';
        canvas.freeDrawingCursor = 'grab';
        canvas.requestRenderAll?.();
      }
    }
  }

  /** 统一重置平移状态（窗口失焦等） */
  _resetPanState() {
    this._panning = false;
    this._lastPanPoint = null;
    if (this._spaceDown) {
      this._setSpaceDown(false);
    }
  }

  destroy() {
    if (this._destroyed) {
      return;
    }
    this._destroyed = true;

    this._resetPanState();

    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }

    if (this._historyFlushTimer) {
      clearTimeout(this._historyFlushTimer);
      this._historyFlushTimer = null;
      this._historyFlushLabel = null;
    }

    if (this._externalSourceTimer) {
      clearTimeout(this._externalSourceTimer);
      this._externalSourceTimer = null;
    }

    if (this._externalSourceFallbackTimer) {
      clearTimeout(this._externalSourceFallbackTimer);
      this._externalSourceFallbackTimer = null;
    }

    // 解绑 EventBus 订阅。EventBus 是全局单例，不解绑会让本实例的闭包
    // 永久驻留（连带整棵对象树无法 GC），并在下次 new App() 后重复响应事件。
    this._eventBusUnsubscribers.forEach(unsub => unsub && unsub());
    this._eventBusUnsubscribers = [];

    // 移除全局事件监听器
    this.shell.unbindGlobalEvents();

    // 解绑宿主生命周期回调
    this._onPluginEnterCallback = null;

    [
      this.accountPage,
      this.toolbar,
      this.optionsBar,
      this.sidePanelTabs,
      this.propertyPanel,
      this.layerPanel,
      this.historyPanel,
      this.statusBar
    ].forEach(component => component?.destroy?.());

    this.toolManager?.destroy?.();
    this.canvasManager?.destroy?.();
  }

  /**
   * 安排一次「操作完成后」的历史记录补录。
   *
   * 多个事件（mouseup / objectModified / textEditingExited …）可能在同一操作里
   * 连续触发，这里用防抖合并成一次 flush；标签取最先到达的具体操作名，
   * 避免「文字」被随后的 objectModified 覆盖成「移动/变换」。
   * @param {string} [label]
   */
  _scheduleHistoryFlush(label = null) {
    if (label && !this._historyFlushLabel) {
      this._historyFlushLabel = label;
    }
    if (this._historyFlushTimer) {
      return;
    }

    this._historyFlushTimer = setTimeout(() => {
      this._historyFlushTimer = null;
      const flushLabel = this._historyFlushLabel;
      this._historyFlushLabel = null;
      this.historyManager?.flush?.(flushLabel);
    }, 250);
  }

  async _loadImage(source) {
    try {
      this.shell.setEditorVisible(true);

      await this.canvasManager.loadImage(source);
      this.canvasManager.fitToCanvas(40);

      this.layerManager.syncLayers();

      // 历史记录只属于当前图片：打开新图片时全部清零，不展示之前的历史
      this.historyManager.reset();
      this.historyManager.saveState('打开图片');

      this.hostAdapter?.window?.setHeight?.(EDITOR_WINDOW_HEIGHT);
    } catch (err) {
      console.error('[App] 图片加载失败:', err);
      this.shell.setEditorVisible(false);
      eventBus.emit('toast:show', { message: '图片加载失败，请重试', type: 'error' });
    }
  }

  /**
   * 导入 PSD/ORA 工程文件（从 onPluginEnter 的文件路径）
   * @param {string} filePath
   * @param {'psd'|'ora'} kind
   */
  _importProjectFile(filePath, kind) {
    const dataURL = this.hostAdapter?.file?.readImageFile?.(filePath);
    if (!dataURL) {
      eventBus.emit('toast:show', { message: '文件读取失败', type: 'error' });
      return;
    }
    const match = dataURL.match(/^data:([^;]+);base64,(.+)$/i);
    if (!match) {
      eventBus.emit('toast:show', { message: '文件解析失败', type: 'error' });
      return;
    }
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: match[1] });
    if (blob.size === 0) {
      eventBus.emit('toast:show', { message: '文件为空', type: 'error' });
      return;
    }
    this.shell.setEditorVisible(true);
    eventBus.emit(`${kind}:import`, blob);
  }

  /**
   * 解析插件传入的外部图片源。
   * @param {string} type
   * @param {*} payload
   * @returns {string|null}
   */
  _getExternalImageSource(type, payload) {
    const bridged = this.hostAdapter?.getImageSourceFromPayload?.(type, payload);
    if (bridged) {
      return bridged;
    }

    if (type !== 'file' && type !== 'files') {
      return null;
    }

    const files = Array.isArray(payload) ? payload : [payload];
    const fileInfo = files.find(item => item && item.path);
    if (!fileInfo) {
      return null;
    }

    try {
      return this.hostAdapter?.file?.readImageFile?.(fileInfo.path) ?? null;
    } catch (e) {
      console.error('[App] 文件匹配读取失败:', e);
      return null;
    }
  }

  /**
   * 取走宿主适配器暂存的待加载图片源（取后即清，避免重复加载）。
   * @param {string} [expected] 传值时仅在匹配时消费
   * @returns {string|null}
   */
  _consumePendingSource(expected) {
    const pending = this.hostAdapter?.consumePendingImageSource?.();
    if (!pending) {
      return null;
    }

    if (expected !== undefined && pending !== expected) {
      // 不匹配：放回，交给下一次进入处理
      this.hostAdapter?.setPendingImageSource?.(pending);
      return null;
    }

    return pending;
  }

  _checkExternalSource() {
    // 使用事件驱动 + 轮询降级：先检查是否已有图片源，
    // 如果没有则设置一个更长的轮询窗口（10s），等待宿主回调写入。
    const check = () => {
      const source = this._consumePendingSource();
      if (source) {
        console.log('[App] _checkExternalSource 发现图片源，开始加载');
        this._loadImage(source);
        return;
      }
      // 继续等待，直到超时
      this._externalSourceTimer = setTimeout(check, 200);
    };

    // 先等 100ms 再开始检查，给宿主回调留出时间
    this._externalSourceTimer = setTimeout(check, 100);

    // 安全兜底：10 秒后清理定时器。
    // 必须保存句柄，否则 destroy() 后这个定时器仍会执行 10 秒（持有 this）。
    this._externalSourceFallbackTimer = setTimeout(() => {
      this._externalSourceFallbackTimer = null;
      if (this._externalSourceTimer) {
        clearTimeout(this._externalSourceTimer);
        this._externalSourceTimer = null;
        console.log('[App] _checkExternalSource 超时（10s），未发现外部图片源');
      }
    }, 10000);
  }

  _updateZoomLabel() {
    if (this.canvasManager) {
      this.shell.setZoomLabel(this.canvasManager.zoomLevel);
    }
  }

  _getEditorBarsLayout() {
    const saved = getPreference(EDITOR_BARS_LAYOUT_KEY);
    return Object.values(EDITOR_BARS_LAYOUTS).includes(saved) ? saved : EDITOR_BARS_LAYOUTS.PRESETS_TOP;
  }

  _applyEditorBarsLayout(layout) {
    const normalized = Object.values(EDITOR_BARS_LAYOUTS).includes(layout)
      ? layout
      : EDITOR_BARS_LAYOUTS.PRESETS_TOP;

    this.shell.toggleAppClass(
      'app--bars-swapped',
      normalized === EDITOR_BARS_LAYOUTS.STATUS_TOP
    );
  }

  _getEditorSidePanelPosition() {
    const saved = getPreference(EDITOR_SIDE_PANEL_POSITION_KEY);
    return Object.values(EDITOR_SIDE_PANEL_POSITIONS).includes(saved)
      ? saved
      : EDITOR_SIDE_PANEL_POSITIONS.RIGHT;
  }

  _applyEditorSidePanelPosition(position) {
    const normalized = Object.values(EDITOR_SIDE_PANEL_POSITIONS).includes(position)
      ? position
      : EDITOR_SIDE_PANEL_POSITIONS.RIGHT;

    this.shell.toggleAppClass(
      'app--panel-left',
      normalized === EDITOR_SIDE_PANEL_POSITIONS.LEFT
    );
  }

  _getToolbarCollapsed() {
    const saved = getPreference(TOOLBAR_COLLAPSED_KEY);
    return Object.values(TOOLBAR_COLLAPSED).includes(saved)
      ? saved
      : TOOLBAR_COLLAPSED.COLLAPSED;
  }

  _applyToolbarCollapsed(value) {
    const normalized = Object.values(TOOLBAR_COLLAPSED).includes(value)
      ? value
      : TOOLBAR_COLLAPSED.COLLAPSED;

    this.shell.toggleAppClass(
      'app--toolbar-expanded',
      normalized === TOOLBAR_COLLAPSED.EXPANDED
    );
  }
}

export default App;
