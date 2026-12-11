(function () {
  'use strict';

  function bridge() { return window.zsnip || {}; }
  function send(action, value) {
    var api = bridge();
    if (typeof api.pinbarAction === 'function') api.pinbarAction(action, value);
  }

  document.querySelectorAll('[data-action]').forEach(function (button) {
    button.addEventListener('click', function () { send(button.getAttribute('data-action')); });
  });

  document.querySelectorAll('[data-tool]').forEach(function (button) {
    button.addEventListener('click', function () {
      document.querySelectorAll('[data-tool]').forEach(function (item) {
        item.classList.toggle('active', item === button);
      });
      document.querySelectorAll('[data-action="move"]').forEach(function (item) { item.classList.remove('active'); });
      send('tool', button.getAttribute('data-tool'));
    });
  });

  var color = document.getElementById('toolbar-color');
  var colorLabel = color.parentElement;
  function applyColor() {
    colorLabel.style.setProperty('--picked-color', color.value);
    send('color', color.value);
  }
  applyColor();
  color.addEventListener('input', applyColor);
  color.addEventListener('change', applyColor);

  document.querySelector('[data-action="move"]').addEventListener('click', function () {
    document.querySelectorAll('[data-tool]').forEach(function (item) { item.classList.remove('active'); });
    this.classList.add('active');
  });

  document.body.addEventListener('mouseenter', function () {
    if (bridge().pinbarHover) bridge().pinbarHover(true);
  });
  document.body.addEventListener('mouseleave', function () {
    if (bridge().pinbarHover) bridge().pinbarHover(false);
  });
})();
