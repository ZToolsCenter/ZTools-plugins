// ZTools 插件 preload 脚本（CommonJS，请勿压缩 / 混淆）
// 通过 Node.js 原生 http/https 模块发送 HTTP 请求，绕开渲染进程的跨域限制。
const http = require("http");
const https = require("https");
const { URL } = require("url");

const REDIRECT_CODES = [301, 302, 303, 307, 308];
const MAX_REDIRECTS = 5;

function pick(obj, keys) {
  const out = {};
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null && obj[key] !== "") {
      out[key] = String(obj[key]);
    }
  }
  return out;
}

function rawRequest(urlString, options, redirectsLeft) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let target;
    try {
      target = new URL(urlString);
    } catch (err) {
      resolve({ error: "URL 格式不正确：" + err.message });
      return;
    }

    if (target.protocol !== "http:" && target.protocol !== "https:") {
      resolve({ error: "仅支持 http / https 协议" });
      return;
    }

    const lib = target.protocol === "https:" ? https : http;
    const method = String(options.method || "GET").toUpperCase();
    const headers = options.headers || {};
    const body = options.body || null;

    const requestOptions = {
      method: method,
      headers: headers,
      timeout: Number(options.timeout || 30000),
    };

    if (lib === https) {
      // sslVerify 为 false 时允许自签名证书，便于调试内部环境
      requestOptions.rejectUnauthorized = options.sslVerify !== false;
    }

    const req = lib.request(target, requestOptions, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        const status = res.statusCode || 0;
        const location = res.headers && res.headers.location;

        if (REDIRECT_CODES.indexOf(status) !== -1 && location && redirectsLeft > 0) {
          let nextUrl;
          try {
            nextUrl = new URL(location, target).toString();
          } catch (err) {
            resolve({ error: "重定向地址无效：" + err.message });
            return;
          }

          let nextMethod = method;
          let nextBody = body;
          // 浏览器习惯：301/302/303 转为 GET，并丢弃请求体
          if (status === 303 || ((status === 301 || status === 302) && method !== "GET" && method !== "HEAD")) {
            nextMethod = "GET";
            nextBody = null;
          }

          resolve(
            rawRequest(nextUrl, {
              method: nextMethod,
              headers: headers,
              body: nextBody,
              timeout: options.timeout,
              sslVerify: options.sslVerify,
            }, redirectsLeft - 1)
          );
          return;
        }

        resolve({
          ok: true,
          status: status,
          statusText: res.statusMessage || "",
          headers: res.headers || {},
          text: buf.toString("utf8"),
          base64: buf.toString("base64"),
          size: buf.length,
          time: Date.now() - startedAt,
          redirected: redirectsLeft < MAX_REDIRECTS,
        });
      });
    });

    req.on("timeout", () => {
      req.destroy(new Error("请求超时（" + (options.timeout || 30000) + "ms）"));
    });
    req.on("error", (err) => {
      resolve({ error: err.message });
    });

    if (body) {
      req.write(body);
    }
    req.end();
  });
}

function buildBody(payload) {
  const type = payload.bodyType || "none";

  if (type === "json") {
    const text = String(payload.body || "");
    return { body: Buffer.from(text, "utf8"), headers: { "content-type": "application/json; charset=utf-8" } };
  }

  if (type === "text") {
    const text = String(payload.body || "");
    return { body: Buffer.from(text, "utf8"), headers: { "content-type": "text/plain; charset=utf-8" } };
  }

  if (type === "xml") {
    const text = String(payload.body || "");
    return { body: Buffer.from(text, "utf8"), headers: { "content-type": "application/xml; charset=utf-8" } };
  }

  if (type === "form") {
    const fields = Array.isArray(payload.body) ? payload.body : [];
    const text = fields
      .map((f) => encodeURIComponent(String(f.key)) + "=" + encodeURIComponent(String(f.value == null ? "" : f.value)))
      .join("&");
    return {
      body: Buffer.from(text, "utf8"),
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    };
  }

  if (type === "multipart") {
    const fields = Array.isArray(payload.body) ? payload.body : [];
    const boundary = "----ZToolsApiDebug" + Date.now().toString(16);
    const parts = [];
    for (const f of fields) {
      const name = String(f.key == null ? "" : f.key);
      const value = String(f.value == null ? "" : f.value);
      parts.push(
        Buffer.from(
          "--" + boundary + "\r\n" +
            "Content-Disposition: form-data; name=\"" + name + "\"\r\n\r\n" +
            value + "\r\n",
          "utf8"
        )
      );
    }
    parts.push(Buffer.from("--" + boundary + "--\r\n", "utf8"));
    return {
      body: Buffer.concat(parts),
      headers: { "content-type": "multipart/form-data; boundary=" + boundary },
    };
  }

  return { body: null, headers: {} };
}

window.apidebug = {
  async send(payload) {
    const built = buildBody(payload || {});
    const headers = Object.assign({}, built.headers, payload.headers || {});
    return rawRequest(String(payload.url || ""), {
      method: payload.method || "GET",
      headers: headers,
      body: built.body,
      timeout: payload.timeout,
      sslVerify: payload.sslVerify,
    }, MAX_REDIRECTS);
  },
};
