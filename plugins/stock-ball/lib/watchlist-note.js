(function () {
  'use strict';

  window.createWatchlistNoteEditor = function (watchlist, renderList, escapeHtml) {
    var modal = document.getElementById('watchlistNoteModal');
    var title = document.getElementById('watchlistNoteTitle');
    var input = document.getElementById('watchlistNoteInput');
    var error = document.getElementById('watchlistNoteError');
    var stockCode = '';

    function button(item) {
      var note = item.note || '';
      var label = note ? '编辑备注' : '添加备注';
      return '<button type="button" data-op="note" class="watchlistNoteBtn' + (note ? ' hasNote' : '') +
        '" aria-label="' + label + '" title="' + escapeHtml(note || label) + '">注</button>';
    }

    function open(code) {
      if (!watchlist || !watchlist.setNote) return;
      var item = watchlist.get().find(function (entry) { return entry.code === code; });
      if (!item) return;
      stockCode = code;
      title.textContent = (item.name || code) + '（' + code + '）备注';
      input.value = item.note || '';
      error.hidden = true;
      modal.hidden = false;
      input.focus();
    }

    function close() {
      if (modal.hidden) return false;
      modal.hidden = true;
      var trigger = document.querySelector('.stock[data-code="' + CSS.escape(stockCode) + '"] [data-op="note"]');
      stockCode = '';
      if (trigger) trigger.focus();
      return true;
    }

    function save() {
      if (!stockCode) return;
      if (!watchlist.setNote(stockCode, input.value)) {
        error.textContent = '这只股票已不在自选列表中。';
        error.hidden = false;
        return;
      }
      renderList();
      close();
    }

    document.getElementById('watchlistNoteClose').addEventListener('click', close);
    document.getElementById('watchlistNoteCancel').addEventListener('click', close);
    document.getElementById('watchlistNoteSave').addEventListener('click', save);
    modal.addEventListener('click', function (event) {
      if (event.target === modal) close();
    });

    return { button: button, open: open, close: close };
  };
})();
