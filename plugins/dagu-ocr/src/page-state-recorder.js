// 页面状态记录仪(诊断):把配置面板开合与关键页面事件写入 %TEMP%/dagu-page-state.json,
// 与覆盖层的 dagu-capture-status.json 同款做法——「唤出主窗口看到配置页」这类问题没有
// 宿主日志可查,只能靠页面自己留证。writer 由 preload 提供(__daguOcrWriteTextFile,同步写)。
export function createPageStateRecorder({ writer, limit = 20 } = {}) {
  const events = [];
  let panelOpen = false;

  const flush = () => {
    if (typeof writer !== 'function') return;
    try {
      writer('dagu-page-state.json', JSON.stringify({
        panelOpen,
        at: new Date().toISOString(),
        events: events.slice(-limit)
      }, null, 2));
    } catch {
      // 诊断写入失败不影响主流程。
    }
  };

  return {
    record(event, extra = {}) {
      events.push({ event, at: new Date().toISOString(), ...extra });
      flush();
    },
    setPanel(open, source) {
      panelOpen = open;
      this.record(open ? 'panelOpen' : 'panelClose', { source });
    },
    state: () => ({ panelOpen, events: events.slice(-limit) })
  };
}
