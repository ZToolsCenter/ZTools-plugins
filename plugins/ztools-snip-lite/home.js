(function () {
  'use strict';

  var button = document.getElementById('start-capture');
  var toast = document.getElementById('toast');
  var toastTimer = null;

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('show');
    }, 1800);
  }

  button.addEventListener('click', function () {
    var api = window.zsnip;
    if (!api || typeof api.captureNow !== 'function') {
      showToast('截图功能暂不可用');
      return;
    }
    var result = api.captureNow();
    if (!result || result.ok === false) {
      showToast((result && result.error) || '无法启动截图');
      return;
    }
    showToast('请框选需要贴图的区域');
  });
})();
