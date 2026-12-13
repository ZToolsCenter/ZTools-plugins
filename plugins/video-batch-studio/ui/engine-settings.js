(() => {
  const api = window.videoStudio;
  const get = id => document.getElementById(id);
  const open = get('openSettings');
  const dialog = get('engineSettings');
  const choose = get('chooseEngine');
  const reset = get('resetEngine');
  const close = get('closeSettings');
  const status = get('engineStatus');
  let current;

  function message(text, error = false) {
    status.textContent = text;
    status.classList.toggle('error', error);
  }

  function render(info) {
    current = info;
    get('engineMode').textContent = info.custom ? '自定义' : '自动检测';
    get('enginePath').hidden = !info.path;
    get('enginePath').textContent = info.path || '';
    reset.disabled = !info.custom;
    choose.textContent = info.custom ? '更换 FFmpeg' : '选择 FFmpeg';
    const detail = info.custom ? '已验证 FFmpeg ' + info.version : '优先查找系统 FFmpeg，找不到时使用 ZTools 内置引擎。';
    message(info.error || detail, !!info.error);
  }

  async function update(action, pending) {
    close.disabled = choose.disabled = reset.disabled = true;
    message(pending);
    try {
      const result = await action();
      render(result || current);
    } catch (error) {
      message(error.message || String(error), true);
    } finally {
      close.disabled = choose.disabled = false;
      reset.disabled = !current.custom;
      choose.focus();
    }
  }

  if (!api?.getFFmpeg) {
    open.disabled = true;
    return;
  }
  open.onclick = () => {
    try { render(api.getFFmpeg()); }
    catch (error) { render({ error: error.message || String(error) }); }
    dialog.showModal();
  };
  dialog.oncancel = event => { if (close.disabled) event.preventDefault(); };
  close.onclick = () => dialog.close();
  choose.onclick = () => update(() => api.chooseFFmpeg(), '正在检测 FFmpeg 版本…');
  reset.onclick = () => update(() => api.resetFFmpeg(), '正在恢复自动检测…');
})();
