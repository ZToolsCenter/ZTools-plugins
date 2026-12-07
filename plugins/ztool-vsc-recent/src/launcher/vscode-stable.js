"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveWindowsCodeExecutable = resolveWindowsCodeExecutable;
exports.createLaunchPlan = createLaunchPlan;
exports.openInVSCode = openInVSCode;
exports.configureWindowsCodeExecutable = configureWindowsCodeExecutable;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const child_process_1 = require("child_process");
const WINDOWS_KEY = 'vscode-code-executable-path';
const MAC_BUNDLE_ID = 'com.microsoft.VSCode';
const MAC_CODE_RELATIVE = path.join('Contents', 'Resources', 'app', 'bin', 'code');
function hostZtools() {
    return globalThis.ztools;
}
/** 插件运行在 Electron 渲染进程里，ztools.isWindows() 比 process.platform 更准。 */
function detectPlatform() {
    const z = hostZtools();
    if (z) {
        if (z.isWindows?.())
            return 'win32';
        if (z.isMacOs?.() || z.isMacOS?.())
            return 'darwin';
        if (z.isLinux?.())
            return 'linux';
    }
    return process.platform;
}
function firstExisting(candidates, exists) {
    for (const c of candidates) {
        if (c && exists(c))
            return c;
    }
    return null;
}
function runCapture(command, args) {
    return new Promise(resolve => {
        (0, child_process_1.execFile)(command, args, { windowsHide: true, encoding: 'utf8' }, (err, stdout) => {
            resolve(err ? '' : String(stdout));
        });
    });
}
function storedWindowsExecutable(exists) {
    const store = hostZtools()?.dbStorage;
    if (!store?.getItem)
        return null;
    try {
        const saved = store.getItem(WINDOWS_KEY);
        if (typeof saved !== 'string' || !saved)
            return null;
        if (exists(saved))
            return saved;
        store.removeItem?.(WINDOWS_KEY);
    }
    catch {
        // 存储不可用就当没配置
    }
    return null;
}
/**
 * 找出 Code.exe。VSCode 可以装在任意盘符（如 D:\Program Files\Microsoft VS Code），
 * 所以 PATH 上的 code.cmd 才是可靠线索，标准安装目录只是兜底。
 */
async function resolveWindowsCodeExecutable(opts = {}) {
    const env = (opts.env ?? process.env);
    const exists = opts.exists ?? fs.existsSync;
    const configured = storedWindowsExecutable(exists);
    if (configured)
        return configured;
    const fromEnv = firstExisting([env.ZTOOLS_VSCODE_EXECUTABLE ?? '', env.VSCODE_EXECUTABLE ?? ''], exists);
    if (fromEnv)
        return fromEnv;
    const lines = (opts.whereOutput !== undefined ? opts.whereOutput : await runCapture('where.exe', ['code']))
        .split(/\r?\n/)
        .filter(Boolean);
    const fromPath = [
        ...lines.filter(p => p.toLowerCase().endsWith('.exe')),
        // bin/code.cmd -> <install dir>/Code.exe
        ...lines.map(p => path.resolve(path.dirname(p), '..', 'Code.exe')),
    ];
    const foundOnPath = firstExisting(fromPath, exists);
    if (foundOnPath)
        return foundOnPath;
    return firstExisting([
        env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe') : '',
        env.ProgramFiles ? path.join(env.ProgramFiles, 'Microsoft VS Code', 'Code.exe') : '',
        env['ProgramFiles(x86)'] ? path.join(env['ProgramFiles(x86)'], 'Microsoft VS Code', 'Code.exe') : '',
    ], exists);
}
async function resolveMacCodeCli(opts = {}) {
    const env = (opts.env ?? process.env);
    const exists = opts.exists ?? fs.existsSync;
    const home = env.HOME ?? '';
    const common = firstExisting([
        path.join('/Applications', 'Visual Studio Code.app', MAC_CODE_RELATIVE),
        home ? path.join(home, 'Applications', 'Visual Studio Code.app', MAC_CODE_RELATIVE) : '',
    ], exists);
    if (common)
        return common;
    const indexed = (opts.mdfindOutput ?? (await runCapture('/usr/bin/mdfind', [`kMDItemCFBundleIdentifier == "${MAC_BUNDLE_ID}"`])))
        .split(/\r?\n/)
        .filter(Boolean)
        .map(appPath => path.join(appPath, MAC_CODE_RELATIVE));
    return firstExisting(indexed, exists);
}
/** 纯函数（除注入的 IO）——参数都来自 argv，不经过 shell 解析。 */
async function createLaunchPlan(item, opts = {}) {
    const platform = opts.platform ?? detectPlatform();
    const env = (opts.env ?? process.env);
    if (platform === 'darwin') {
        if (item.kind === 'remote') {
            const cli = opts.macCodeCli !== undefined ? opts.macCodeCli : await resolveMacCodeCli(opts);
            if (!cli)
                throw new Error('未找到 VSCode 内的 code 命令行，无法打开远程项目');
            return { command: cli, args: ['--folder-uri', item.rawPath], detached: false, waitForExit: true };
        }
        return { command: '/usr/bin/open', args: ['-b', MAC_BUNDLE_ID, item.rawPath], detached: false, waitForExit: true };
    }
    if (platform === 'win32') {
        const exe = opts.windowsCodeExecutable !== undefined
            ? opts.windowsCodeExecutable
            : await resolveWindowsCodeExecutable(opts);
        if (!exe)
            throw new Error('未找到 Code.exe，请安装稳定版 Visual Studio Code');
        return {
            command: exe,
            args: item.kind === 'remote' ? ['--folder-uri', item.rawPath] : [item.rawPath],
            detached: true,
            waitForExit: false,
        };
    }
    return {
        command: 'code',
        args: item.kind === 'remote' ? ['--folder-uri', item.rawPath] : [item.rawPath],
        detached: false,
        waitForExit: true,
    };
}
function execute(plan, env, spawnProcess) {
    return new Promise(resolve => {
        let settled = false;
        const settle = (r) => { if (!settled) {
            settled = true;
            resolve(r);
        } };
        try {
            const child = spawnProcess(plan.command, plan.args, {
                env,
                detached: plan.detached,
                stdio: 'ignore',
                shell: false,
                // 故意不传 windowsHide：Code.exe 是 GUI 程序，SW_HIDE 会让冷启动出来的
                // VSCode 窗口一直隐藏（进程在，窗口不显示）。已经有实例在跑时只是转发，
                // 所以这个坑只在冷启动时暴露。
            });
            child.once('error', e => settle({ ok: false, reason: e.message }));
            if (plan.waitForExit) {
                child.once('exit', (code, signal) => settle(code === 0
                    ? { ok: true }
                    : { ok: false, reason: `启动命令异常退出(${code === null ? `signal:${signal}` : `code:${code}`})` }));
            }
            else {
                child.once('spawn', () => settle({ ok: true }));
            }
            if (plan.detached)
                child.unref();
        }
        catch (e) {
            settle({ ok: false, reason: e instanceof Error ? e.message : String(e) });
        }
    });
}
async function openInVSCode(item, opts = {}) {
    try {
        const env = (opts.env ?? process.env);
        const plan = await createLaunchPlan(item, { ...opts, env });
        return await execute(plan, env, opts.spawnProcess ?? child_process_1.spawn);
    }
    catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
}
/**
 * 用户手动指定 Code.exe。只在点击页面上的按钮时调用——启动流程绝不能弹模态框，
 * 否则渲染进程被同步对话框卡住，整个插件窗口失去响应。
 */
function configureWindowsCodeExecutable() {
    const z = hostZtools();
    if (typeof z?.showOpenDialog !== 'function') {
        return { ok: false, reason: '当前 ZTools 版本不支持选择文件' };
    }
    try {
        const picked = z.showOpenDialog({
            title: '选择 Visual Studio Code 的 Code.exe',
            buttonLabel: '选择 Code.exe',
            properties: ['openFile'],
        });
        const exe = Array.isArray(picked) ? String(picked[0] ?? '') : '';
        if (!exe)
            return { ok: false, canceled: true };
        if (path.win32.basename(exe).toLowerCase() !== 'code.exe' || !fs.existsSync(exe)) {
            return { ok: false, reason: '请选择 VSCode 安装目录中的 Code.exe' };
        }
        z.dbStorage?.setItem?.(WINDOWS_KEY, exe);
        return { ok: true, path: exe };
    }
    catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
}
