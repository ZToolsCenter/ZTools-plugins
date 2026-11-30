/**
 * 内置网页工具：网页搜索（DuckDuckGo 优先、Bing 回退）与网页正文读取。
 */

const MAX_WEB_RESULTS = 10;
const MAX_WEB_READ = 30000;

/**
 * 将搜索页面中的基础 HTML 实体和标签转换为纯文本。
 * @param {unknown} value 原始 HTML 片段。
 * @returns {string} 规范化后的纯文本。
 */
function decodeHtmlText(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 从 DuckDuckGo 或 Bing HTML 中提取有限数量的搜索结果。
 * @param {string} html 搜索结果页面 HTML。
 * @param {number} limit 最大结果数量。
 * @param {'duckduckgo'|'bing'} source 搜索来源。
 * @returns {Array<{title: string, link: string, snippet: string}>} 搜索结果列表。
 */
function parseSearchResults(html, limit, source) {
  const results = [];
  if (source === "duckduckgo") {
    const titles = [
      ...String(html).matchAll(
        /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
      ),
    ];
    const snippets = [
      ...String(html).matchAll(
        /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/g,
      ),
    ];
    for (
      let index = 0;
      index < titles.length && results.length < limit;
      index += 1
    ) {
      let link = titles[index][1];
      try {
        const parsed = new URL(link, "https://html.duckduckgo.com");
        link = parsed.searchParams.get("uddg") || link;
      } catch {
        /* 重定向地址解析失败时保留原始链接。 */
      }
      const title = decodeHtmlText(titles[index][2]);
      link = decodeHtmlText(link);
      if (title && /^https?:\/\//i.test(link))
        results.push({
          title,
          link,
          snippet: decodeHtmlText(snippets[index]?.[1] || ""),
        });
    }
  } else {
    const blocks = [
      ...String(html).matchAll(
        /<li[^>]*class="[^"]*b_algo[^"]*"[^>]*>([\s\S]*?)<\/li>/gi,
      ),
    ];
    for (const match of blocks) {
      if (results.length >= limit) break;
      const block = match[1] || "";
      const titleMatch = block.match(
        /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i,
      );
      if (!titleMatch || !/^https?:\/\//i.test(titleMatch[1])) continue;
      const snippetMatch = block.match(
        /<(?:p|div|span)[^>]*class="[^"]*(?:b_caption|b_snippet|b_lineclamp)[^"]*"[^>]*>([\s\S]*?)<\/(?:p|div|span)>/i,
      );
      results.push({
        title: decodeHtmlText(titleMatch[2]),
        link: decodeHtmlText(titleMatch[1]),
        snippet: decodeHtmlText(snippetMatch?.[1] || ""),
      });
    }
  }
  return results.filter((item) => item.title && item.link);
}

/**
 * 发起带超时和浏览器请求头的网页请求。
 * @param {string} url 请求地址。
 * @param {Record<string, unknown>} options 请求方法、正文、语言和超时设置。
 * @returns {Promise<Response>} 网络响应。
 * @throws {Error} 网络失败或请求超时时抛出。
 */
async function fetchWebText(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    Math.min(Math.max(Number(options.timeout) || 30000, 5000), 60000),
  );
  try {
    return await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/122 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        "Accept-Language": options.acceptLanguage || "zh-CN,zh;q=0.9,en;q=0.8",
        ...(options.method === "POST"
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : {}),
      },
      redirect: "follow",
      method: options.method || "GET",
      body: options.body,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 搜索网页，并在 DuckDuckGo 失败或无结果时回退到 Bing。
 * @param {Record<string, unknown>} args 搜索词、数量和语言参数。
 * @returns {Promise<Record<string, unknown>>} 搜索结果与失败信息。
 * @throws {Error} 搜索词为空或超过长度限制时抛出。
 */
async function webSearch(args = {}) {
  const query = String(args.query || "").trim();
  if (!query || query.length > 500) throw new Error("搜索关键词为空或过长");
  const limit = Math.min(Math.max(Number(args.count) || 5, 1), MAX_WEB_RESULTS);
  const language = String(args.language || "zh-CN").toLowerCase();
  const isEnglish = language.includes("en") || language.includes("us");
  const isJapanese = language.includes("jp") || language.includes("ja");
  const acceptLanguage = isEnglish
    ? "en-US,en;q=0.9"
    : isJapanese
      ? "ja-JP,ja;q=0.9,en;q=0.8"
      : "zh-CN,zh;q=0.9,en;q=0.8";
  const ddgRegion = isEnglish
    ? "us-en"
    : isJapanese
      ? "jp-jp"
      : language === "all" || language === "world"
        ? "wt-wt"
        : "cn-zh";
  let results = [];
  let ddgError = "";
  // 优先使用轻量 DuckDuckGo HTML 接口，避免依赖额外搜索密钥。
  try {
    const response = await fetchWebText("https://html.duckduckgo.com/html/", {
      acceptLanguage,
      timeout: 30000,
      method: "POST",
      body: new URLSearchParams({ q: query, b: "", kl: ddgRegion }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const html = await response.text();
    results = parseSearchResults(html, limit, "duckduckgo");
  } catch (event) {
    ddgError = event.message || String(event);
  }
  // 主搜索源失败或无结果时回退到 Bing，保证工具仍可给出明确结果。
  if (!results.length) {
    try {
      const market = isEnglish ? "en-US" : isJapanese ? "ja-JP" : "zh-CN";
      const response = await fetchWebText(
        `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=${encodeURIComponent(market)}&mkt=${encodeURIComponent(market)}`,
        { acceptLanguage, timeout: 30000 },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      results = parseSearchResults(await response.text(), limit, "bing");
    } catch (event) {
      return {
        query,
        results: [],
        message:
          "Web search request failed. Please check your network or proxy settings.",
        error: ddgError,
        fallbackError: event.message || String(event),
      };
    }
  }
  return {
    query,
    region: ddgRegion,
    results,
    message: results.length ? undefined : "No results found.",
  };
}

/**
 * 读取网页正文并按偏移量返回有界文本片段。
 * @param {Record<string, unknown>} args URL、偏移量和读取长度。
 * @returns {Promise<string>} 清理后的网页文本或错误说明。
 * @throws {Error} URL 无效或协议不受支持时抛出。
 */
async function webFetch(args = {}) {
  const url = String(args.url || "").trim();
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("URL 无效，必须是完整的 http:// 或 https:// 地址");
  }
  if (!["http:", "https:"].includes(parsed.protocol))
    throw new Error("只支持 http:// 或 https:// 网页地址");
  const offset = Math.max(0, Number(args.offset) || 0);
  const length = Math.min(
    Math.max(Number(args.length) || MAX_WEB_READ, 1000),
    MAX_WEB_READ,
  );
  const response = await fetchWebText(parsed.href, { timeout: 45000 });
  if (response.status === 403 || response.status === 521)
    return `Failed to fetch page (Anti-bot protection ${response.status}).`;
  if (!response.ok)
    return `Failed to fetch page. Status: ${response.status} ${response.statusText}`;
  const contentType = response.headers.get("content-type") || "";
  const raw = await response.text();
  let fullText;
  if (contentType.includes("application/json")) {
    try {
      fullText = JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      fullText = raw;
    }
  } else {
    const title = decodeHtmlText(
      raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "",
    );
    const body = raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<nav[\s\S]*?<\/nav>/gi, " ");
    const text = decodeHtmlText(body);
    fullText = `URL: ${parsed.href}\n\n${title ? `# ${title}\n\n` : ""}---\n\n${text}`;
  }
  const chunk = fullText.slice(offset, offset + length);
  const nextOffset = offset + chunk.length;
  if (nextOffset < fullText.length)
    return `${chunk}\n\n--- [SYSTEM NOTE: CONTENT TRUNCATED] ---\nTotal characters: ${fullText.length}. Call builtin_web_fetch with offset=${nextOffset} to read more.`;
  return offset > 0
    ? `${chunk}\n\n--- [SYSTEM NOTE: END OF PAGE REACHED] ---`
    : chunk;
}

module.exports = {
  MAX_WEB_RESULTS,
  MAX_WEB_READ,
  decodeHtmlText,
  parseSearchResults,
  fetchWebText,
  webSearch,
  webFetch,
};
