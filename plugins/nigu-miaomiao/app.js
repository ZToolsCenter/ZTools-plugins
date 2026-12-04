(function () {
  "use strict";

  var ztools = window.ztools || window.utools || null;
  var api = window.stockMiao || null;

  var INDEX_KEYS = ["sh000001", "sz399001", "sz399006"];

  var STORAGE_KEYS = {
    watchlist: "nigu-miaomiao.watchlist",
    settings: "nigu-miaomiao.settings",
  };

  var DEFAULT_WATCHLIST = [
    { key: "sh000001", market: "sh", code: "000001", name: "上证指数", type: "ZS" },
    { key: "sz399001", market: "sz", code: "399001", name: "深证成指", type: "ZS" },
    { key: "sz399006", market: "sz", code: "399006", name: "创业板指", type: "ZS" },
    { key: "sh600519", market: "sh", code: "600519", name: "贵州茅台", type: "GP" },
    { key: "sz300750", market: "sz", code: "300750", name: "宁德时代", type: "GP" },
    { key: "usAAPL", market: "us", code: "AAPL", name: "苹果", type: "GP" },
  ];

  var DEFAULT_SETTINGS = {
    refresh: 10,
    color: "cn",
  };

  var REFRESH_OPTIONS = [0, 3, 5, 10, 30, 60];

  var state = {
    watchlist: [],
    settings: { refresh: DEFAULT_SETTINGS.refresh, color: DEFAULT_SETTINGS.color },
    quotes: {},
    active: "",
    minute: null,
    minuteAt: 0,
    minuteLoading: false,
    searchResults: [],
    suggestItems: [],
    searchIndex: -1,
    searchSeq: 0,
    searchTimer: null,
    loading: false,
    pendingRefresh: false,
    error: "",
    updatedAt: 0,
    timer: null,
    toastTimer: null,
    resizeTimer: null,
  };

  /* ------------------------------------------------------------------ */
  /* 工具函数                                                            */
  /* ------------------------------------------------------------------ */

  function $(id) {
    return document.getElementById(id);
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function errorText(error) {
    return String((error && error.message) || error || "未知错误");
  }

  function pad2(value) {
    return String(value).padStart(2, "0");
  }

  function clockOf(timestamp) {
    var date = new Date(timestamp);
    return pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds());
  }

  function isIndexKey(key) {
    return INDEX_KEYS.indexOf(key) >= 0;
  }

  function findWatch(key) {
    for (var i = 0; i < state.watchlist.length; i += 1) {
      if (state.watchlist[i].key === key) return state.watchlist[i];
    }
    return null;
  }

  function cleanUsCode(raw) {
    var suffix = {
      N: 1, OQ: 1, PS: 1, AM: 1, PK: 1, OB: 1, TS: 1, TO: 1, K: 1,
      US: 1, NYQ: 1, NYS: 1, ASE: 1, PCX: 1, BATS: 1, OTC: 1,
    };
    var parts = String(raw == null ? "" : raw).trim().toUpperCase().split(".");
    while (parts.length > 1 && suffix[parts[parts.length - 1]]) parts.pop();
    return parts.join(".");
  }

  function parseInput(text) {
    var value = String(text == null ? "" : text).trim();
    if (!value) return null;

    if (/^\d{6}$/.test(value)) {
      var first = value.charAt(0);
      var market = first === "6" || first === "9" || first === "5" ? "sh" : first === "4" || first === "8" ? "bj" : "sz";
      return { key: market + value, market: market, code: value, name: value, type: "" };
    }

    if (/^\d{5}$/.test(value)) {
      return { key: "hk" + value, market: "hk", code: value, name: value, type: "" };
    }

    if (/^[A-Za-z][A-Za-z.\-]{0,9}$/.test(value)) {
      var symbol = cleanUsCode(value);
      if (!symbol) return null;
      return { key: "us" + symbol, market: "us", code: symbol, name: symbol, type: "" };
    }

    return null;
  }

  /* ------------------------------------------------------------------ */
  /* 存储                                                                */
  /* ------------------------------------------------------------------ */

  function getStorage() {
    if (
      ztools &&
      ztools.dbStorage &&
      typeof ztools.dbStorage.getItem === "function" &&
      typeof ztools.dbStorage.setItem === "function"
    ) {
      return ztools.dbStorage;
    }
    return {
      getItem: function (key) {
        try {
          var raw = localStorage.getItem(key);
          return raw ? JSON.parse(raw) : null;
        } catch (error) {
          return null;
        }
      },
      setItem: function (key, value) {
        try {
          localStorage.setItem(key, JSON.stringify(value));
        } catch (error) {
          /* ignore */
        }
      },
    };
  }

  function normalizeWatchlist(input) {
    if (!Array.isArray(input)) return null;

    var output = [];
    var seen = new Set();

    input.forEach(function (item) {
      if (!item || typeof item !== "object") return;
      var key = String(item.key || "");
      if (!/^(sh|sz|bj)\d{6}$/.test(key) && !/^hk\d{4,5}$/.test(key) && !/^us[A-Z0-9][A-Z0-9.\-]*$/.test(key)) return;
      if (seen.has(key)) return;
      seen.add(key);
      output.push({
        key: key,
        market: key.slice(0, 2),
        code: String(item.code || key.slice(2)).toUpperCase(),
        name: String(item.name || "").trim() || key.slice(2).toUpperCase(),
        type: String(item.type || ""),
      });
    });

    return output.length ? output : null;
  }

  function normalizeSettings(input) {
    var source = input && typeof input === "object" ? input : {};
    var refresh = Number(source.refresh);
    if (REFRESH_OPTIONS.indexOf(refresh) < 0) refresh = DEFAULT_SETTINGS.refresh;
    return {
      refresh: refresh,
      color: source.color === "intl" ? "intl" : "cn",
    };
  }

  function loadState() {
    var store = getStorage();
    var list = null;
    var settings = null;

    try {
      list = store.getItem(STORAGE_KEYS.watchlist);
    } catch (error) {
      list = null;
    }
    try {
      settings = store.getItem(STORAGE_KEYS.settings);
    } catch (error) {
      settings = null;
    }

    state.watchlist = normalizeWatchlist(list) || DEFAULT_WATCHLIST.map(function (item) {
      return { key: item.key, market: item.market, code: item.code, name: item.name, type: item.type };
    });
    state.settings = normalizeSettings(settings);
    state.active = state.watchlist[0] ? state.watchlist[0].key : "";
  }

  function saveWatchlist() {
    try {
      getStorage().setItem(STORAGE_KEYS.watchlist, state.watchlist);
    } catch (error) {
      /* ignore */
    }
  }

  function saveSettings() {
    try {
      getStorage().setItem(STORAGE_KEYS.settings, state.settings);
    } catch (error) {
      /* ignore */
    }
  }

  /* ------------------------------------------------------------------ */
  /* 格式化                                                              */
  /* ------------------------------------------------------------------ */

  function currencySymbol(currency) {
    return currency === "USD" ? "$" : currency === "HKD" ? "HK$" : "¥";
  }

  function fmtCompact(value) {
    var number = Number(value) || 0;
    var abs = Math.abs(number);
    if (abs >= 1e12) return (number / 1e12).toFixed(2) + "万亿";
    if (abs >= 1e8) return (number / 1e8).toFixed(2) + "亿";
    if (abs >= 1e4) return (number / 1e4).toFixed(2) + "万";
    return number.toFixed(0);
  }

  function priceDigits(quote) {
    if (!quote) return 2;
    if (quote.market === "hk") return 3;
    if (quote.market === "us") return Math.abs(quote.price) < 1 ? 4 : 2;
    return 2;
  }

  function fmtPrice(value, quote) {
    var number = Number(value);
    if (!Number.isFinite(number)) return "--";
    return number.toFixed(priceDigits(quote));
  }

  function fmtSigned(value, digits) {
    var number = Number(value) || 0;
    return (number > 0 ? "+" : "") + number.toFixed(digits);
  }

  function trendClass(value) {
    var number = Number(value) || 0;
    return number > 0 ? "up" : number < 0 ? "down" : "flat";
  }

  function marketLabel(entry) {
    if (!entry) return "";
    var type = String(entry.type || "").toUpperCase();
    if (type === "ZS" || isIndexKey(entry.key)) return "指数";
    if (type === "ETF") return "ETF";
    if (type === "LOF") return "LOF";
    var map = { sh: "沪A", sz: "深A", bj: "北交所", hk: "港股", us: "美股" };
    return map[entry.market] || String(entry.market || "").toUpperCase();
  }

  function displayCodeOf(entry) {
    if (!entry) return "";
    return String(entry.code || entry.key.slice(2)).toUpperCase();
  }

  function sessionFor(market) {
    var timeZone = market === "us" ? "America/New_York" : "Asia/Shanghai";
    var parts;
    try {
      parts = new Intl.DateTimeFormat("en-US", {
        timeZone: timeZone,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(new Date());
    } catch (error) {
      return "";
    }

    var map = {};
    parts.forEach(function (part) {
      map[part.type] = part.value;
    });

    if (map.weekday === "Sat" || map.weekday === "Sun") return "休市";

    var minutes = Number(map.hour) * 60 + Number(map.minute);
    if (!Number.isFinite(minutes)) return "";

    if (market === "us") {
      if (minutes >= 570 && minutes < 960) return "交易中";
      if (minutes >= 240 && minutes < 570) return "盘前";
      if (minutes >= 960 && minutes < 1200) return "盘后";
      return "休市";
    }

    if (market === "hk") {
      if ((minutes >= 570 && minutes < 720) || (minutes >= 780 && minutes < 960)) return "交易中";
      if (minutes >= 720 && minutes < 780) return "午间休市";
      return "休市";
    }

    if ((minutes >= 570 && minutes < 690) || (minutes >= 780 && minutes < 900)) return "交易中";
    if (minutes >= 690 && minutes < 780) return "午间休市";
    return "休市";
  }

  /* ------------------------------------------------------------------ */
  /* 提示                                                                */
  /* ------------------------------------------------------------------ */

  function toast(message) {
    var element = $("toast");
    if (!element) return;
    element.textContent = message;
    element.classList.add("show");
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      element.classList.remove("show");
    }, 1500);
  }

  function setError(message) {
    state.error = message || "";
    var element = $("error");
    if (!element) return;
    if (!message) {
      element.classList.add("hidden");
      element.textContent = "";
      return;
    }
    element.textContent = message;
    element.classList.remove("hidden");
  }

  function setRefreshSpinning(spinning) {
    var button = $("refresh");
    if (!button) return;
    button.classList.toggle("spin", !!spinning);
  }

  function updateStatus() {
    var element = $("status");
    if (!element) return;
    var text = state.updatedAt ? "更新于 " + clockOf(state.updatedAt) : "等待行情…";
    text += state.settings.refresh > 0 ? " · 每 " + state.settings.refresh + " 秒刷新" : " · 自动刷新已关闭";
    element.textContent = text;
  }

  function updateCount() {
    var element = $("watch-count");
    if (element) element.textContent = state.watchlist.length + " 只";
    var empty = $("empty");
    if (empty) empty.classList.toggle("hidden", state.watchlist.length > 0);
  }

  /* ------------------------------------------------------------------ */
  /* 数据刷新                                                            */
  /* ------------------------------------------------------------------ */

  function syncNames() {
    var changed = false;
    state.watchlist.forEach(function (entry) {
      var quote = state.quotes[entry.key];
      if (quote && quote.name && quote.name !== entry.name) {
        entry.name = quote.name;
        changed = true;
      }
    });
    if (changed) saveWatchlist();
  }

  async function refreshQuotes() {
    if (!api) return;
    if (state.loading) {
      state.pendingRefresh = true;
      return;
    }
    state.loading = true;
    setRefreshSpinning(true);

    try {
      var keys = INDEX_KEYS.slice();
      state.watchlist.forEach(function (entry) {
        if (keys.indexOf(entry.key) < 0) keys.push(entry.key);
      });

      var result = await api.quotes(keys);
      if (!result || !result.ok || !result.data) throw new Error("行情数据为空");

      state.quotes = result.data;
      state.updatedAt = result.at || Date.now();
      setError("");
      syncNames();
      renderIndices();
      renderWatchlist();
      renderDetail();
    } catch (error) {
      setError("行情获取失败：" + errorText(error));
    } finally {
      state.loading = false;
      setRefreshSpinning(false);
      updateStatus();
      if (state.pendingRefresh) {
        state.pendingRefresh = false;
        refreshQuotes();
      }
    }
  }

  async function loadMinute(key, force) {
    if (!api || !key) return;
    if (!force && state.minute && state.minute.key === key && Date.now() - state.minuteAt < 15000) return;
    if (state.minuteLoading && state.minute && state.minute.key === key && !force) return;

    state.minuteLoading = true;
    if (state.active === key) renderDetail();

    try {
      var result = await api.minute(key);
      if (state.active !== key) return;
      state.minute = result;
      state.minuteAt = Date.now();
    } catch (error) {
      if (state.active !== key) return;
      state.minute = { key: key, points: [], error: errorText(error) };
      state.minuteAt = Date.now();
    } finally {
      state.minuteLoading = false;
      if (state.active === key) renderDetail();
    }
  }

  function refreshAll(silent) {
    if (!silent) setError("");
    refreshQuotes();
    if (state.active) loadMinute(state.active, false);
  }

  /* ------------------------------------------------------------------ */
  /* 渲染：指数 / 自选                                                    */
  /* ------------------------------------------------------------------ */

  function renderIndices() {
    var container = $("indices");
    if (!container) return;

    container.innerHTML = INDEX_KEYS.map(function (key) {
      var quote = state.quotes[key];
      var entry = { key: key, market: key.slice(0, 2), code: key.slice(2), name: "指数", type: "ZS" };
      var name = (quote && quote.name) || (key === "sh000001" ? "上证指数" : key === "sz399001" ? "深证成指" : "创业板指");
      var cls = quote ? trendClass(quote.pct) : "flat";
      var price = quote ? fmtPrice(quote.price, quote) : "--";
      var pct = quote ? fmtSigned(quote.pct, 2) + "%" : "--";
      var active = state.active === key ? " active" : "";
      return (
        '<button class="index-chip' + active + '" type="button" data-key="' + esc(key) + '">' +
        '<span class="idx-name">' + esc(name) + "</span>" +
        '<span class="idx-price ' + cls + '">' + price + "</span>" +
        '<span class="idx-pct ' + cls + '">' + pct + "</span>" +
        "</button>"
      );
    }).join("");
  }

  function renderWatchlist() {
    var container = $("watchlist");
    if (!container) return;

    container.innerHTML = state.watchlist.map(function (entry) {
      var quote = state.quotes[entry.key];
      var cls = quote ? trendClass(quote.pct) : "flat";
      var price = quote ? fmtPrice(quote.price, quote) : "--";
      var pct = quote ? fmtSigned(quote.pct, 2) + "%" : "--";
      var change = quote ? fmtSigned(quote.change, priceDigits(quote)) : "--";
      var name = (quote && quote.name) || entry.name;
      var active = state.active === entry.key ? " active" : "";

      return (
        '<div class="watch-row' + active + '" data-key="' + esc(entry.key) + '" role="listitem" tabindex="0">' +
        '<div class="w-names">' +
        '<span class="w-name">' + esc(name) + "</span>" +
        '<span class="w-code">' + esc(displayCodeOf(entry)) + "</span>" +
        "</div>" +
        '<span class="w-price ' + cls + '">' + price + "</span>" +
        '<span class="w-pct ' + cls + '">' + pct + "</span>" +
        '<span class="w-change ' + cls + '">' + change + "</span>" +
        '<button class="w-remove" type="button" data-remove="' + esc(entry.key) + '" title="移除自选">✕</button>' +
        "</div>"
      );
    }).join("");

    updateCount();
  }

  /* ------------------------------------------------------------------ */
  /* 渲染：详情                                                          */
  /* ------------------------------------------------------------------ */

  function renderDetail() {
    var container = $("detail");
    if (!container) return;

    if (!state.active) {
      container.innerHTML = '<div class="detail-empty">输入代码或名称，添加第一只自选股</div>';
      return;
    }

    var quote = state.quotes[state.active];
    var entry = findWatch(state.active) || {
      key: state.active,
      market: state.active.slice(0, 2),
      code: state.active.slice(2),
      name: state.active.slice(2),
      type: isIndexKey(state.active) ? "ZS" : "",
    };

    if (!quote) {
      container.innerHTML =
        '<div class="detail-head">' +
        '<div class="d-title"><h2>' + esc(entry.name) + "</h2>" +
        '<span class="tag">' + esc(marketLabel(entry)) + "</span>" +
        '<span class="d-code">' + esc(displayCodeOf(entry)) + "</span></div>" +
        "</div>" +
        '<div class="chart-note" style="position:static;height:190px">正在获取行情…</div>';
      return;
    }

    var cls = trendClass(quote.pct);
    var inWatch = !!findWatch(quote.key);
    var watchIndex = state.watchlist.indexOf(findWatch(quote.key));
    var minute = state.minute && state.minute.key === quote.key ? state.minute : null;
    var points = minute && minute.points ? minute.points : [];

    var note = "";
    if (state.minuteLoading && !points.length) note = "分时加载中…";
    else if (!points.length) note = minute && minute.error ? "分时数据暂不可用" : "分时数据暂不可用";
    else if (points.length < 2) note = "分时数据不足";

    var timeText = quote.date ? quote.date.slice(5) + " " + quote.clock : quote.clock;
    var session = quote.suspended ? "停牌" : sessionFor(quote.market);

    var stats = [
      ["今开", quote.open ? fmtPrice(quote.open, quote) : "--"],
      ["昨收", quote.prevClose ? fmtPrice(quote.prevClose, quote) : "--"],
      ["最高", quote.high ? fmtPrice(quote.high, quote) : "--"],
      ["最低", quote.low ? fmtPrice(quote.low, quote) : "--"],
      ["成交量", quote.volume ? fmtCompact(quote.volume) + quote.volumeUnit : "--"],
      ["成交额", quote.amount ? currencySymbol(quote.currency) + fmtCompact(quote.amount) : "--"],
      ["换手率", quote.turnover ? quote.turnover.toFixed(2) + "%" : "--"],
      ["振幅", quote.amplitude ? quote.amplitude.toFixed(2) + "%" : "--"],
      ["市盈率", quote.pe > 0 ? quote.pe.toFixed(2) : "--"],
      ["市净率", quote.pb > 0 ? quote.pb.toFixed(2) : "--"],
      ["流通市值", quote.capFloat ? currencySymbol(quote.currency) + fmtCompact(quote.capFloat) : "--"],
      ["总市值", quote.capTotal ? currencySymbol(quote.currency) + fmtCompact(quote.capTotal) : "--"],
    ];

    var html = "";
    html += '<div class="detail-head">';
    html += '<div class="d-title">';
    html += "<h2>" + esc(quote.name || entry.name) + "</h2>";
    html += '<span class="tag">' + esc(marketLabel(entry)) + "</span>";
    html += '<span class="d-code">' + esc(quote.code) + "</span>";
    html += "</div>";
    html += '<div class="d-time">' + esc(timeText) + (session ? " · " + esc(session) : "") + "</div>";
    html += "</div>";

    html += '<div class="d-price-row">';
    html += '<span class="d-price ' + cls + '">' + fmtPrice(quote.price, quote) + "</span>";
    html += '<span class="d-change ' + cls + '">' + fmtSigned(quote.change, priceDigits(quote)) + "</span>";
    html += '<span class="d-pct ' + cls + '">' + fmtSigned(quote.pct, 2) + "%</span>";
    html += '<span class="d-cur">' + esc(quote.currency) + "</span>";
    html += "</div>";

    html += '<div class="chart-wrap"><canvas id="chart" aria-label="分时走势"></canvas>';
    if (note) html += '<div class="chart-note">' + esc(note) + "</div>";
    html += "</div>";

    html += '<dl class="stats">';
    stats.forEach(function (pair) {
      html += '<div class="stat"><dt>' + esc(pair[0]) + "</dt><dd>" + esc(pair[1]) + "</dd></div>";
    });
    html += "</dl>";

    html += '<div class="d-actions">';
    html += '<button class="btn" type="button" data-act="copy">复制代码</button>';
    html += '<button class="btn" type="button" data-act="open">腾讯行情</button>';
    if (inWatch && watchIndex > 0) {
      html += '<button class="btn" type="button" data-act="top">置顶</button>';
    }
    if (!inWatch) {
      html += '<button class="btn primary" type="button" data-act="add">加入自选</button>';
    } else {
      html += '<button class="btn danger" type="button" data-act="remove">移除自选</button>';
    }
    html += "</div>";

    container.innerHTML = html;
    drawChart();
  }

  /* ------------------------------------------------------------------ */
  /* 分时图                                                              */
  /* ------------------------------------------------------------------ */

  function colorToRgba(color, alpha) {
    var value = String(color || "").trim();
    if (value.charAt(0) === "#") {
      var hex = value.slice(1);
      if (hex.length === 3) {
        hex = hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
      }
      var number = parseInt(hex, 16);
      if (Number.isFinite(number)) {
        return "rgba(" + ((number >> 16) & 255) + "," + ((number >> 8) & 255) + "," + (number & 255) + "," + alpha + ")";
      }
    }
    if (/^rgb/i.test(value)) {
      return value.replace(/^rgba?\(([^)]+)\)$/i, function (_, inner) {
        var parts = inner.split(",");
        return "rgba(" + String(parts[0]).trim() + "," + String(parts[1]).trim() + "," + String(parts[2]).trim() + "," + alpha + ")";
      });
    }
    return value;
  }

  function drawChart() {
    var canvas = $("chart");
    if (!canvas || !canvas.parentElement) return;

    var quote = state.quotes[state.active];
    var minute = state.minute && state.minute.key === state.active ? state.minute : null;
    var points = minute && minute.points ? minute.points : [];

    var wrap = canvas.parentElement;
    var width = Math.max(180, wrap.clientWidth);
    var height = Math.max(120, wrap.clientHeight || 170);
    var ratio = window.devicePixelRatio || 1;

    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";

    var ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (!quote || points.length < 2) return;

    var styles = getComputedStyle(document.body);
    var colorUp = (styles.getPropertyValue("--up") || "#e0454a").trim();
    var colorDown = (styles.getPropertyValue("--down") || "#17955a").trim();
    var colorMuted = (styles.getPropertyValue("--muted") || "#888888").trim();
    var colorBorder = (styles.getPropertyValue("--border") || "rgba(0,0,0,0.1)").trim();

    var padLeft = 10;
    var padRight = 54;
    var padTop = 12;
    var padBottom = 18;
    var chartWidth = width - padLeft - padRight;
    var chartHeight = height - padTop - padBottom;

    var prevClose = quote.prevClose > 0 ? quote.prevClose : points[0].p;
    var min = Infinity;
    var max = -Infinity;

    points.forEach(function (point) {
      if (point.p < min) min = point.p;
      if (point.p > max) max = point.p;
    });
    min = Math.min(min, prevClose);
    max = Math.max(max, prevClose);
    if (!(max > min)) max = min + Math.abs(min) * 0.01 + 0.01;

    var span = max - min;
    min -= span * 0.08;
    max += span * 0.08;

    function posX(index) {
      return padLeft + (chartWidth * index) / (points.length - 1);
    }
    function posY(price) {
      return padTop + chartHeight - ((price - min) / (max - min)) * chartHeight;
    }

    ctx.strokeStyle = colorBorder;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    for (var line = 0; line <= 4; line += 1) {
      var gridY = padTop + (chartHeight * line) / 4;
      ctx.beginPath();
      ctx.moveTo(padLeft, gridY);
      ctx.lineTo(padLeft + chartWidth, gridY);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    if (prevClose > 0) {
      var baseY = posY(prevClose);
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = colorMuted;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padLeft, baseY);
      ctx.lineTo(padLeft + chartWidth, baseY);
      ctx.stroke();
      ctx.restore();
    }

    var lastPoint = points[points.length - 1];
    var rising = lastPoint.p >= prevClose;
    var lineColor = rising ? colorUp : colorDown;

    var gradient = ctx.createLinearGradient(0, padTop, 0, padTop + chartHeight);
    gradient.addColorStop(0, colorToRgba(lineColor, 0.2));
    gradient.addColorStop(1, colorToRgba(lineColor, 0.01));

    ctx.beginPath();
    ctx.moveTo(posX(0), posY(points[0].p));
    for (var i = 1; i < points.length; i += 1) {
      ctx.lineTo(posX(i), posY(points[i].p));
    }
    ctx.lineTo(posX(points.length - 1), padTop + chartHeight);
    ctx.lineTo(posX(0), padTop + chartHeight);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(posX(0), posY(points[0].p));
    for (var j = 1; j < points.length; j += 1) {
      ctx.lineTo(posX(j), posY(points[j].p));
    }
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1.6;
    ctx.lineJoin = "round";
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(posX(points.length - 1), posY(lastPoint.p), 2.6, 0, Math.PI * 2);
    ctx.fillStyle = lineColor;
    ctx.fill();

    ctx.fillStyle = colorMuted;
    ctx.font = '10px -apple-system, "Segoe UI", "PingFang SC", sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    [max, (max + min) / 2, min].forEach(function (value) {
      ctx.fillText(value.toFixed(priceDigits(quote)), padLeft + chartWidth + 6, posY(value));
    });

    ctx.textBaseline = "top";
    var ticks = [0, Math.floor((points.length - 1) / 3), Math.floor(((points.length - 1) * 2) / 3), points.length - 1];
    ticks.forEach(function (index, order) {
      var align = order === 0 ? "left" : order === ticks.length - 1 ? "right" : "center";
      ctx.textAlign = align;
      ctx.fillText(points[index].t, posX(index), padTop + chartHeight + 4);
    });
  }

  /* ------------------------------------------------------------------ */
  /* 搜索建议                                                            */
  /* ------------------------------------------------------------------ */

  function renderSuggest(query) {
    var box = $("suggest");
    var clearButton = $("search-clear");
    if (!box) return;

    if (clearButton) clearButton.classList.toggle("hidden", !query);

    var results = state.searchResults;
    var direct = parseInput(query);

    if (!query) {
      box.classList.add("hidden");
      box.innerHTML = "";
      state.suggestItems = [];
      state.searchIndex = -1;
      return;
    }

    if (!api) {
      box.classList.remove("hidden");
      box.innerHTML = '<div class="sg-hint">未检测到行情模块，请在 ZTools 中打开本插件</div>';
      return;
    }

    var items = [];
    results.forEach(function (item) {
      items.push({ direct: false, item: item });
    });
    if (direct && !results.some(function (item) { return item.key === direct.key; })) {
      items.push({ direct: true, item: direct });
    }

    state.suggestItems = items;
    if (!items.length) {
      state.searchIndex = -1;
      box.classList.remove("hidden");
      box.innerHTML = '<div class="sg-hint">没有找到匹配的证券，试试 6 位代码或英文简称</div>';
      return;
    }

    if (state.searchIndex < 0 || state.searchIndex >= items.length) state.searchIndex = 0;

    box.innerHTML = items.map(function (entry, index) {
      var item = entry.item;
      var active = index === state.searchIndex ? " active" : "";
      var name = entry.direct ? "添加 " + item.code : item.name;
      var code = entry.direct ? marketLabel(item) : String(item.code).toUpperCase() + " · " + marketLabel(item);
      var type = entry.direct ? "" : item.typeLabel || "";
      return (
        '<div class="sg-row' + active + '" data-index="' + index + '" role="option">' +
        '<span class="sg-name">' + esc(name) + "</span>" +
        '<span class="sg-code">' + esc(code) + "</span>" +
        (type ? '<span class="sg-type">' + esc(type) + "</span>" : "") +
        "</div>"
      );
    }).join("");

    box.classList.remove("hidden");
  }

  function onSearchInput() {
    var input = $("search");
    if (!input) return;
    var query = input.value.trim();
    var seq = ++state.searchSeq;

    if (state.searchTimer) clearTimeout(state.searchTimer);
    if (!query) {
      state.searchResults = [];
      renderSuggest("");
      return;
    }

    renderSuggest(query);

    if (!api) return;

    state.searchTimer = setTimeout(async function () {
      try {
        var result = await api.search(query, 8);
        if (seq !== state.searchSeq) return;
        state.searchResults = result && result.data ? result.data : [];
        state.searchIndex = state.searchResults.length || parseInput(query) ? 0 : -1;
        renderSuggest($("search") ? $("search").value.trim() : query);
      } catch (error) {
        if (seq !== state.searchSeq) return;
        state.searchResults = [];
        renderSuggest($("search") ? $("search").value.trim() : query);
      }
    }, 220);
  }

  async function addStock(item) {
    if (!item || !item.key) return;

    var exists = findWatch(item.key);
    if (!exists) {
      state.watchlist.push({
        key: item.key,
        market: item.market,
        code: String(item.code || item.key.slice(2)).toUpperCase(),
        name: item.name || item.code || item.key.slice(2),
        type: item.type || "",
      });
      saveWatchlist();
      toast("已加入自选：" + (item.name || item.code));
    }

    state.active = item.key;
    state.minute = null;
    state.minuteAt = 0;

    var input = $("search");
    if (input) {
      input.value = "";
      input.blur();
    }
    state.searchResults = [];
    state.searchSeq += 1;
    renderSuggest("");

    renderAll();
    await refreshQuotes();
    loadMinute(item.key, true);
  }

  function removeStock(key) {
    var entry = findWatch(key);
    if (!entry) return;

    state.watchlist = state.watchlist.filter(function (item) {
      return item.key !== key;
    });
    saveWatchlist();

    if (state.active === key) {
      state.active = state.watchlist[0] ? state.watchlist[0].key : "";
      state.minute = null;
      state.minuteAt = 0;
    }

    renderAll();
    toast("已移除：" + entry.name);
    if (state.active) loadMinute(state.active, true);
  }

  function moveTop(key) {
    var index = -1;
    for (var i = 0; i < state.watchlist.length; i += 1) {
      if (state.watchlist[i].key === key) {
        index = i;
        break;
      }
    }
    if (index <= 0) return;
    var entry = state.watchlist.splice(index, 1)[0];
    state.watchlist.unshift(entry);
    saveWatchlist();
    renderAll();
    toast("已置顶");
  }

  function selectKey(key) {
    if (!key) return;
    if (state.active === key) return;
    state.active = key;
    state.minute = null;
    state.minuteAt = 0;
    renderIndices();
    renderWatchlist();
    renderDetail();
    loadMinute(key, true);
  }

  function copyActiveCode() {
    var quote = state.quotes[state.active];
    var entry = findWatch(state.active);
    var code = quote ? quote.code : entry ? displayCodeOf(entry) : "";
    if (!code) return;
    var copied = false;

    try {
      if (ztools && typeof ztools.copyText === "function") copied = !!ztools.copyText(code);
    } catch (error) {
      copied = false;
    }

    if (copied) {
      toast("已复制：" + code);
      return;
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(function () {
        toast("已复制：" + code);
      }).catch(function () {
        toast("复制失败");
      });
    } else {
      toast("复制失败");
    }
  }

  function openActiveQuote() {
    if (!state.active) return;
    var url = "https://gu.qq.com/" + encodeURIComponent(state.active);
    try {
      if (ztools && typeof ztools.shellOpenExternal === "function") {
        ztools.shellOpenExternal(url);
        return;
      }
    } catch (error) {
      /* ignore */
    }
    window.open(url, "_blank");
  }

  /* ------------------------------------------------------------------ */
  /* 事件绑定                                                            */
  /* ------------------------------------------------------------------ */

  function bindEvents() {
    var searchInput = $("search");
    if (searchInput) {
      searchInput.addEventListener("input", onSearchInput);
      searchInput.addEventListener("keydown", function (event) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          if (!state.suggestItems.length) return;
          event.preventDefault();
          var delta = event.key === "ArrowDown" ? 1 : -1;
          state.searchIndex = (state.searchIndex + delta + state.suggestItems.length) % state.suggestItems.length;
          renderSuggest(searchInput.value.trim());
          return;
        }

        if (event.key === "Enter") {
          event.preventDefault();
          var chosen = state.suggestItems[state.searchIndex];
          if (!chosen) chosen = state.suggestItems[0];
          if (chosen) {
            addStock(chosen.item);
            return;
          }
          var direct = parseInput(searchInput.value);
          if (direct) addStock(direct);
          return;
        }

        if (event.key === "Escape") {
          searchInput.value = "";
          state.searchResults = [];
          state.searchSeq += 1;
          renderSuggest("");
          searchInput.blur();
        }
      });
    }

    var clearButton = $("search-clear");
    if (clearButton) {
      clearButton.addEventListener("click", function () {
        var input = $("search");
        if (input) {
          input.value = "";
          input.focus();
        }
        state.searchResults = [];
        state.searchSeq += 1;
        renderSuggest("");
      });
    }

    var suggest = $("suggest");
    if (suggest) {
      suggest.addEventListener("mousedown", function (event) {
        var row = event.target.closest ? event.target.closest(".sg-row") : null;
        if (!row) return;
        event.preventDefault();
        var index = Number(row.getAttribute("data-index"));
        var chosen = state.suggestItems[index];
        if (chosen) addStock(chosen.item);
      });
      suggest.addEventListener("mouseover", function (event) {
        var row = event.target.closest ? event.target.closest(".sg-row") : null;
        if (!row) return;
        var index = Number(row.getAttribute("data-index"));
        if (Number.isFinite(index) && index !== state.searchIndex) {
          state.searchIndex = index;
          renderSuggest($("search") ? $("search").value.trim() : "");
        }
      });
    }

    document.addEventListener("mousedown", function (event) {
      var wrap = $("search-wrap");
      if (wrap && !wrap.contains(event.target)) renderSuggest("");
    });

    document.addEventListener("keydown", function (event) {
      if ((event.metaKey || event.ctrlKey) && String(event.key).toLowerCase() === "k") {
        event.preventDefault();
        var input = $("search");
        if (input) input.focus();
      }
    });

    var indices = $("indices");
    if (indices) {
      indices.addEventListener("click", function (event) {
        var chip = event.target.closest ? event.target.closest(".index-chip") : null;
        if (chip) selectKey(chip.getAttribute("data-key"));
      });
    }

    var list = $("watchlist");
    if (list) {
      list.addEventListener("click", function (event) {
        var removeButton = event.target.closest ? event.target.closest("[data-remove]") : null;
        if (removeButton) {
          event.stopPropagation();
          removeStock(removeButton.getAttribute("data-remove"));
          return;
        }
        var row = event.target.closest ? event.target.closest(".watch-row") : null;
        if (row) selectKey(row.getAttribute("data-key"));
      });

      list.addEventListener("keydown", function (event) {
        if (event.key !== "Enter" && event.key !== " ") return;
        var row = event.target.closest ? event.target.closest(".watch-row") : null;
        if (!row) return;
        event.preventDefault();
        selectKey(row.getAttribute("data-key"));
      });
    }

    var detail = $("detail");
    if (detail) {
      detail.addEventListener("click", function (event) {
        var button = event.target.closest ? event.target.closest("[data-act]") : null;
        if (!button) return;
        var action = button.getAttribute("data-act");

        if (action === "copy") copyActiveCode();
        else if (action === "open") openActiveQuote();
        else if (action === "top") moveTop(state.active);
        else if (action === "remove") removeStock(state.active);
        else if (action === "add") {
          var quote = state.quotes[state.active];
          var entry = findWatch(state.active);
          var item = quote
            ? { key: quote.key, market: quote.market, code: quote.code, name: quote.name, type: entry ? entry.type : "" }
            : entry;
          if (item) addStock(item);
        }
      });
    }

    var refreshButton = $("refresh");
    if (refreshButton) {
      refreshButton.addEventListener("click", function () {
        refreshAll(false);
      });
    }

    var refreshRate = $("refresh-rate");
    if (refreshRate) {
      refreshRate.addEventListener("change", function () {
        state.settings.refresh = Number(refreshRate.value) || 0;
        saveSettings();
        restartTimer();
        updateStatus();
        toast(state.settings.refresh > 0 ? "每 " + state.settings.refresh + " 秒刷新" : "已关闭自动刷新");
      });
    }

    var colorButton = $("color-mode");
    if (colorButton) {
      colorButton.addEventListener("click", function () {
        state.settings.color = state.settings.color === "cn" ? "intl" : "cn";
        saveSettings();
        applyColorMode();
        renderAll();
        toast(state.settings.color === "cn" ? "红涨绿跌" : "绿涨红跌");
      });
    }

    window.addEventListener("resize", function () {
      if (state.resizeTimer) clearTimeout(state.resizeTimer);
      state.resizeTimer = setTimeout(drawChart, 120);
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) refreshAll(true);
    });
  }

  /* ------------------------------------------------------------------ */
  /* 设置 / 生命周期                                                      */
  /* ------------------------------------------------------------------ */

  function applyColorMode() {
    document.body.setAttribute("data-color", state.settings.color);
    var button = $("color-mode");
    if (button) button.textContent = state.settings.color === "cn" ? "红涨绿跌" : "绿涨红跌";
    var select = $("refresh-rate");
    if (select) select.value = String(state.settings.refresh);
  }

  function restartTimer() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    if (state.settings.refresh > 0) {
      state.timer = setInterval(function () {
        if (!document.hidden) refreshAll(true);
      }, state.settings.refresh * 1000);
    }
  }

  function stopTimer() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  function renderAll() {
    renderIndices();
    renderWatchlist();
    renderDetail();
    updateStatus();
  }

  function handleEnter(action) {
    if (!action) return;
    var payload = action.payload;
    var text = "";

    if (typeof payload === "string") text = payload;
    else if (payload && typeof payload === "object") {
      text = payload.code || payload.text || payload.data || "";
    }

    text = String(text == null ? "" : text).trim();
    if (!text) return;

    var direct = parseInput(text);
    if (direct) {
      addStock(direct);
      return;
    }

    if (!api) return;
    api.search(text, 1).then(function (result) {
      if (result && result.data && result.data[0]) addStock(result.data[0]);
    }).catch(function () {
      /* ignore */
    });
  }

  function init() {
    loadState();
    applyColorMode();
    bindEvents();
    renderAll();

    if (ztools) {
      try {
        if (typeof ztools.setExpendHeight === "function") ztools.setExpendHeight(640);
      } catch (error) {
        /* ignore */
      }

      try {
        if (typeof ztools.onPluginEnter === "function") {
          ztools.onPluginEnter(function (action) {
            handleEnter(action);
            refreshAll(true);
            restartTimer();
          });
        }
        if (typeof ztools.onPluginOut === "function") {
          ztools.onPluginOut(function () {
            stopTimer();
          });
        }
      } catch (error) {
        /* ignore */
      }
    }

    if (!api) {
      setError("未检测到行情模块（preload.js）。请在 ZTools 中打开本插件，而不是直接用浏览器打开。");
      updateStatus();
      return;
    }

    refreshAll(false);
    restartTimer();
  }

  init();
})();