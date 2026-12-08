const { initPlatformPreload } = require('#core/preloadHelpers.cjs');

// ═══════════════════════════════════════════════════════════════
// uTools 平台特定配置
// ═══════════════════════════════════════════════════════════════

if (typeof window !== 'undefined') {
  initPlatformPreload({
    name: 'uTools',
    apiKeys: ['hostTools', 'utools'],
    userFnName: 'getUtoolsUser',
    contactUrl: 'https://qm.qq.com/q/8mY7o7ZJx1',
    // 宿主内置 AI：utools.ai() / utools.allAiModels()。修图指令输出是
    // 结构化 JSON，关闭思考模式可显著缩短等待（官方建议常规任务用非思考）。
    aiApiKeys: ['utools'],
    aiExtraOption: { reasoning_effort: 'none' },
  });
}
