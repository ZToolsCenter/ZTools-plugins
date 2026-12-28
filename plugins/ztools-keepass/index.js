// ===== ZTools KeePass Plugin - KeeWeb Bundle Wrapper =====
// KeeWeb 本体随 keeweb-bundle.js 自动启动，本文件只做 ZTools 适配层：
//   1) 主输入框子搜索转发
//   2) 主密码记忆（DOM 层钩子：解锁成功后加密保存，下次自动填充）

(function () {
  'use strict';

  var PW_KEY_PREFIX = 'keepass.pw.';
  var LOG_PREFIX = '[ztools-keepass]';

  function log() {
    try { console.log.apply(console, [LOG_PREFIX].concat([].slice.call(arguments))); } catch (e) {}
  }

  // ---------- 存储桥接（preload 提供，缺失时静默降级） ----------
  function bridge() {
    return (typeof window !== 'undefined' && window.ztoolsPlugin) || null;
  }

  function storageAvailable() {
    var b = bridge();
    return !!(b && typeof b.loadDatabasePassword === 'function');
  }

  function getSavedPassword(key) {
    var b = bridge();
    if (!b || !key) return '';
    try { return b.loadDatabasePassword(key) || ''; } catch (e) { return ''; }
  }

  function savePassword(key, value) {
    var b = bridge();
    if (!b || !key || !value) return false;
    try { return !!b.saveDatabasePassword(key, value); } catch (e) { return false; }
  }

  // ---------- 当前打开的是哪个库 ----------
  // KeeWeb 打开界面会展示最近文件列表与文件名标题，优先取之；
  // 取不到时退回当前 URL（WebDAV/本地路径）。
  function currentDbKey() {
    try {
      var titleEl = document.querySelector('.open__last-item-text, .open__file-name, .open .header__title');
      var name = titleEl && (titleEl.textContent || '').trim();
      if (name) return PW_KEY_PREFIX + name;
      var lastItem = document.querySelector('.open__last-item');
      var t = lastItem && (lastItem.textContent || '').trim();
      if (t) return PW_KEY_PREFIX + t;
    } catch (e) {}
    return PW_KEY_PREFIX + (location.href || 'default');
  }

  function passwordInputEl() {
    return document.querySelector('.open__pass-input');
  }

  function unlockButtonEl() {
    return document.querySelector('.open__pass-enter-btn');
  }

  // 判断解锁框是否处于「等待输入密码」状态
  function isUnlockReady() {
    var input = passwordInputEl();
    if (!input || input.readOnly || input.disabled) return false;
    var openView = document.querySelector('.open');
    return !!openView;
  }

  // ---------- 自动填充 ----------
  // filledForKey: 本次「解锁框存续期间」是否已填过，避免轮询反复覆盖用户输入。
  // open 视图消失（解锁成功或取消）时复位，使下次再出现解锁框能重新填充。
  var filledForKey = null;
  var fillTimer = null;

  function tryAutofill() {
    if (!storageAvailable() || !isUnlockReady()) return;
    var key = currentDbKey();
    if (filledForKey === key) return;

    var pwd = getSavedPassword(key);
    if (!pwd) {
      log('no saved password for', key);
      return;
    }

    var input = passwordInputEl();
    if (input.value) return; // 已有内容（用户正在输入）不打扰

    input.value = pwd;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    filledForKey = key;
    log('autofilled password for', key);

    // 自动提交解锁
    setTimeout(function () {
      var btn = unlockButtonEl();
      if (btn) {
        btn.click();
        log('auto-submitted unlock');
      }
    }, 60);
  }

  // 解锁框消失后复位填充标志，让下次打开能再次自动填充
  function resetFillFlagIfClosed() {
    if (!document.querySelector('.open')) {
      filledForKey = null;
    }
  }

  // ---------- 密码捕获 ----------
  // 解锁成功即 open 视图消失；在那之前抓着输入框里的值，
  // 视图一消失就说明密码有效，落盘保存。
  var pendingPassword = null;
  var pendingKey = null;

  function captureOnInput(e) {
    var t = e.target;
    if (t && t.classList && t.classList.contains('open__pass-input') && t.value) {
      pendingPassword = t.value;
      // 此刻 open 视图还在，标题可读，立刻锁定 key，
      // 避免解锁后视图销毁导致 key 退化、存进去却取不出来。
      pendingKey = currentDbKey();
    }
  }

  function commitIfUnlocked() {
    if (!pendingPassword) return;
    var stillOnOpen = !!document.querySelector('.open');
    if (stillOnOpen) return;
    var key = pendingKey || currentDbKey();
    if (savePassword(key, pendingPassword)) {
      log('saved password for', key);
    }
    pendingPassword = null;
    pendingKey = null;
    filledForKey = null;
  }

  // ---------- 焦点控制 ----------
  // ZTools 的 setSubInput 会把焦点拉到顶部输入框。进入插件后把焦点还给
  // 密码框；多次重试以压过 ZTools 自身的焦点重置，但只在「用户没有把焦点
  // 移到别处」时生效，避免和用户抢。
  var focusTimers = [];
  // 已处理过聚焦的解锁框实例；用 DOM 元素引用判断「是不是新的一轮」，
  // 比布尔标志可靠：自动提交会销毁旧视图，新视图必然是不同元素。
  var focusGivenFor = null;

  function focusPasswordInput() {
    var input = passwordInputEl();
    if (!input || input.readOnly || input.disabled) return false;
    var active = document.activeElement;
    // 用户已经在别处「真的在打字」（有非空内容）时不打扰；
    // 空的顶部子输入框不算，那是 ZTools 默认抢来的焦点，应当夺回。
    if (active && active !== input) {
      var tag = (active.tagName || "").toLowerCase();
      var isField = tag === "input" || tag === "textarea";
      var hasText = !!(active.value && active.value.length);
      if (isField && hasText) return false;
    }
    input.focus();
    return document.activeElement === input;
  }

  function scheduleRefocus() {
    clearFocusTimers();
    // 解锁框是异步渲染的，首帧可能还没有密码框；用递增延迟重试
    [0, 60, 180, 400, 800, 1500].forEach(function (delay) {
      focusTimers.push(setTimeout(focusPasswordInput, delay));
    });
  }

  function clearFocusTimers() {
    focusTimers.forEach(function (t) { clearTimeout(t); });
    focusTimers = [];
  }

  // ---------- 顶栏子输入框（搜索转发） ----------
  // ZTools 的 setSubInput 默认会把键盘焦点拉到顶部搜索框（第三个参数 isFocus
  // 缺省即聚焦）。解锁屏期间绝不能再占用顶栏：此时不安装子输入框，已安装则
  // removeSubInput 释放；等解锁完成后再以 isFocus=false 挂回，顶栏只当搜索框用、
  // 不再抢密码框的焦点。
  var subInputInstalled = false;
  var entered = false;

  function subInputSearch(text) {
    if (window.kw && typeof window.kw.search === 'function') {
      window.kw.search(text);
    }
  }

  function ensureSubInput() {
    var zt = window.ztools;
    if (!zt || typeof zt.setSubInput !== 'function') return;
    if (subInputInstalled) return;
    zt.setSubInput(subInputSearch, '搜索条目...', false);
    subInputInstalled = true;
    log('sub-input installed (isFocus=false)');
  }

  function releaseSubInput() {
    var zt = window.ztools;
    if (!zt) return;
    if (typeof zt.removeSubInput === 'function') {
      zt.removeSubInput();
    } else if (typeof zt.subInputBlur === 'function') {
      zt.subInputBlur();
    }
    subInputInstalled = false;
    log('sub-input released for unlock screen');
  }

  // ---------- 启动监听 ----------
  function start() {
    document.addEventListener('input', captureOnInput, true);
    document.addEventListener('change', captureOnInput, true);

    // 解锁框是动态渲染的：低频轮询足够，且比 MutationObserver 更省
    fillTimer = setInterval(function () {
      var ready = isUnlockReady();

      // 顶栏子输入框：解锁屏期间释放；解锁完成（.open 消失）后挂回。
      // 用 entered 保证只在插件真正进场后才动 ZTools 子输入框。
      if (entered) {
        if (ready) {
          if (subInputInstalled) releaseSubInput();
        } else if (!document.querySelector('.open')) {
          ensureSubInput();
        }
      }

      // 焦点优先：解锁框就绪时立刻把光标交给密码框，
      // 且必须在任何自动提交之前完成（提交会销毁输入框）。
      // 用密码框元素本身判断是否已处理过本轮，自动提交换新元素后自然重来。
      var currentInput = passwordInputEl();
      if (ready && currentInput && focusGivenFor !== currentInput) {
        focusGivenFor = currentInput;
        focusPasswordInput();
      } else if (!ready) {
        focusGivenFor = null;
      }

      commitIfUnlocked();
      resetFillFlagIfClosed();

      // 填充放在焦点之后；若本轮已因填充触发提交，ready 会在下一轮失效
      if (ready && isUnlockReady()) tryAutofill();
    }, 700);

    scheduleRefocus();
    log('wrapper ready, storage=' + (storageAvailable() ? 'on' : 'off'));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  // ---------- ZTools 集成 ----------
  if (window.ztools && typeof window.ztools.onPluginEnter === 'function') {
    window.ztools.onPluginEnter(function (param) {
      log('plugin entered', param && param.payload);
      entered = true;
      // 回到插件时重新尝试填充（可能刚在别处保存过密码）
      filledForKey = null;
      setTimeout(tryAutofill, 400);

      // 解锁屏期间绝不装子输入框（setSubInput 默认会把焦点拉到顶栏）；
      // 解锁完成（.open 消失）后由轮询用 isFocus=false 挂回。
      if (document.querySelector('.open')) {
        if (subInputInstalled) {
          releaseSubInput();
        } else if (typeof window.ztools.subInputBlur === 'function') {
          // 顶栏可能还残留着进入插件前的焦点，主动让它失焦
          try { window.ztools.subInputBlur(); } catch (e) {}
        }
      } else {
        // 已经解锁（主界面）：直接挂回搜索转发，isFocus=false 不抢焦点
        ensureSubInput();
      }

      // 渐进重试把光标交给解锁屏的密码框
      scheduleRefocus();
    });
  }

  window.addEventListener('unhandledrejection', function (e) {
    console.error(LOG_PREFIX, 'Unhandled rejection:', e.reason);
  });
})();
