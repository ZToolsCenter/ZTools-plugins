'use strict';

(() => {
  const lexer = window.marked?.lexer;
  const maxPreviewLength = 128 * 1024;
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const note = text => make('p', 'ss-note', text);
  const named = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', '\u00a0']]);
  function decodeText(text) {
    return text.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (match, value) => {
      if (!value.startsWith('#')) return named.get(value) ?? match;
      const cp = value[1].toLowerCase() === 'x' ? parseInt(value.slice(2), 16) : Number(value.slice(1));
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '�';
    });
  }
  function externalUrl(value) {
    if (typeof value !== 'string') return '';
    value = decodeText(value);
    if (!/^https?:\/\/[^/\\]/i.test(value) || /[\u0000-\u0020\u007f\\]/.test(value)) return '';
    try {
      const url = new URL(value);
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
  }
  function frontMatter(name, text) {
    if (name.toLowerCase() !== 'skill.md') return [null, text];
    const start = /^\uFEFF?---[\t ]*\r?\n/.exec(text);
    if (!start) return [null, text];
    const rest = text.slice(start[0].length);
    const end = /^(?:---|\.\.\.)[\t ]*(?:\r?\n|$)/m.exec(rest);
    if (!end) return [null, text];
    return [rest.slice(0, end.index), rest.slice(end.index + end[0].length)];
  }
  function scrollable(node, label) {
    node.tabIndex = 0;
    node.setAttribute('role', 'region'); node.setAttribute('aria-label', label);
    return node;
  }
  function sourceBlock(text, className, label) {
    return scrollable(make('pre', className, text), label);
  }
  function preview(file, openUrl) {
    if (!/\.md$/i.test(file.name)) return sourceBlock(file.text, 'ss-doc-source', file.name);
    if (file.text.length > maxPreviewLength) return note('文档较长，未生成预览。切换到「源码」可查看完整内容。');
    const [metadata, body] = frontMatter(file.name, file.text);
    const result = make('article', 'ss-doc-preview');
    const read = token => typeof token.text === 'string' ? token.text : String(token.raw ?? '');
    const literal = token => document.createTextNode(String(token.raw ?? token.text ?? ''));
    const text = token => document.createTextNode(token.escaped ? read(token) : decodeText(read(token)));
    let budget = 8000;
    // Only the lexer runs on the file. Never put Markdown, parser-generated HTML,
    // image URLs or relative local paths in an HTML or resource-loading sink.
    function render(parent, tokens, depth = 0) {
      if (depth > 48) throw new Error('Markdown nesting limit');
      for (const token of tokens || []) {
        if (--budget < 0) throw new Error('Markdown token limit');
        const children = (node, items = token.tokens) => { render(node, items, depth + 1); return node; };
        const markedNode = tag => children(make(tag));
        let node;
        switch (token.type) {
          case 'space': case 'def': continue;
          case 'heading': node = markedNode(`h${Math.max(1, Math.min(6, Number(token.depth) || 1))}`); break;
          case 'paragraph': node = markedNode('p'); break;
          case 'blockquote': node = markedNode('blockquote'); break;
          case 'strong': case 'em': case 'del': node = markedNode(token.type); break;
          case 'br': case 'hr': node = make(token.type); break;
          case 'codespan': node = make('code', '', read(token)); break;
          case 'code': {
            node = scrollable(make('pre', 'ss-doc-code'), '代码块');
            node.append(make('code', '', read(token))); break;
          }
          case 'list': {
            node = make(token.ordered ? 'ol' : 'ul');
            if (token.ordered && Number.isSafeInteger(token.start) && token.start !== 1) node.setAttribute('start', token.start);
            children(node, token.items); break;
          }
          case 'list_item': node = markedNode('li'); break;
          case 'checkbox': {
            node = make('input', 'ss-doc-task'); node.type = 'checkbox'; node.checked = token.checked === true; node.disabled = true;
            node.setAttribute('aria-label', node.checked ? '已完成' : '未完成'); break;
          }
          case 'table': {
            node = scrollable(make('div', 'ss-doc-table'), 'Markdown 表格');
            const table = make('table'), head = make('thead'), body = make('tbody');
            const row = (cells, header) => {
              const tr = make('tr');
              for (const cell of cells) {
                if (--budget < 0) throw new Error('Markdown table limit');
                const td = children(make(header ? 'th' : 'td'), cell.tokens);
                if (header) td.setAttribute('scope', 'col');
                if (['left', 'center', 'right'].includes(cell.align)) td.style.textAlign = cell.align;
                tr.append(td);
              }
              return tr;
            };
            head.append(row(token.header, true));
            for (const cells of token.rows) body.append(row(cells, false));
            table.append(head, body); node.append(table); break;
          }
          case 'link': {
            const url = externalUrl(token.href);
            if (!url || !openUrl) { render(parent, token.tokens, depth + 1); continue; }
            node = children(make('button', 'ss-doc-link'));
            node.type = 'button'; node.title = `在浏览器打开：${url}`;
            node.addEventListener('click', () => openUrl(url)); break;
          }
          case 'image': node = make('span', 'ss-doc-image', `［图片未加载${token.text ? `：${decodeText(read(token))}` : ''}］`); break;
          case 'html': node = token.block ? sourceBlock(read(token), 'ss-doc-html', '原始 HTML 文本') : literal(token); break;
          case 'text':
            if (token.tokens) { render(parent, token.tokens, depth + 1); continue; }
            node = text(token); break;
          case 'escape': node = document.createTextNode(read(token)); break;
          default: node = literal(token);
        }
        parent.append(node);
      }
    }
    try {
      if (!lexer) throw new Error('Markdown parser unavailable');
      if (metadata !== null) {
        const details = make('details', 'ss-doc-meta');
        details.append(make('summary', '', 'Skill 元数据'), sourceBlock(metadata, 'ss-doc-code', 'Skill 元数据源码'));
        result.append(details);
      }
      render(result, lexer(body.replace(/^\uFEFF/, ''), { gfm: true }));
      if (!result.children.length) return sourceBlock(file.text, 'ss-doc-source', file.name);
      return result;
    } catch {
      return note('此文档无法生成预览，仍可切换到「源码」查看完整内容。');
    }
  }

  async function copySource(value) {
    try {
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); return; }
    } catch { /* A local file or the host can restrict the Clipboard API. */ }
    // execCommand is a fallback for file:// renderers. Keeping the textarea
    // inside an open modal also works when the rest of the document is inert.
    const previous = document.activeElement;
    const scratch = make('textarea', 'ss-doc-clipboard');
    scratch.value = value; scratch.readOnly = true; scratch.tabIndex = -1;
    (previous?.closest?.('dialog[open]') || document.body).append(scratch);
    // A textarea normalizes line endings. Write the untouched text when the
    // legacy clipboard event grants access to its data object.
    const writeOriginal = event => {
      if (!event.clipboardData) return;
      event.clipboardData.setData('text/plain', value);
      event.preventDefault();
    };
    document.addEventListener('copy', writeOriginal);
    try {
      scratch.select();
      if (!document.execCommand?.('copy')) throw new Error('Clipboard unavailable');
    } finally {
      document.removeEventListener('copy', writeOriginal);
      scratch.remove(); previous?.focus({ preventScroll: true });
    }
  }
  function mount(node, files, { state = {}, openUrl } = {}) {
    node.classList.add('ss-doc-viewer');
    const fileTools = make('div', 'ss-doc-files'); fileTools.setAttribute('role', 'group'); fileTools.setAttribute('aria-label', '文档文件');
    const tools = make('div', 'ss-doc-tools'); tools.setAttribute('role', 'group'); tools.setAttribute('aria-label', '文档查看方式');
    const modes = make('div', 'ss-doc-modes');
    const content = make('div', 'ss-doc-content');
    const status = make('div', 'ss-doc-copy-status'); status.setAttribute('role', 'status');
    const control = (label, handler) => {
      const item = make('button', 'ss-btn', label);
      item.type = 'button'; item.addEventListener('click', handler); return item;
    };
    let revision = 0;
    const fileButtons = files.map((file, index) => control(file.name, () => { state.index = index; paint(); }));
    if (!files[state.index]) state.index = 0;
    const rendered = control('预览', () => { state.mode = 'preview'; paint(); });
    const source = control('源码', () => { state.mode = 'source'; paint(); });
    const copy = control('复制源码', async () => {
      const file = files[state.index], attempt = ++revision;
      if (!file) return;
      status.textContent = '';
      let text = '已复制源码。';
      try { await copySource(file.text); } catch { text = '无法访问剪贴板，请在「源码」中手动复制。'; }
      if (attempt === revision) status.textContent = text;
    });
    function paint() {
      ++revision;
      const file = files[state.index];
      if (!file) return;
      fileButtons.forEach((item, i) => item.setAttribute('aria-pressed', String(i === state.index)));
      const raw = state.mode === 'source';
      rendered.setAttribute('aria-pressed', String(!raw)); source.setAttribute('aria-pressed', String(raw));
      status.textContent = '';
      content.replaceChildren(raw ? sourceBlock(file.text, 'ss-doc-source', `${file.name} 源码`) : preview(file, openUrl));
    }
    fileTools.append(...fileButtons); modes.append(rendered, source); tools.append(modes, copy);
    node.replaceChildren(fileTools, tools, status, content);
    paint();
  }
  window.skillStackDocs = Object.freeze({ mount });
})();
