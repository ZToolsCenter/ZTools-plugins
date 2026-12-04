"use strict";

/**
 * 拟股喵喵 · preload
 *
 * 该文件运行在 ZTools 的 preload（Node.js）环境，负责抓取行情数据。
 * 通过 window.stockMiao 暴露给渲染层，避免浏览器 CORS 限制。
 *
 * 数据来源：腾讯行情公开接口
 *  - 批量报价 https://qt.gtimg.cn/q=sh600519,sz000001,...
 *  - 代码搜索 https://smartbox.gtimg.cn/s3/?q=...
 *  - 分时数据 https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=...
 */

const https = require("https");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const MAX_BODY = 2 * 1024 * 1024;
const QUOTE_TTL = 2000;
const MINUTE_TTL = 8000;

const gbkDecoder = (() => {
  try {
    return new TextDecoder("gbk");
  } catch (error) {
    return null;
  }
})();

const quoteCache = new Map();
const minuteCache = new Map();

/* ------------------------------------------------------------------ */
/* 网络请求                                                            */
/* ------------------------------------------------------------------ */

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function request(url, options) {
  const opts = options || {};
  const headers = {
    "User-Agent": UA,
    Accept: "*/*",
  };
  if (opts.referer) headers.Referer = opts.referer;

  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: headers, timeout: opts.timeout || 8000 }, (res) => {
      const status = res.statusCode || 0;

      if (status >= 300 && status < 400 && res.headers.location && (opts.redirects || 0) < 2) {
        res.resume();
        let next;
        try {
          next = new URL(res.headers.location, url).toString();
        } catch (error) {
          reject(new Error("行情接口重定向地址无效"));
          return;
        }
        resolve(request(next, Object.assign({}, opts, { redirects: (opts.redirects || 0) + 1 })));
        return;
      }

      if (status !== 200) {
        res.resume();
        reject(new Error("行情接口返回 HTTP " + status));
        return;
      }

      const chunks = [];
      let size = 0;

      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          req.destroy(new Error("行情数据过大，已中止"));
          return;
        }
        chunks.push(chunk);
      });

      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    });

    req.on("timeout", () => req.destroy(new Error("请求超时")));
    req.on("error", reject);
  });
}

function decodeText(buffer) {
  if (gbkDecoder) {
    try {
      return gbkDecoder.decode(buffer);
    } catch (error) {
      /* 退回 ASCII 解析，数字行情仍然可用 */
    }
  }
  return buffer.toString("latin1");
}

function friendlyError(error) {
  const message = String((error && error.message) || error || "未知错误");
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) return "网络不可用或域名解析失败";
  if (/ETIMEDOUT|timeout|超时/i.test(message)) return "请求超时，请稍后重试";
  if (/ECONNRESET|socket hang up|ECONNREFUSED/i.test(message)) return "行情服务器连接失败，请稍后重试";
  return message;
}

async function fetchText(url, options) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const buffer = await request(url, options);
      return decodeText(buffer);
    } catch (error) {
      lastError = error;
      if (attempt < 2) await delay(220 + attempt * 260);
    }
  }
  throw new Error(friendlyError(lastError));
}

/* ------------------------------------------------------------------ */
/* 代码规范化                                                          */
/* ------------------------------------------------------------------ */

const US_EXCHANGE_SUFFIX = new Set([
  "N",
  "OQ",
  "PS",
  "AM",
  "PK",
  "OB",
  "TS",
  "TO",
  "K",
  "US",
  "NYQ",
  "NYS",
  "ASE",
  "PCX",
  "BATS",
  "OTC",
]);

function cleanUsCode(raw) {
  const parts = String(raw == null ? "" : raw)
    .trim()
    .toUpperCase()
    .split(".");
  while (parts.length > 1 && US_EXCHANGE_SUFFIX.has(parts[parts.length - 1])) {
    parts.pop();
  }
  return parts.join(".");
}

function normalizeKey(market, rawCode) {
  const m = String(market || "").toLowerCase();
  if (!/^(sh|sz|bj|hk|us)$/.test(m)) return "";
  if (m === "us") {
    const code = cleanUsCode(rawCode);
    return code ? "us" + code : "";
  }
  const code = String(rawCode == null ? "" : rawCode).trim();
  return code ? m + code : "";
}

function isValidKey(key) {
  const value = String(key || "");
  if (/^(sh|sz|bj)\d{6}$/.test(value)) return true;
  if (/^hk\d{4,5}$/.test(value)) return true;
  if (/^us[A-Z0-9][A-Z0-9.\-]*$/.test(value)) return true;
  return false;
}

function displayCode(market, rawCode) {
  if (market === "us") return cleanUsCode(rawCode);
  return String(rawCode == null ? "" : rawCode).trim().toUpperCase();
}

/* ------------------------------------------------------------------ */
/* 搜索                                                                */
/* ------------------------------------------------------------------ */

function decodeEscapes(text) {
  return String(text)
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

const TYPE_LABELS = {
  GP: "股票",
  ZS: "指数",
  ETF: "ETF",
  LOF: "LOF",
  QZ: "权证",
  KJ: "基金",
  JJ: "基金",
};

function typeLabel(type) {
  const raw = String(type || "").toUpperCase();
  if (TYPE_LABELS[raw]) return TYPE_LABELS[raw];
  if (raw.indexOf("GP") === 0) return "股票";
  return raw || "证券";
}

/* ------------------------------------------------------------------ */
/* 报价解析                                                            */
/* ------------------------------------------------------------------ */

function splitQuoteTime(raw) {
  const value = String(raw || "").trim();
  if (!value) return { date: "", clock: "" };

  let match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(value);
  if (match) {
    return {
      date: match[1] + "-" + match[2] + "-" + match[3],
      clock: match[4] + ":" + match[5] + ":" + match[6],
    };
  }

  match = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (match) {
    const pad = (n) => String(n).padStart(2, "0");
    return {
      date: match[1] + "-" + pad(match[2]) + "-" + pad(match[3]),
      clock: pad(match[4]) + ":" + match[5] + ":" + (match[6] || "00"),
    };
  }

  return { date: "", clock: value };
}

function parseQuoteFields(payload, key) {
  const parts = String(payload).split("~");
  if (parts.length < 35) return null;

  const market = key.slice(0, 2);
  const isA = market === "sh" || market === "sz" || market === "bj";

  const num = (index) => {
    const value = Number(parts[index]);
    return Number.isFinite(value) ? value : 0;
  };
  const text = (index) => String(parts[index] == null ? "" : parts[index]).trim();

  const price = num(3);
  const prevClose = num(4);
  const hasChange = text(31) !== "";
  const hasPct = text(32) !== "";

  const time = splitQuoteTime(text(30));

  return {
    key: key,
    market: market,
    code: displayCode(market, text(2) || key.slice(2)),
    name: text(1),
    price: price,
    prevClose: prevClose,
    open: num(5),
    high: num(33),
    low: num(34),
    change: hasChange ? num(31) : price - prevClose,
    pct: hasPct ? num(32) : prevClose ? ((price - prevClose) / prevClose) * 100 : 0,
    volume: num(6),
    amount: isA ? num(37) * 10000 : num(37),
    turnover: isA ? num(38) : 0,
    pe: num(39),
    pb: isA ? num(46) : num(47),
    amplitude: num(43),
    capFloat: num(44) * 1e8,
    capTotal: num(45) * 1e8,
    volumeUnit: isA ? "手" : "股",
    currency: market === "us" ? "USD" : market === "hk" ? "HKD" : "CNY",
    date: time.date,
    clock: time.clock,
    rawTime: text(30),
    suspended: price <= 0 && prevClose > 0,
  };
}

function parseQuoteText(text, requestedKeys) {
  const output = {};
  const wanted = new Map();
  requestedKeys.forEach((key) => wanted.set(key.toUpperCase(), key));

  const pattern = /v_([A-Za-z0-9_.\-]+)="([^"]*)"/g;
  let match = pattern.exec(text);

  while (match) {
    const key = wanted.get(match[1].toUpperCase());
    if (key) {
      const parsed = parseQuoteFields(match[2], key);
      if (parsed) output[key] = parsed;
    }
    match = pattern.exec(text);
  }

  return output;
}

/* ------------------------------------------------------------------ */
/* 对外 API                                                            */
/* ------------------------------------------------------------------ */

async function quotes(keys) {
  const input = Array.isArray(keys) ? keys : [];
  const unique = [];
  const seen = new Set();

  input.forEach((key) => {
    const value = String(key || "");
    if (!isValidKey(value) || seen.has(value)) return;
    seen.add(value);
    unique.push(value);
  });

  const list = unique.slice(0, 80);
  if (!list.length) return { ok: true, data: {}, at: Date.now() };

  const now = Date.now();
  const data = {};
  const need = [];

  list.forEach((key) => {
    const cached = quoteCache.get(key);
    if (cached && now - cached.at < QUOTE_TTL) {
      data[key] = cached.data;
    } else {
      need.push(key);
    }
  });

  if (need.length) {
    const text = await fetchText("https://qt.gtimg.cn/q=" + need.join(","), {
      referer: "https://gu.qq.com/",
    });
    const parsed = parseQuoteText(text, need);

    need.forEach((key) => {
      if (parsed[key]) {
        quoteCache.set(key, { at: now, data: parsed[key] });
        data[key] = parsed[key];
      }
    });
  }

  return { ok: true, data: data, at: now };
}

async function search(keyword, limit) {
  const query = String(keyword == null ? "" : keyword).trim();
  if (!query) return { ok: true, data: [] };

  const url = "https://smartbox.gtimg.cn/s3/?q=" + encodeURIComponent(query) + "&t=all";
  const text = await fetchText(url, { referer: "https://gu.qq.com/" });

  const matched = /v_hint="([^"]*)"/.exec(text);
  if (!matched || !matched[1]) return { ok: true, data: [] };

  const rows = decodeEscapes(matched[1]).split("^");
  const max = Math.max(1, Math.min(Number(limit) || 8, 20));
  const data = [];
  const seen = new Set();

  for (let index = 0; index < rows.length; index += 1) {
    const fields = rows[index].split("~");
    if (fields.length < 5) continue;

    const market = String(fields[0] || "").toLowerCase();
    if (!/^(sh|sz|bj|hk|us)$/.test(market)) continue;

    const key = normalizeKey(market, fields[1]);
    if (!key || seen.has(key)) continue;

    const type = String(fields[4] || "").toUpperCase();
    if (type && !/^(GP|ZS|ETF|LOF|QZ|KJ)/.test(type)) continue;

    seen.add(key);
    data.push({
      key: key,
      market: market,
      code: displayCode(market, fields[1]),
      name: String(fields[2] || "").trim() || displayCode(market, fields[1]),
      pinyin: String(fields[3] || "").trim(),
      type: type,
      typeLabel: typeLabel(type),
    });

    if (data.length >= max) break;
  }

  return { ok: true, data: data };
}

async function minute(key) {
  const value = String(key || "");
  if (!isValidKey(value)) throw new Error("无效的证券代码");

  const cached = minuteCache.get(value);
  if (cached && Date.now() - cached.at < MINUTE_TTL) return cached.data;

  const url =
    "https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=" + encodeURIComponent(value);
  const text = await fetchText(url, { referer: "https://gu.qq.com/" });

  let json;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error("分时数据解析失败");
  }

  const payload = (json && json.data) || {};
  const entry = payload[value] || payload[Object.keys(payload)[0]] || {};
  const node = entry.data || {};
  const rows = Array.isArray(node.data) ? node.data : [];
  const points = [];

  rows.forEach((row) => {
    const line = String(row == null ? "" : row).trim();
    if (!line) return;

    const fields = line.split(/\s+/);
    if (fields.length < 2) return;

    const rawTime = fields[0];
    const price = Number(fields[1]);
    if (!/^\d{3,4}$/.test(rawTime) || !Number.isFinite(price) || price <= 0) return;

    const clock =
      rawTime.length === 4
        ? rawTime.slice(0, 2) + ":" + rawTime.slice(2)
        : "0" + rawTime.slice(0, 1) + ":" + rawTime.slice(1);

    points.push({ t: clock, p: price });
  });

  const result = {
    ok: true,
    key: value,
    date: String(node.date || ""),
    points: points,
    at: Date.now(),
  };

  minuteCache.set(value, { at: result.at, data: result });
  return result;
}

window.stockMiao = Object.freeze({
  version: "1.0.0",
  quotes: quotes,
  search: search,
  minute: minute,
});