(function () {
  'use strict';

  var params = new URLSearchParams(window.location.search || '');
  var shotFile = params.get('shot') || '';
  var scaleFactor = Number(params.get('sf')) || 1;
  var canvas = document.getElementById('pin-canvas');
  var ctx = canvas.getContext('2d');
  var menu = document.getElementById('pin-menu');
  var toast = document.getElementById('toast');
  var editColor = '#ff3030';
  var source = document.createElement('canvas');
  var sourceCtx = source.getContext('2d');
  var rotation = 0;
  var zoom = 1 / scaleFactor;
  var shadowEnabled = true;
  var dpr = window.devicePixelRatio || 1;
  var cssWidth = 1;
  var cssHeight = 1;
  var drag = null;
  var drawing = null;
  var annotations = [];
  var editMode = false;
  var editTool = 'pen';
  var toastTimer = null;
  var zoomFrame = 0;

  function bridge() { return window.zsnip || {}; }
  function clamp(value, min, max) {
    var number = Number(value);
    if (!Number.isFinite(number)) return min;
    return Math.max(min, Math.min(max, number));
  }
  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.remove('show'); }, 1400);
  }
  function rotatedSize() {
    return rotation % 180 === 0
      ? { width: source.width, height: source.height }
      : { width: source.height, height: source.width };
  }
  function drawAnnotations(target) {
    annotations.forEach(function (item) {
      target.save();
      target.strokeStyle = item.color;
      target.fillStyle = item.color;
      target.lineWidth = item.lineWidth;
      target.lineCap = 'round';
      target.lineJoin = 'round';
      if (item.type === 'pen') {
        if (item.points.length > 1) {
          target.beginPath();
          target.moveTo(item.points[0].x, item.points[0].y);
          item.points.slice(1).forEach(function (point) { target.lineTo(point.x, point.y); });
          target.stroke();
        }
      } else if (item.type === 'line') {
        target.beginPath();
        target.moveTo(item.x1, item.y1);
        target.lineTo(item.x2, item.y2);
        target.stroke();
      } else if (item.type === 'rect') {
        target.strokeRect(item.x, item.y, item.w, item.h);
      } else if (item.type === 'circle') {
        target.beginPath();
        target.ellipse(item.cx, item.cy, Math.abs(item.rx), Math.abs(item.ry), 0, 0, Math.PI * 2);
        target.stroke();
      }
      target.restore();
    });
    if (drawing) drawAnnotationsItem(target, drawing);
  }
  function drawAnnotationsItem(target, item) {
    target.save();
    target.strokeStyle = item.color;
    target.fillStyle = item.color;
    target.lineWidth = item.lineWidth;
    target.lineCap = 'round';
    target.lineJoin = 'round';
    if (item.type === 'pen') {
      target.beginPath();
      target.moveTo(item.points[0].x, item.points[0].y);
      item.points.slice(1).forEach(function (point) { target.lineTo(point.x, point.y); });
      target.stroke();
    } else if (item.type === 'line') {
      target.beginPath(); target.moveTo(item.x1, item.y1); target.lineTo(item.x2, item.y2); target.stroke();
    } else if (item.type === 'rect') {
      target.strokeRect(item.x, item.y, item.w, item.h);
    } else if (item.type === 'circle') {
      target.beginPath(); target.ellipse(item.cx, item.cy, Math.abs(item.rx), Math.abs(item.ry), 0, 0, Math.PI * 2); target.stroke();
    }
    target.restore();
  }
  function render() {
    if (!source.width || !source.height) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    ctx.save();
    ctx.translate(cssWidth / 2, cssHeight / 2);
    ctx.scale(zoom, zoom);
    ctx.rotate(rotation * Math.PI / 180);
    ctx.drawImage(source, -source.width / 2, -source.height / 2);
    ctx.translate(-source.width / 2, -source.height / 2);
    drawAnnotations(ctx);
    ctx.restore();
  }
  function resizeCanvas() {
    cssWidth = Math.max(1, window.innerWidth);
    cssHeight = Math.max(1, window.innerHeight);
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    canvas.style.width = cssWidth + 'px';
    canvas.style.height = cssHeight + 'px';
    render();
  }
  function requestWindowResize() {
    var size = rotatedSize();
    var width = Math.max(80, Math.min(3200, Math.round(size.width * zoom)));
    var height = Math.max(80, Math.min(2400, Math.round(size.height * zoom)));
    if (bridge().resize) bridge().resize(width, height);
  }
  function setZoom(next) {
    var updated = clamp(next, 0.1, 2);
    if (Math.abs(updated - zoom) < 0.0001) return;
    zoom = updated;

    // 合并同一帧内连续的滚轮事件，避免重复触发窗口 IPC 调整和画布重绘。
    if (zoomFrame) return;
    zoomFrame = requestAnimationFrame(function () {
      zoomFrame = 0;
      requestWindowResize();
      render();
    });
  }
  function rotate(step) {
    rotation = (rotation + step + 360) % 360;
    requestWindowResize();
    render();
  }
  function composedCanvas() {
    var output = document.createElement('canvas');
    output.width = source.width;
    output.height = source.height;
    var outputCtx = output.getContext('2d');
    outputCtx.drawImage(source, 0, 0);
    drawAnnotations(outputCtx);
    return output;
  }
  function exportDataUrl() {
    var composed = composedCanvas();
    var size = rotatedSize();
    var output = document.createElement('canvas');
    output.width = size.width;
    output.height = size.height;
    var outputCtx = output.getContext('2d');
    outputCtx.translate(size.width / 2, size.height / 2);
    outputCtx.rotate(rotation * Math.PI / 180);
    outputCtx.drawImage(composed, -source.width / 2, -source.height / 2);
    return output.toDataURL('image/png');
  }
  function copyImage() {
    var result = bridge().copy ? bridge().copy(exportDataUrl(), true) : null;
    if (result && result.ok === false) showToast('复制失败');
    else showToast('已复制到剪贴板');
  }
  function saveImage() {
    if (bridge().saveCopy) bridge().saveCopy(exportDataUrl());
    showToast('请选择保存位置');
  }
  function closeImage() { if (bridge().close) bridge().close(); }
  function toggleShadow() {
    shadowEnabled = !shadowEnabled;
    document.body.classList.toggle('no-shadow', !shadowEnabled);
    var shadowButton = document.getElementById('menu-shadow');
    if (shadowButton) shadowButton.textContent = shadowEnabled ? '关闭阴影' : '开启阴影';
    if (bridge().shadow) bridge().shadow(shadowEnabled);
    showToast(shadowEnabled ? '已显示阴影' : '已隐藏阴影');
  }
  function setEditMode(enabled) {
    editMode = Boolean(enabled);
    canvas.style.cursor = editMode ? 'crosshair' : 'grab';
    if (!editMode) {
      drawing = null;
    }
    render();
    showToast(editMode ? '已进入图片编辑' : '已退出图片编辑');
  }
  function setEditTool(tool) {
    editTool = tool;
    editMode = true;
    canvas.style.cursor = 'crosshair';
  }
  function handleAction(action, value) {
    if (action === 'rotateCCW') rotate(-90);
    else if (action === 'rotateCW') rotate(90);
    else if (action === 'shadow') toggleShadow();
    else if (action === 'move') setEditMode(false);
    else if (action === 'tool') setEditTool(value);
    else if (action === 'color' && /^#[0-9a-f]{6}$/i.test(String(value || ''))) editColor = value;
    else if (action === 'undo') { annotations.pop(); render(); }
    else if (action === 'clear') { annotations = []; drawing = null; render(); }
    else if (action === 'copy') copyImage();
    else if (action === 'save') saveImage();
    else if (action === 'close') closeImage();
  }
  function showMenu(x, y) {
    menu.classList.add('show');
    var rect = menu.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 4)) + 'px';
  }
  function hideMenu() { menu.classList.remove('show'); }
  function screenToImage(clientX, clientY) {
    var dx = (clientX - cssWidth / 2) / zoom;
    var dy = (clientY - cssHeight / 2) / zoom;
    var rad = -rotation * Math.PI / 180;
    var x = dx * Math.cos(rad) - dy * Math.sin(rad) + source.width / 2;
    var y = dx * Math.sin(rad) + dy * Math.cos(rad) + source.height / 2;
    return { x: x, y: y };
  }
  function makeDrawing(point) {
    var common = { color: editColor, lineWidth: 3 / zoom };
    if (editTool === 'pen') return { type: 'pen', points: [point], color: common.color, lineWidth: common.lineWidth };
    if (editTool === 'line') return { type: 'line', x1: point.x, y1: point.y, x2: point.x, y2: point.y, color: common.color, lineWidth: common.lineWidth };
    if (editTool === 'rect') return { type: 'rect', x: point.x, y: point.y, w: 0, h: 0, color: common.color, lineWidth: common.lineWidth };
    if (editTool === 'circle') return { type: 'circle', cx: point.x, cy: point.y, rx: 0, ry: 0, color: common.color, lineWidth: common.lineWidth };
    return null;
  }
  function updateDrawing(point) {
    if (!drawing) return;
    if (drawing.type === 'pen') drawing.points.push(point);
    else if (drawing.type === 'line') { drawing.x2 = point.x; drawing.y2 = point.y; }
    else if (drawing.type === 'rect') { drawing.w = point.x - drawing.x; drawing.h = point.y - drawing.y; }
    else if (drawing.type === 'circle') { drawing.rx = point.x - drawing.cx; drawing.ry = point.y - drawing.cy; }
    render();
  }

  document.querySelectorAll('[data-menu-action]').forEach(function (button) {
    button.addEventListener('click', function () {
      hideMenu();
      handleAction(button.getAttribute('data-menu-action'));
    });
  });
  canvas.addEventListener('dblclick', function (event) {
    event.preventDefault();
    event.stopPropagation();
    hideMenu();
    closeImage();
  });
  canvas.addEventListener('contextmenu', function (event) {
    event.preventDefault();
    showMenu(event.clientX, event.clientY);
  });
  document.addEventListener('pointerdown', function (event) {
    if (!menu.contains(event.target)) hideMenu();
  });
  canvas.addEventListener('mouseenter', function () { if (bridge().pinHover) bridge().pinHover(true); });
  canvas.addEventListener('mouseleave', function () { if (bridge().pinHover) bridge().pinHover(false); });
  document.addEventListener('wheel', function (event) {
    event.preventDefault();
    var deltaY = event.deltaY;
    if (event.deltaMode === 1) deltaY *= 16;
    else if (event.deltaMode === 2) deltaY *= window.innerHeight;
    deltaY = clamp(deltaY, -100, 100);
    // 每 100px 滚轮量约变化 5%，较原来的步进更小。
    setZoom(zoom * Math.exp(-deltaY * 0.0005));
  }, { passive: false });
  canvas.addEventListener('pointerdown', function (event) {
    if (event.button !== 0) return;
    if (editMode) {
      var point = screenToImage(event.clientX, event.clientY);
      drawing = makeDrawing(point);
      try { canvas.setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
      return;
    }
    drag = {
      pointerId: event.pointerId,
      startX: event.screenX,
      startY: event.screenY,
      originX: window.screenX,
      originY: window.screenY,
      nextX: window.screenX,
      nextY: window.screenY,
      frame: 0
    };
    try { canvas.setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', function (event) {
    if (editMode && drawing) {
      updateDrawing(screenToImage(event.clientX, event.clientY));
      return;
    }
    if (!drag) return;
    drag.nextX = Math.round(drag.originX + event.screenX - drag.startX);
    drag.nextY = Math.round(drag.originY + event.screenY - drag.startY);
    if (drag.frame) return;
    drag.frame = requestAnimationFrame(function () {
      if (!drag) return;
      drag.frame = 0;
      if (bridge().moveTo) bridge().moveTo(drag.nextX, drag.nextY);
    });
  });
  function stopPointer() {
    if (drawing) {
      if (drawing.type === 'pen' && drawing.points.length < 2) drawing.points.push(drawing.points[0]);
      annotations.push(drawing);
      drawing = null;
      render();
    }
    if (drag && drag.frame) cancelAnimationFrame(drag.frame);
    drag = null;
    canvas.style.cursor = editMode ? 'crosshair' : 'grab';
  }
  canvas.addEventListener('pointerup', stopPointer);
  canvas.addEventListener('pointercancel', stopPointer);
  window.addEventListener('blur', function () { drag = null; drawing = null; });
  window.addEventListener('resize', resizeCanvas);
  window.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (menu.classList.contains('show')) hideMenu();
      else if (editMode) setEditMode(false);
      else closeImage();
    } else if (!editMode && event.key === 'ArrowLeft') rotate(-90);
    else if (!editMode && event.key === 'ArrowRight') rotate(90);
    else if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'z') {
      annotations.pop(); render();
    } else if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'c') copyImage();
  });

  if (bridge().onMessage) {
    bridge().onMessage(function (payload) {
      if (!payload) return;
      if (payload.event === 'toolbarAction') handleAction(payload.action, payload.value);
      else if (payload.event === 'saveFailed') showToast('保存已取消或失败');
      else if (payload.event === 'saveSucceeded') showToast('图片已保存');
    });
  }

  var result = bridge().readImage ? bridge().readImage(shotFile) : null;
  if (!result || result.ok === false) {
    showToast('无法读取截图文件');
    closeImage();
    return;
  }
  var image = new Image();
  image.onload = function () {
    source.width = image.naturalWidth;
    source.height = image.naturalHeight;
    sourceCtx.drawImage(image, 0, 0);
    resizeCanvas();
    document.body.classList.toggle('no-shadow', !shadowEnabled);
    canvas.style.cursor = 'grab';
    if (bridge().ready) bridge().ready('pin');
  };
  image.onerror = function () {
    showToast('截图加载失败');
    closeImage();
  };
  image.src = result.dataUrl;
})();
