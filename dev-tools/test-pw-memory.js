// 本地验证：模拟 ZTools 环境，验证 index.js 的填充/捕获逻辑
// 用法: node test-pw-memory.js
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const dir = __dirname;
const src = fs.readFileSync(path.join(dir, "..", "packages", "ztools-keepass", "index.js"), "utf8");

// ---- 假 DOM ----
function makeEl(cls, opts) {
  opts = opts || {};
  const el = {
    className: cls, classList: { contains: (c) => (" " + cls + " ").includes(" " + c + " ") },
    textContent: opts.text || "", value: opts.value || "",
    readOnly: !!opts.readOnly, disabled: false,
    _listeners: {},
    dispatchEvent(ev) {
      const type = ev.type;
      const hs = (this._listeners[type] || []).slice();
      hs.forEach((h) => h({ type, target: this, bubbles: true }));
      const docHs = (document._listeners[type] || []).slice();
      docHs.forEach((h) => h({ type, target: this, bubbles: true }));
      return true;
    },
    addEventListener(t, h) { (this._listeners[t] = this._listeners[t] || []).push(h); },
    click() { if (this._onclick) this._onclick(); },
    focus() { document.activeElement = this; },
    getAttribute(n) { return opts[n] || null; },
    tagName: opts.tagName || "INPUT"
  };
  return el;
}

let openView = null, passInput = null, titleEl = null;

const document = {
  readyState: "complete",
  activeElement: null,
  _listeners: {},
  addEventListener(t, h, cap) { (this._listeners[t] = this._listeners[t] || []).push(h); },
  querySelector(sel) {
    // 支持逗号分隔的多选择器（真实 DOM 语义：返回首个匹配项）
    const parts = String(sel).split(",").map((s) => s.trim());
    for (const p of parts) {
      let hit = this._one(p);
      if (hit) return hit;
    }
    return null;
  },
  _one(sel) {
    if (sel === ".open__pass-input") return passInput;
    if (sel === ".open__pass-enter-btn") return { click: () => { unlockCalled++; if (openView) { openView = null; passInput = null; } } };
    if (sel === ".open") return openView;
    if (sel === ".open__last-item-text" || sel === ".open__file-name" || sel === ".open .header__title") return titleEl;
    return null;
  }
};
let unlockCalled = 0;

// ---- 假 preload 桥接（内存版 DPAPI） ----
const store = {};
const ztoolsPlugin = {
  loadDatabasePassword: (k) => store[k] || "",
  saveDatabasePassword: (k, v) => { store[k] = v; return true; }
};

// ---- 假 ztools ----
let intervalFn = null;
const ctx = {
  console: { log: () => {}, error: () => {} },
  document, window: {}, location: { href: "ztools://keepass" },
  setInterval: (fn) => { intervalFn = fn; return 1; },
  clearInterval: () => {},
  setTimeout: (fn) => { fn(); return 1; },
  clearTimeout: () => {},
  Event: function (type, o) { this.type = type; },
  Date, Math, Object, Array, JSON
};
ctx.window = ctx;
ctx.window.ztoolsPlugin = ztoolsPlugin;
ctx.window.ztools = null;
ctx.addEventListener = () => {};
vm.createContext(ctx);
vm.runInContext(src, ctx);

const tick = () => { if (intervalFn) intervalFn(); };
let pass = 0, fail = 0;
const check = (name, cond) => { if (cond) { pass++; console.log("  PASS", name); } else { fail++; console.log("  FAIL", name); } };

console.log("== 场景1：无记忆，手动输入密码并解锁 ==");
openView = makeEl("open");
titleEl = makeEl("open__last-item-text", { text: "MyPassWord.kdbx" });
passInput = makeEl("open__pass-input");
passInput.dispatchEvent(new ctx.Event("input", { bubbles: true })); // 空值不应触发
check("空输入不记录", Object.keys(store).length === 0);

passInput.value = "s3cret";
passInput.dispatchEvent(new ctx.Event("input", { bubbles: true }));
check("输入被捕获但未解锁时不落盘", Object.keys(store).length === 0);
passInput.value = "";
openView = null; passInput = null; // 模拟解锁成功，视图销毁
tick();
const key = "keepass.pw.MyPassWord.kdbx";
check("解锁后按库名落盘", store[key] === "s3cret");
console.log("  store:", JSON.stringify(store));

console.log("== 场景2：第二次打开，自动填充并提交 ==");
unlockCalled = 0;
openView = makeEl("open");
titleEl = makeEl("open__last-item-text", { text: "MyPassWord.kdbx" });
passInput = makeEl("open__pass-input");
const inputRef = passInput;
tick();
const filledValue = inputRef.value;
tick();
check("自动填入正确密码", filledValue === "s3cret");
check("触发自动解锁点击", unlockCalled >= 1);

console.log("== 场景3：用户已开始手动输入，不得覆盖 ==");
unlockCalled = 0;
openView = makeEl("open");
titleEl = makeEl("open__last-item-text", { text: "MyPassWord.kdbx" });
passInput = makeEl("open__pass-input", { value: "my-typing" });
// 重置 lastFilledFor，让填充逻辑有机会执行
vm.runInContext("lastFilledFor=null;", ctx);
tick();
check("不覆盖用户输入", passInput.value === "my-typing");

console.log("== 场景4：解锁框出现时焦点被拉回密码框 ==");
// 干净起点：清掉上一场景可能残留的自动提交状态
openView = makeEl("open");
titleEl = makeEl("open__last-item-text", { text: "NoSaved.kdbx" }); // 无记忆密码 → 不会被自动提交
passInput = makeEl("open__pass-input");
const subInputEl = makeEl("input", { tagName: "INPUT", type: "text" }); // 空值：模拟 ZTools 刚抢到的焦点
document.activeElement = subInputEl;
// 场景4 断言改为行为层：tick 后密码框应是 activeElement，
// 且 passInput 未被自动提交销毁（用无记忆库名保证不触发自动提交）。
vm.runInContext("focusGivenFor=null; filledForKey=null;", ctx);
tick();
check("焦点移到密码框",
  document.activeElement && document.activeElement.className === "open__pass-input");

console.log("== 场景5：用户在顶部框已输入内容时不抢焦点 ==");
openView = makeEl("open");
titleEl = makeEl("open__last-item-text", { text: "Other.kdbx" });
passInput = makeEl("open__pass-input");
subInputEl.value = "搜索中";
document.activeElement = subInputEl;
vm.runInContext("focusGivenFor=null;", ctx);
tick();
check("顶部框有内容时不抢焦点", document.activeElement === subInputEl);

console.log("\n结果: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
