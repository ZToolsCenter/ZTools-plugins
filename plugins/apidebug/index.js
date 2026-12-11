(function () {
  "use strict";

  var sendApi = window.apidebug ? window.apidebug.send : null;

  var $ = function (id) {
    return document.getElementById(id);
  };

  var elMethod = $("method");
  var elUrl = $("url");
  var elSend = $("send");
  var elCopyCurl = $("copyCurl");
  var elHistory = $("history");
  var elClearHistory = $("clearHistory");
  var elBodyType = $("bodyType");
  var elRawBody = $("rawBody");
  var elRawBodyWrap = $("rawBodyWrap");
  var elKvBodyWrap = $("kvBodyWrap");
  var elRespStatus = $("respStatus");
  var elRespMeta = $("respMeta");
  var elRespBody = $("respBody");
  var elRespHeaders = $("respHeaders");
  var elSslVerify = $("sslVerify");

  var HISTORY_KEY = "apidebug_history_v1";
  var DRAFT_KEY = "apidebug_draft_v1";

  var state = {
    params: [],
    headers: [],
    body: [],
  };

  function makeRow(container, list, initial) {
    var row = document.createElement("div");
    row.className = "kv-row";

    var check = document.createElement("input");
    check.type = "checkbox";
    check.checked = initial ? initial.enabled !== false : true;
    check.title = "是否启用";

    var key = document.createElement("input");
    key.placeholder = "key";
    key.value = initial ? initial.key || "" : "";

    var value = document.createElement("input");
    value.placeholder = "value";
    value.value = initial ? initial.value || "" : "";

    var del = document.createElement("button");
    del.className = "del";
    del.textContent = "×";
    del.title = "删除";

    var item = { enabled: check.checked, key: "", value: "" };
    list.push(item);

    function sync() {
      item.enabled = check.checked;
      item.key = key.value;
      item.value = value.value;
      key.disabled = !check.checked;
      value.disabled = !check.checked;
    }

    check.addEventListener("change", sync);
    key.addEventListener("input", sync);
    value.addEventListener("input", sync);
    del.addEventListener("click", function () {
      var idx = list.indexOf(item);
      if (idx !== -1) list.splice(idx, 1);
      row.remove();
      saveDraft();
    });

    row.appendChild(check);
    row.appendChild(key);
    row.appendChild(value);
    row.appendChild(del);
    container.appendChild(row);
    sync();
  }

  function renderRows() {
    var paramsRows = $("paramsRows");
    var headersRows = $("headersRows");
    var bodyRows = $("bodyRows");
    paramsRows.innerHTML = "";
    headersRows.innerHTML = "";
    bodyRows.innerHTML = "";
    state.params.forEach(function (p) {
      makeRow(paramsRows, state.params, p);
    });
    state.headers.forEach(function (h) {
      makeRow(headersRows, state.headers, h);
    });
    state.body.forEach(function (b) {
      makeRow(bodyRows, state.body, b);
    });
  }

  function addRow(kind) {
    var container = kind === "params" ? $("paramsRows") : kind === "headers" ? $("headersRows") : $("bodyRows");
    var list = state[kind];
    makeRow(container, list, { enabled: true, key: "", value: "" });
    saveDraft();
  }

  document.querySelectorAll(".add-row").forEach(function (btn) {
    btn.addEventListener("click", function () {
      addRow(btn.getAttribute("data-add"));
    });
  });

  document.querySelectorAll(".tab").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var tab = btn.getAttribute("data-tab");
      if (tab) {
        document.querySelectorAll(".tab").forEach(function (t) {
          t.classList.toggle("active", t === btn);
        });
        document.querySelectorAll(".tab-panel").forEach(function (p) {
          p.classList.toggle("hidden", p.id !== "panel-" + tab);
        });
      }
      var resp = btn.getAttribute("data-resp");
      if (resp) {
        document.querySelectorAll("[data-resp]").forEach(function (t) {
          t.classList.toggle("active", t === btn);
        });
        elRespBody.classList.toggle("hidden", resp !== "body");
        elRespHeaders.classList.toggle("hidden", resp !== "headers");
      }
    });
  });

  elBodyType.addEventListener("change", function () {
    var type = elBodyType.value;
    var isKv = type === "form" || type === "multipart";
    elRawBodyWrap.classList.toggle("hidden", isKv);
    elKvBodyWrap.classList.toggle("hidden", !isKv);
    if (type === "json" && !elRawBody.value.trim()) {
      elRawBody.value = "{\n  \n}";
    }
    saveDraft();
  });

  function enabledItems(list) {
    return list.filter(function (i) {
      return i.enabled && (i.key || i.value);
    });
  }

  function buildUrl() {
    var url = elUrl.value.trim();
    var params = enabledItems(state.params);
    if (params.length === 0) return url;
    var qs = params
      .map(function (p) {
        return encodeURIComponent(p.key) + "=" + encodeURIComponent(p.value == null ? "" : p.value);
      })
      .join("&");
    if (!qs) return url;
    var joiner = url.indexOf("?") === -1 ? "?" : url.endsWith("&") || url.endsWith("?") ? "" : "&";
    return url + joiner + qs;
  }

  function collectHeaders() {
    var out = {};
    enabledItems(state.headers).forEach(function (h) {
      out[h.key] = h.value;
    });
    return out;
  }

  function buildPayload() {
    var type = elBodyType.value;
    var payload = {
      method: elMethod.value,
      url: buildUrl(),
      headers: collectHeaders(),
      bodyType: type,
      timeout: 30000,
      sslVerify: elSslVerify.checked,
    };
    if (type === "json" || type === "text" || type === "xml") {
      payload.body = elRawBody.value;
    } else if (type === "form" || type === "multipart") {
      payload.body = enabledItems(state.body).map(function (b) {
        return { key: b.key, value: b.value };
      });
    }
    return payload;
  }

  function buildCurl(payload) {
    var parts = ["curl", "-X", payload.method];
    if (payload.sslVerify === false) parts.push("-k");
    parts.push(JSON.stringify(payload.url));
    Object.keys(payload.headers).forEach(function (k) {
      parts.push("-H");
      parts.push(JSON.stringify(k + ": " + payload.headers[k]));
    });
    if (payload.bodyType === "form" || payload.bodyType === "multipart") {
      (payload.body || []).forEach(function (f) {
        parts.push("--data");
        parts.push(JSON.stringify(f.key + "=" + f.value));
      });
    } else if (payload.bodyType !== "none" && payload.body) {
      parts.push("--data-raw");
      parts.push(JSON.stringify(payload.body));
    }
    return parts.join(" ");
  }

  function prettyBody(text, contentType) {
    var type = (contentType || "").toLowerCase();
    if (type.indexOf("json") !== -1 || /^\s*[{[]/.test(text || "")) {
      try {
        return JSON.stringify(JSON.parse(text), null, 2);
      } catch (e) {
        return text;
      }
    }
    return text;
  }

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / 1024 / 1024).toFixed(2) + " MB";
  }

  function formatHeaders(headers) {
    return Object.keys(headers || {})
      .map(function (k) {
        return k + ": " + headers[k];
      })
      .join("\n");
  }

  function renderResponse(result) {
    if (result.error) {
      elRespStatus.textContent = "ERR";
      elRespStatus.className = "resp-status err";
      elRespMeta.textContent = result.error;
      elRespBody.textContent = result.error;
      elRespHeaders.textContent = "";
      return;
    }

    var contentType = result.headers["content-type"] || "";
    var isOk = result.status >= 200 && result.status < 400;
    elRespStatus.textContent = result.status + (result.statusText ? " " + result.statusText : "");
    elRespStatus.className = "resp-status " + (isOk ? "ok" : "err");
    elRespMeta.textContent =
      (result.time != null ? result.time + " ms" : "") +
      "  ·  " +
      formatSize(result.size) +
      (result.redirected ? "  ·  已重定向" : "");
    elRespBody.textContent = prettyBody(result.text, contentType);
    elRespHeaders.textContent = formatHeaders(result.headers);
  }

  function markSending(sending) {
    elSend.disabled = sending;
    elSend.textContent = sending ? "发送中…" : "发送";
    elSend.style.opacity = sending ? "0.6" : "1";
  }

  function sendRequest() {
    if (!sendApi) {
      elRespStatus.textContent = "ERR";
      elRespStatus.className = "resp-status err";
      elRespBody.textContent = "当前环境未加载 preload，请确认 plugin.json 已配置 preload 字段并在 ZTools 中运行。";
      return;
    }
    var url = elUrl.value.trim();
    if (!url) {
      elUrl.focus();
      return;
    }
    var payload = buildPayload();
    saveDraft();
    markSending(true);
    sendApi(payload)
      .then(function (result) {
        renderResponse(result);
        if (!result.error) pushHistory(payload, result.status);
      })
      .catch(function (err) {
        renderResponse({ error: err && err.message ? err.message : String(err) });
      })
      .finally(function () {
        markSending(false);
      });
  }

  elSend.addEventListener("click", sendRequest);
  elUrl.addEventListener("keydown", function (e) {
    if (e.key === "Enter") sendRequest();
  });

  elCopyCurl.addEventListener("click", function () {
    var text = buildCurl(buildPayload());
    if (window.ztools && window.ztools.copyText) {
      window.ztools.copyText(text);
    } else {
      try {
        navigator.clipboard.writeText(text);
      } catch (e) {
        /* ignore */
      }
    }
  });

  // ---- 历史记录 ----
  function readHistory() {
    try {
      return JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    } catch (e) {
      return [];
    }
  }

  function writeHistory(history) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    } catch (e) {
      /* ignore */
    }
  }

  function pushHistory(payload, status) {
    var history = readHistory();
    history.unshift({
      method: payload.method,
      url: payload.url,
      status: status,
      time: Date.now(),
    });
    if (history.length > 50) history.length = 50;
    writeHistory(history);
    renderHistory();
  }

  function renderHistory() {
    var history = readHistory();
    elHistory.innerHTML = "";
    history.forEach(function (h) {
      var li = document.createElement("li");
      var m = document.createElement("span");
      m.className = "h-method";
      m.textContent = h.method;
      var u = document.createElement("span");
      u.className = "h-url";
      u.textContent = h.url;
      u.title = h.url;
      li.appendChild(m);
      li.appendChild(u);
      li.addEventListener("click", function () {
        elMethod.value = h.method;
        elUrl.value = h.url;
      });
      elHistory.appendChild(li);
    });
  }

  elClearHistory.addEventListener("click", function () {
    writeHistory([]);
    renderHistory();
  });

  // ---- 草稿保存 / 恢复 ----
  function saveDraft() {
    try {
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({
          method: elMethod.value,
          url: elUrl.value,
          bodyType: elBodyType.value,
          rawBody: elRawBody.value,
          params: state.params,
          headers: state.headers,
          body: state.body,
          sslVerify: elSslVerify.checked,
        })
      );
    } catch (e) {
      /* ignore */
    }
  }

  function restoreDraft() {
    var draft;
    try {
      draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    } catch (e) {
      draft = null;
    }
    if (!draft) return;
    elMethod.value = draft.method || "GET";
    elUrl.value = draft.url || "";
    elBodyType.value = draft.bodyType || "json";
    elRawBody.value = draft.rawBody || "";
    elSslVerify.checked = draft.sslVerify !== false;
    state.params = draft.params || [];
    state.headers = draft.headers || [];
    state.body = draft.body || [];
  }

  function initDefaults() {
    if (state.headers.length === 0) {
      state.headers = [{ enabled: true, key: "Content-Type", value: "application/json" }];
    }
  }

  function bindAutoSave() {
    [elMethod, elUrl, elRawBody, elSslVerify].forEach(function (el) {
      el.addEventListener("change", saveDraft);
      el.addEventListener("input", saveDraft);
    });
  }

  function applyTheme() {
    if (window.ztools && typeof window.ztools.isDarkColors === "function") {
      try {
        document.body.classList.toggle("dark", !!window.ztools.isDarkColors());
      } catch (e) {
        /* ignore */
      }
    }
    if (window.ztools && typeof window.ztools.onThemeChange === "function") {
      window.ztools.onThemeChange(function (info) {
        document.body.classList.toggle("dark", !!(info && info.isDark));
      });
    }
  }

  restoreDraft();
  renderRows();
  initDefaults();
  renderHistory();
  bindAutoSave();
  applyTheme();
})();
