(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.QuickUrlParser = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_INPUT_LENGTH = 2048;

  var LOCAL_WEB_EXTS = new Set([
    '.html',
    '.htm',
    '.xhtml',
    '.mhtml',
    '.mht',
    '.shtml',
    '.svg',
    '.pdf',
    '.xml'
  ]);

  var BROWSER_INTERNAL_SCHEMES = new Set([
    'chrome',
    'edge',
    'brave',
    'vivaldi',
    'arc',
    'opera',
    'firefox'
  ]);

  var UNSAFE_OR_NON_BROWSER_SCHEMES = new Set([
    'javascript',
    'vbscript',
    'data',
    'mailto',
    'tel',
    'sms',
    'blob'
  ]);

  var LAN_TLDS = new Set([
    'local',
    'lan',
    'internal',
    'home',
    'test',
    'corp',
    'intranet',
    'arpa',
    'localhost'
  ]);

  var PUBLIC_TLDS = new Set([
    'com', 'cn', 'net', 'org', 'io', 'ai', 'app', 'dev', 'co', 'me', 'tv', 'cc',
    'info', 'biz', 'xyz', 'top', 'vip', 'site', 'online', 'store', 'tech', 'cloud',
    'pro', 'shop', 'club', 'fun', 'work', 'life', 'wiki', 'blog', 'design', 'studio',
    'space', 'link', 'live', 'page', 'tools', 'run', 'gg', 'fm', 'im', 'to', 'ly',
    'so', 'is', 'it', 'de', 'uk', 'jp', 'kr', 'hk', 'tw', 'sg', 'au', 'ca', 'fr',
    'nl', 'ru', 'in', 'br', 'eu', 'us', 'edu', 'gov', 'mil', 'int', 'name', 'mobi',
    'asia', 'wang', 'xin', 'ren', 'red', 'kim', 'ltd', 'group', 'team', 'zone',
    'center', 'plus', 'today', 'world', 'email', 'chat', 'social', 'video', 'music',
    'games', 'news', 'media', 'art', 'ink', 'icu', 'fit', 'win', 'pub', 'cab',
    'cafe', 'city', 'cool', 'gold', 'guru', 'help', 'host', 'land', 'love', 'menu',
    'moe', 'network', 'one', 'pet', 'pics', 'pink', 'press', 'rest', 'rocks', 'sale',
    'show', 'solutions', 'support', 'systems', 'tips', 'town', 'trade', 'wtf',
    '中国', '公司', '网络', '我爱你', '商店', '网店'
  ]);

  var CODE_OR_FILE_EXTS = new Set([
    'js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'jsx', 'tsx', 'py', 'rb', 'go', 'rs',
    'sh', 'ps1', 'bat', 'cmd', 'md', 'markdown', 'txt', 'json', 'yaml', 'yml',
    'toml', 'ini', 'cfg', 'conf', 'env', 'xml', 'html', 'htm', 'xhtml', 'mhtml',
    'mht', 'shtml', 'css', 'scss', 'sass', 'less', 'vue', 'svelte', 'php', 'java',
    'c', 'cpp', 'ccx', 'h', 'hpp', 'cs', 'sql', 'log', 'zip', 'rar', '7z', 'tar',
    'gz', 'exe', 'msi', 'dll', 'so', 'dylib', 'png', 'jpg', 'jpeg', 'gif', 'webp',
    'ico', 'svg', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'
  ]);

  var MULTI_PART_PUBLIC_SUFFIXES = new Set([
    'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk',
    'co.jp', 'ne.jp', 'or.jp', 'ac.jp',
    'com.hk', 'org.hk', 'com.tw', 'org.tw',
    'com.au', 'net.au', 'org.au', 'com.sg', 'co.kr'
  ]);

  var BLOCKED_SYSTEM_DIRS = new Set([
    'users', 'desktop', 'documents', 'downloads', 'appdata', 'local', 'roaming',
    'windows', 'program files', 'program files (x86)', 'programdata',
    'home', 'volumes', 'var', 'tmp', 'temp', 'opt', 'usr', 'etc', 'library', 'applications'
  ]);

  var GENERIC_BUILD_SUBDIRS = new Set([
    'dist', 'build', 'public', 'out', 'www', 'web', 'site', 'html', 'pages', 'page',
    'src', 'static', 'assets', 'output', 'release', 'preview', 'docs', 'views',
    'templates', 'wwwroot', 'htdocs'
  ]);

  var GENERIC_PAGE_STEMS = new Set([
    'index', 'default', 'home', 'main', 'page', 'app', 'start'
  ]);

  var BLOCKED_STANDALONE_TOKENS = new Set([
    'http', 'https', 'http:', 'https:', 'http://', 'https://',
    'file', 'file:', 'file://', 'file:///',
    'ftp', 'ftp:', 'ftp://',
    'www', 'www.',
    'html', 'htm', 'xhtml', 'mhtml', 'mht', 'shtml', 'svg', 'pdf', 'xml',
    'index', 'index.html', 'default', 'home', 'main',
    'com', 'cn', 'net', 'org', 'gov', 'edu', 'io', 'ai', 'app', 'dev',
    'co', 'uk', 'hk', 'tw', 'jp', 'xyz', 'top', 'vip'
  ]);

  function getDefaultHomeDir(options) {
    if (options && typeof options.homedir === 'string' && options.homedir) {
      return options.homedir;
    }
    try {
      if (typeof process !== 'undefined' && process && process.env) {
        return process.env.USERPROFILE || process.env.HOME || '';
      }
    } catch (e) {}
    return '';
  }

  function stripOuterWrappers(raw) {
    var s = raw.trim();
    if (
      (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
      (s.startsWith("'") && s.endsWith("'") && s.length >= 2) ||
      (s.startsWith('<') && s.endsWith('>') && s.length >= 2) ||
      (s.startsWith('“') && s.endsWith('”') && s.length >= 2) ||
      (s.startsWith('‘') && s.endsWith('’') && s.length >= 2)
    ) {
      return s.slice(1, -1).trim();
    }
    return s;
  }

  function normalizeFullWidthPunctuation(input) {
    var s = input;
    // Normalize explicit scheme colons like https：//, view-source：https：//, file：///
    s = s.replace(/^(https?|ftp|file|chrome|edge|brave|vivaldi|arc|opera|firefox|about|view-source)：/i, function (_, sch) {
      return sch + ':';
    });
    s = s.replace(/^view-source:(https?)：\/\//i, 'view-source:$1://');

    // Normalize drive letter fullwidth colon and slash: F：\ or F：/
    s = s.replace(/^([a-zA-Z])：([\\/＼／])/, '$1:$2');

    // Normalize fullwidth slashes when input starts like a path or explicit scheme
    if (/^(?:[a-zA-Z]+:|\/\/|[a-zA-Z]:|\\\\|~|\/)/.test(s)) {
      s = s.replace(/／/g, '/').replace(/＼/g, '\\');
    }

    // Normalize fullwidth dots inside dotted IPv4 like 192。168。1。1 or 192。168。1。1：8080
    s = s.replace(/^(\d{1,3})[。.](\d{1,3})[。.](\d{1,3})[。.](\d{1,3})((?:[:：]\d{1,5})?(?:[/?#].*)?)$/, function (_, a, b, c, d, tail) {
      return a + '.' + b + '.' + c + '.' + d + tail.replace(/^：/, ':');
    });

    // Normalize fullwidth port colon at host boundary (e.g. localhost：3000, example.com：8080)
    s = s.replace(/^(\[[^\]]+\]|[a-zA-Z0-9\u4e00-\u9fff.。-]+)：(\d{1,5})(?=$|[/?#])/, '$1:$2');
    s = s.replace(/^：(\d{1,5})(?=$|[/?#])/, ':$1');

    // Normalize fullwidth dots in domain-like host before first / ? # : when no spaces exist
    if (s.indexOf(' ') === -1 && /^[^\s/?#:]+。[^\s/?#:]+/.test(s)) {
      var m = s.match(/^([^/?#:]+)(.*)$/);
      if (m && /[a-zA-Z0-9]/.test(m[1])) {
        s = m[1].replace(/。/g, '.') + m[2];
      }
    }

    return s;
  }

  function isValidPort(portStr) {
    if (!/^\d{1,5}$/.test(portStr)) return false;
    var n = Number(portStr);
    return n >= 1 && n <= 65535;
  }

  function parseIpv4(host) {
    var m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    var parts = [m[1], m[2], m[3], m[4]];
    var nums = [];
    for (var i = 0; i < 4; i++) {
      if (parts[i].length > 1 && parts[i][0] === '0') return null;
      var val = Number(parts[i]);
      if (val < 0 || val > 255) return null;
      nums.push(val);
    }
    return nums;
  }

  function isPrivateOrSpecialIpv4(nums) {
    if (!nums) return false;
    var a = nums[0];
    var b = nums[1];
    if (a === 127) return true;
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 0 && b === 0 && nums[2] === 0 && nums[3] === 0) return true;
    return false;
  }

  function isLoopbackHost(host) {
    var lower = String(host || '').toLowerCase();
    if (lower === 'localhost' || lower.endsWith('.localhost')) return true;
    if (lower === '::1' || lower === '[::1]' || lower === '0.0.0.0') return true;
    var ip4 = parseIpv4(lower);
    if (ip4 && ip4[0] === 127) return true;
    return false;
  }

  function isValidIpv6Bracketed(str) {
    if (!str.startsWith('[') || !str.endsWith(']')) return false;
    var inner = str.slice(1, -1);
    if (!inner || inner.indexOf(':') === -1) return false;
    return /^[0-9a-fA-F:]+(%[a-zA-Z0-9_.-]+)?$/.test(inner);
  }

  function isValidDomainLabel(label) {
    if (!label || label.length > 63) return false;
    if (label.startsWith('-') || label.endsWith('-')) return false;
    if (/[\s@\\/?#:]/.test(label)) return false;
    return /^[a-zA-Z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af-]+$/.test(label);
  }

  function hasValidPublicTld(tld) {
    var lower = tld.toLowerCase();
    if (PUBLIC_TLDS.has(lower)) return true;
    if (/^xn--[a-z0-9]{2,}$/.test(lower)) return true;
    return false;
  }

  function hasValidLanTld(tld) {
    return LAN_TLDS.has(tld.toLowerCase());
  }

  function getExtensionLower(filePath) {
    var slashIdx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    var base = slashIdx >= 0 ? filePath.slice(slashIdx + 1) : filePath;
    var dotIdx = base.lastIndexOf('.');
    if (dotIdx <= 0) return '';
    return base.slice(dotIdx).toLowerCase();
  }

  function splitPathQueryHash(rawPath) {
    var qIdx = rawPath.indexOf('?');
    var hIdx = rawPath.indexOf('#');
    var cut = -1;
    if (qIdx !== -1 && hIdx !== -1) cut = Math.min(qIdx, hIdx);
    else if (qIdx !== -1) cut = qIdx;
    else if (hIdx !== -1) cut = hIdx;

    if (cut === -1) {
      return { pathPart: rawPath, search: '', hash: '' };
    }
    var pathPart = rawPath.slice(0, cut);
    var tail = rawPath.slice(cut);
    var hashPos = tail.indexOf('#');
    if (hashPos === -1) {
      return { pathPart: pathPart, search: tail, hash: '' };
    }
    return {
      pathPart: pathPart,
      search: tail.slice(0, hashPos),
      hash: tail.slice(hashPos)
    };
  }

  function encodePathSegments(segments) {
    return segments
      .map(function (seg) {
        if (!seg) return '';
        try {
          return encodeURIComponent(decodeURIComponent(seg));
        } catch (e) {
          return encodeURIComponent(seg);
        }
      })
      .join('/');
  }

  function decodeSegmentSafe(seg) {
    try {
      return decodeURIComponent(seg);
    } catch (e) {
      return seg;
    }
  }

  function normalizeLocalPathToFileUrl(localPath, search, hash) {
    var suffix = (search || '') + (hash || '');
    var normalized = String(localPath || '').trim();

    // UNC path: \\server\share\dir\file.html -> file://server/share/dir/file.html
    if (/^\\\\[^\\/]+[\\/][^\\/]+/.test(normalized)) {
      var uncTrimmed = normalized.slice(2).replace(/\\/g, '/');
      var uncParts = uncTrimmed.split('/').filter(Boolean);
      var server = uncParts.shift();
      return 'file://' + server + '/' + encodePathSegments(uncParts) + suffix;
    }

    // Windows drive path: F:\a\b.html or F:/a/b.html -> file:///F:/a/b.html
    if (/^[a-zA-Z]:[\\/]/.test(normalized)) {
      var drive = normalized[0].toUpperCase();
      var rest = normalized.slice(2).replace(/\\/g, '/');
      var parts = rest.split('/').filter(function (p) {
        return p.length > 0;
      });
      return 'file:///' + drive + ':/' + encodePathSegments(parts) + suffix;
    }

    // POSIX absolute path: /Users/name/index.html -> file:///Users/name/index.html
    if (normalized.startsWith('/')) {
      var posixParts = normalized.split('/').filter(function (p) {
        return p.length > 0;
      });
      return 'file:///' + encodePathSegments(posixParts) + suffix;
    }

    return '';
  }

  function fileUrlToLocalPath(fileUrl) {
    var raw = String(fileUrl || '').trim();
    if (!/^file:\/\//i.test(raw)) return null;

    var withoutScheme = raw.slice(7); // strip file://
    var split = splitPathQueryHash(withoutScheme);
    var hostAndPath = split.pathPart;

    // file:///C:/... or file:///Users/...
    if (hostAndPath.startsWith('/')) {
      var trimmedLead = hostAndPath.replace(/^\/+/, '');
      if (/^[a-zA-Z]:(?:\/|$)/.test(trimmedLead)) {
        var drive = trimmedLead[0].toUpperCase();
        var winSegs = trimmedLead.slice(2).split('/').filter(Boolean).map(decodeSegmentSafe);
        var winPath = drive + ':\\' + winSegs.join('\\');
        return {
          localPath: winPath,
          isUnc: false,
          search: split.search,
          hash: split.hash,
          segments: winSegs,
          drive: drive
        };
      }
      var posixSegs = trimmedLead.split('/').filter(Boolean).map(decodeSegmentSafe);
      return {
        localPath: '/' + posixSegs.join('/'),
        isUnc: false,
        search: split.search,
        hash: split.hash,
        segments: posixSegs,
        drive: ''
      };
    }

    // file://localhost/C:/...
    if (/^localhost\//i.test(hostAndPath)) {
      return fileUrlToLocalPath('file:///' + hostAndPath.slice('localhost/'.length) + split.search + split.hash);
    }

    // file://server/share/... (UNC)
    var uncParts = hostAndPath.split('/').filter(Boolean).map(decodeSegmentSafe);
    if (uncParts.length >= 2) {
      return {
        localPath: '\\\\' + uncParts.join('\\'),
        isUnc: true,
        search: split.search,
        hash: split.hash,
        segments: uncParts.slice(2),
        uncServer: uncParts[0],
        uncShare: uncParts[1]
      };
    }

    return null;
  }

  function isLikelyVersionOrLanguageDir(seg) {
    var lower = seg.toLowerCase();
    if (/^v\d+(?:\.\d+)*$/.test(lower)) return true;
    if (/^(?:zh|en|ja|ko|fr|de|es)(?:[-_](?:cn|tw|hk|us|gb))?$/.test(lower)) return true;
    return false;
  }

  function extractLocalFileParts(localPath) {
    var normalized = String(localPath || '').replace(/\\/g, '/');
    var uncServer = '';
    var parts = [];

    if (normalized.startsWith('//')) {
      var uncAll = normalized.slice(2).split('/').filter(Boolean);
      uncServer = uncAll.shift() || '';
      parts = uncAll;
    } else if (/^[a-zA-Z]:\//.test(normalized)) {
      parts = normalized.slice(3).split('/').filter(Boolean);
    } else {
      parts = normalized.split('/').filter(Boolean);
    }

    var fileName = parts.length > 0 ? parts[parts.length - 1] : '';
    var dirSegments = parts.slice(0, -1);

    // Strip known Windows Users/<username> segment pair so user account names are not indexed
    var filteredDirs = [];
    for (var i = 0; i < dirSegments.length; i++) {
      var seg = dirSegments[i];
      var lower = seg.toLowerCase();
      if ((lower === 'users' || lower === 'home') && i === 0 && dirSegments.length > 1) {
        filteredDirs.push({ name: seg, isSystem: true });
        filteredDirs.push({ name: dirSegments[i + 1], isSystem: true });
        i += 1;
        continue;
      }
      filteredDirs.push({
        name: seg,
        isSystem: BLOCKED_SYSTEM_DIRS.has(lower)
      });
    }

    var rootFolder = '';
    for (var j = filteredDirs.length - 1; j >= 0; j--) {
      var item = filteredDirs[j];
      var itemLower = item.name.toLowerCase();
      if (item.isSystem) continue;
      if (GENERIC_BUILD_SUBDIRS.has(itemLower)) continue;
      if (isLikelyVersionOrLanguageDir(item.name)) continue;
      if (BLOCKED_STANDALONE_TOKENS.has(itemLower)) continue;
      rootFolder = item.name;
      break;
    }

    var dotIdx = fileName.lastIndexOf('.');
    var stem = dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName;

    return {
      uncServer: uncServer,
      fileName: fileName,
      fileStem: stem,
      rootFolder: rootFolder
    };
  }

  function isBlockedAutoToken(tok) {
    if (!tok) return true;
    var lower = String(tok).trim().toLowerCase();
    if (!lower) return true;
    if (BLOCKED_STANDALONE_TOKENS.has(lower)) return true;
    if (BLOCKED_SYSTEM_DIRS.has(lower)) return true;
    if (GENERIC_BUILD_SUBDIRS.has(lower)) return true;
    if (/^[a-z]:(?:[\\/]|$)/.test(lower)) return true;
    if (lower.indexOf('\\') !== -1) return true;
    return false;
  }

  function extractSearchTokens(parsed) {
    var displayList = [];
    var seenLower = new Set();

    function pushToken(rawTok) {
      if (!rawTok || typeof rawTok !== 'string') return;
      var trimmed = rawTok.trim();
      if (!trimmed) return;
      var lower = trimmed.toLowerCase();
      if (isBlockedAutoToken(lower)) return;
      if (seenLower.has(lower)) return;
      seenLower.add(lower);
      displayList.push(trimmed);
    }

    if (!parsed || !parsed.ok) {
      return { autoTokens: [], displayTokens: [] };
    }

    if (parsed.kind === 'local-file') {
      if (parsed.rootFolder) {
        pushToken(parsed.rootFolder);
      }
      if (parsed.uncServer) {
        pushToken(parsed.uncServer);
      }
      var stemLower = (parsed.pageStem || '').toLowerCase();
      if (parsed.pageStem && (!parsed.rootFolder || !GENERIC_PAGE_STEMS.has(stemLower))) {
        pushToken(parsed.pageStem);
      }
    } else {
      var rawHost = parsed.displayHost || parsed.host || '';
      var cleanHost = rawHost.toLowerCase().startsWith('www.') ? rawHost.slice(4) : rawHost;
      if (cleanHost) {
        pushToken(cleanHost);
      }
      if (rawHost && rawHost.toLowerCase() !== cleanHost.toLowerCase() && !rawHost.toLowerCase().startsWith('www.')) {
        pushToken(rawHost);
      }

      if (parsed.port) {
        pushToken(parsed.port);
        pushToken(':' + parsed.port);
        if (cleanHost) {
          var hostForPort = cleanHost.indexOf(':') !== -1 && !cleanHost.startsWith('[') ? '[' + cleanHost + ']' : cleanHost;
          pushToken(hostForPort + ':' + parsed.port);
          if (cleanHost.indexOf(':') !== -1) {
            pushToken(cleanHost + ':' + parsed.port);
          }
        }
      }

      // Extract domain labels without TLD / public suffix
      if (cleanHost && !parseIpv4(cleanHost) && cleanHost.indexOf(':') === -1) {
        var labels = cleanHost.split('.').filter(Boolean);
        var hostLower = cleanHost.toLowerCase();
        var suffixLabels = 0;
        if (labels.length >= 3) {
          var lastTwo = labels.slice(-2).join('.').toLowerCase();
          if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo)) {
            suffixLabels = 2;
          }
        }
        if (suffixLabels === 0 && labels.length >= 2) {
          var lastOne = labels[labels.length - 1].toLowerCase();
          if (PUBLIC_TLDS.has(lastOne) || LAN_TLDS.has(lastOne) || /^xn--/.test(lastOne)) {
            suffixLabels = 1;
          }
        }
        var meaningfulCount = Math.max(0, labels.length - suffixLabels);
        for (var i = 0; i < meaningfulCount; i++) {
          var lbl = labels[i];
          if (lbl.toLowerCase() === 'www') continue;
          if (lbl.length < 2 && !/[\u4e00-\u9fff]/.test(lbl)) continue;
          pushToken(lbl);
        }
        // Also keep registrable domain (e.g. github.com) when subdomain exists
        if (labels.length >= 3 && suffixLabels > 0) {
          var regStart = Math.max(0, labels.length - suffixLabels - 1);
          pushToken(labels.slice(regStart).join('.'));
        }
        void hostLower;
      }

      // If view-source wraps a local file, also include rootFolder
      if (parsed.rootFolder) {
        pushToken(parsed.rootFolder);
      }
    }

    return {
      autoTokens: displayList.map(function (t) {
        return t.toLowerCase();
      }),
      displayTokens: displayList
    };
  }

  function buildSuccessResult(fields) {
    var tokenInfo = extractSearchTokens(fields);
    fields.autoTokens = tokenInfo.autoTokens;
    fields.displayTokens = tokenInfo.displayTokens;
    return fields;
  }

  function classifyNetworkKind(host, scheme) {
    if (BROWSER_INTERNAL_SCHEMES.has(scheme) || scheme === 'about' || scheme === 'view-source') {
      return 'browser-internal';
    }
    if (isLoopbackHost(host)) {
      return 'localhost';
    }
    var ip4 = parseIpv4(host);
    if (ip4) {
      return isPrivateOrSpecialIpv4(ip4) ? 'lan-ip' : 'web';
    }
    if (host.indexOf(':') !== -1) {
      return 'lan-ip';
    }
    var lower = host.toLowerCase();
    var dotIdx = lower.lastIndexOf('.');
    if (dotIdx === -1) {
      return 'lan-ip';
    }
    var tld = lower.slice(dotIdx + 1);
    if (LAN_TLDS.has(tld)) {
      return 'lan-ip';
    }
    return 'web';
  }

  function getKindLabel(kind) {
    switch (kind) {
      case 'localhost':
        return '本地服务';
      case 'lan-ip':
        return '局域网 / IP';
      case 'local-file':
        return '本地网页';
      case 'browser-internal':
        return '浏览器内页';
      default:
        return '网页链接';
    }
  }

  function computeDefaultTitle(fields) {
    if (fields.kind === 'local-file') {
      if (fields.rootFolder && fields.fileName) {
        return fields.rootFolder + ' · ' + fields.fileName;
      }
      return fields.fileName || fields.displayUrl;
    }
    if (fields.kind === 'browser-internal') {
      return fields.displayUrl;
    }
    var host = fields.displayHost || fields.host || fields.displayUrl;
    var cleanHost = host.toLowerCase().startsWith('www.') ? host.slice(4) : host;
    var title = cleanHost + (fields.port ? ':' + fields.port : '');
    if (fields.pathname && fields.pathname !== '/') {
      var cleanPath = fields.pathname.replace(/\/+$/, '');
      if (cleanPath && cleanPath.length <= 28) {
        title += cleanPath;
      } else if (cleanPath) {
        title += cleanPath.slice(0, 25) + '…';
      }
    }
    return title;
  }

  function parseExplicitHttpLike(str, rawInput) {
    var m = str.match(/^(https?|ftp):\/\/(.+)$/i);
    if (!m) return null;
    var scheme = m[1].toLowerCase();
    var rest = m[2];
    if (!rest || /\s/.test(rest.split(/[?#]/)[0])) {
      // Allow spaces only in query/hash if any; unencoded space in host/path rejects sentence noise
      if (/\s/.test(rest)) return { ok: false, reason: 'contains-space' };
    }

    // Extract raw authority before /, ?, # so we preserve Unicode IDN host for search tokens
    var authMatch = rest.match(/^([^/?#]+)(.*)$/);
    if (!authMatch) return { ok: false, reason: 'invalid-url' };
    var rawAuthority = authMatch[1];
    // Strip userinfo if present
    var atIdx = rawAuthority.lastIndexOf('@');
    var hostPortRaw = atIdx >= 0 ? rawAuthority.slice(atIdx + 1) : rawAuthority;
    var rawHost = hostPortRaw;
    var explicitPort = '';

    if (hostPortRaw.startsWith('[')) {
      var closeBracket = hostPortRaw.indexOf(']');
      if (closeBracket === -1) return { ok: false, reason: 'invalid-ipv6' };
      rawHost = hostPortRaw.slice(0, closeBracket + 1);
      var afterBracket = hostPortRaw.slice(closeBracket + 1);
      if (afterBracket) {
        if (!afterBracket.startsWith(':') || !isValidPort(afterBracket.slice(1))) {
          return { ok: false, reason: 'invalid-port' };
        }
        explicitPort = afterBracket.slice(1);
      }
    } else {
      var colonIdx = hostPortRaw.lastIndexOf(':');
      if (colonIdx !== -1) {
        rawHost = hostPortRaw.slice(0, colonIdx);
        explicitPort = hostPortRaw.slice(colonIdx + 1);
        if (!isValidPort(explicitPort)) {
          return { ok: false, reason: 'invalid-port' };
        }
      }
    }

    if (!rawHost) return { ok: false, reason: 'missing-host' };

    var urlObj;
    try {
      urlObj = new URL(scheme + '://' + rest);
    } catch (e) {
      return { ok: false, reason: 'invalid-url' };
    }

    var hostNoBrackets = urlObj.hostname;
    if (!hostNoBrackets) return { ok: false, reason: 'missing-host' };

    var displayHost = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
    var port = explicitPort || urlObj.port || '';
    var kind = classifyNetworkKind(hostNoBrackets, scheme);
    var pathname = urlObj.pathname || '/';
    var search = urlObj.search || '';
    var hash = urlObj.hash || '';
    var canonicalHost = hostNoBrackets.toLowerCase();
    var displayUrl = scheme + '://' + rawHost + (port ? ':' + port : '') + (pathname === '/' && !rest.slice(rawAuthority.length).startsWith('/') ? '' : pathname) + search + hash;
    var canonicalKey = scheme + '://' + canonicalHost + (port ? ':' + port : '') + pathname + search;

    var result = {
      ok: true,
      kind: kind,
      label: getKindLabel(kind),
      scheme: scheme,
      rawInput: rawInput,
      normalizedInput: str,
      openUrl: urlObj.href,
      displayUrl: displayUrl,
      localPath: '',
      host: canonicalHost,
      displayHost: displayHost,
      port: port,
      pathname: pathname,
      search: search,
      hash: hash,
      rootFolder: '',
      pageStem: '',
      fileName: '',
      uncServer: '',
      explicitProtocol: true,
      canonicalKey: canonicalKey
    };
    result.defaultTitle = computeDefaultTitle(result);
    return buildSuccessResult(result);
  }

  function parseLocalFileInput(str, rawInput, options) {
    var expanded = str;
    if (expanded === '~' || /^~[\\/]/.test(expanded)) {
      var home = getDefaultHomeDir(options);
      if (!home) {
        return { ok: false, reason: 'no-homedir' };
      }
      expanded = home.replace(/[\\/]+$/, '') + expanded.slice(1);
    }

    var split = splitPathQueryHash(expanded);
    var pathPart = split.pathPart;

    var isWinDrive = /^[a-zA-Z]:[\\/]/.test(pathPart);
    var isUnc = /^\\\\[^\\/\s]+[\\/][^\\/\s]+/.test(pathPart);
    var isPosix = /^\/(?!\/)/.test(pathPart);

    if (!isWinDrive && !isUnc && !isPosix) {
      return null;
    }

    var ext = getExtensionLower(pathPart);
    if (!LOCAL_WEB_EXTS.has(ext)) {
      return { ok: false, reason: 'unsupported-local-extension' };
    }

    var canonicalLocal = pathPart;
    if (isWinDrive) {
      canonicalLocal = pathPart[0].toUpperCase() + ':' + pathPart.slice(2).replace(/\//g, '\\');
    } else if (isUnc) {
      canonicalLocal = pathPart.replace(/\//g, '\\');
    }

    var openUrl = normalizeLocalPathToFileUrl(canonicalLocal, split.search, split.hash);
    if (!openUrl) {
      return { ok: false, reason: 'invalid-local-path' };
    }

    var fileParts = extractLocalFileParts(canonicalLocal);
    var displayUrl = canonicalLocal + split.search + split.hash;
    var canonicalKey = 'file:' + (isWinDrive || isUnc ? canonicalLocal.toLowerCase() : canonicalLocal) + split.search;

    var result = {
      ok: true,
      kind: 'local-file',
      label: getKindLabel('local-file'),
      scheme: 'file',
      rawInput: rawInput,
      normalizedInput: str,
      openUrl: openUrl,
      displayUrl: displayUrl,
      localPath: canonicalLocal,
      host: '',
      displayHost: '',
      port: '',
      pathname: canonicalLocal,
      search: split.search,
      hash: split.hash,
      rootFolder: fileParts.rootFolder,
      pageStem: fileParts.fileStem,
      fileName: fileParts.fileName,
      uncServer: fileParts.uncServer,
      explicitProtocol: false,
      canonicalKey: canonicalKey
    };
    result.defaultTitle = computeDefaultTitle(result);
    return buildSuccessResult(result);
  }

  function parseShorthandTarget(str, rawInput) {
    if (/\s/.test(str)) {
      return { ok: false, reason: 'contains-space' };
    }

    // Protocol-relative URL: //example.com/path or //localhost:3000
    if (str.startsWith('//')) {
      var withoutSlashes = str.slice(2);
      if (!withoutSlashes) return { ok: false, reason: 'empty' };
      var guessed = parseShorthandTarget(withoutSlashes, rawInput);
      if (!guessed || !guessed.ok) return guessed || { ok: false, reason: 'invalid-url' };
      return guessed;
    }

    // Pure port shorthand: :3000 or :5173/dashboard?a=1#b
    var portOnlyMatch = str.match(/^:(\d{1,5})([/?#].*)?$/);
    if (portOnlyMatch) {
      var portOnly = portOnlyMatch[1];
      if (!isValidPort(portOnly)) return { ok: false, reason: 'invalid-port' };
      var restPort = portOnlyMatch[2] || '';
      var parsedPortUrl = parseExplicitHttpLike('http://localhost:' + portOnly + restPort, rawInput);
      if (parsedPortUrl && parsedPortUrl.ok) {
        parsedPortUrl.explicitProtocol = false;
        return parsedPortUrl;
      }
      return { ok: false, reason: 'invalid-url' };
    }

    // Reject email-like inputs before splitting host/path
    var beforePath = str.split(/[/?#]/)[0];
    if (beforePath.indexOf('@') !== -1) {
      return { ok: false, reason: 'email' };
    }

    // Separate authority and rest (/ ? #)
    var authMatch = str.match(/^([^/?#]+)(.*)$/);
    if (!authMatch) return { ok: false, reason: 'invalid-url' };
    var authority = authMatch[1];
    var rest = authMatch[2] || '';

    var host = authority;
    var port = '';
    var isIpv6 = false;

    if (authority.startsWith('[')) {
      var endBr = authority.indexOf(']');
      if (endBr === -1) return { ok: false, reason: 'invalid-ipv6' };
      var bracketPart = authority.slice(0, endBr + 1);
      if (!isValidIpv6Bracketed(bracketPart)) return { ok: false, reason: 'invalid-ipv6' };
      isIpv6 = true;
      host = bracketPart;
      var tailPort = authority.slice(endBr + 1);
      if (tailPort) {
        if (!tailPort.startsWith(':') || !isValidPort(tailPort.slice(1))) {
          return { ok: false, reason: 'invalid-port' };
        }
        port = tailPort.slice(1);
      }
    } else {
      var colonIdx = authority.indexOf(':');
      if (colonIdx !== -1) {
        if (authority.indexOf(':', colonIdx + 1) !== -1) {
          return { ok: false, reason: 'invalid-host' };
        }
        host = authority.slice(0, colonIdx);
        port = authority.slice(colonIdx + 1);
        if (!isValidPort(port)) {
          return { ok: false, reason: 'invalid-port' };
        }
      }
    }

    if (!host) return { ok: false, reason: 'missing-host' };

    var lowerHost = host.toLowerCase();
    var defaultScheme = 'https';

    if (isIpv6) {
      defaultScheme = port === '443' || port === '8443' ? 'https' : 'http';
    } else if (lowerHost === 'localhost' || lowerHost.endsWith('.localhost')) {
      defaultScheme = port === '443' || port === '8443' ? 'https' : 'http';
    } else {
      var ip4 = parseIpv4(host);
      if (ip4) {
        // Guard against 0.0.0.1 etc: 0.x.x.x only allowed as 0.0.0.0 with explicit port
        if (ip4[0] === 0 && !(ip4[1] === 0 && ip4[2] === 0 && ip4[3] === 0 && port)) {
          return { ok: false, reason: 'invalid-ip' };
        }
        defaultScheme = port === '443' || port === '8443' ? 'https' : 'http';
      } else if (host.indexOf('.') === -1) {
        // Single-label host: only accept with explicit port (80, 443, or 1000..65535) and alpha start len >= 2
        if (!port) return { ok: false, reason: 'not-a-url' };
        if (!/^[a-zA-Z][a-zA-Z0-9-]{1,62}$/.test(host) || host.endsWith('-')) {
          return { ok: false, reason: 'not-a-url' };
        }
        var pNum = Number(port);
        if (pNum !== 80 && pNum !== 443 && pNum < 1000) {
          return { ok: false, reason: 'not-a-url' };
        }
        defaultScheme = pNum === 443 || pNum === 8443 ? 'https' : 'http';
      } else {
        // Multi-label domain
        var labels = host.split('.');
        if (labels.some(function (l) { return !isValidDomainLabel(l); })) {
          return { ok: false, reason: 'invalid-domain' };
        }
        // Reject numeric-only pseudo-domains like 1.0.1 or 2026.11.25
        if (labels.every(function (l) { return /^\d+$/.test(l); })) {
          return { ok: false, reason: 'numeric-version-or-date' };
        }
        var lastLabel = labels[labels.length - 1].toLowerCase();

        // Reject common bare filenames like app.js, README.md, main.py, deploy.sh without path/port
        if (labels.length === 2 && !port && !rest && CODE_OR_FILE_EXTS.has(lastLabel)) {
          return { ok: false, reason: 'bare-filename' };
        }
        // Even with path/port, reject non-TLD code extensions like foo.js/bar
        var isLan = hasValidLanTld(lastLabel);
        var isPublic = hasValidPublicTld(lastLabel);
        if (!isLan && !isPublic) {
          return { ok: false, reason: 'unknown-tld' };
        }

        if (isLan) {
          defaultScheme = port === '443' || port === '8443' ? 'https' : 'http';
        } else if (port && port !== '443' && port !== '8443') {
          defaultScheme = 'http';
        } else {
          defaultScheme = 'https';
        }
      }
    }

    var built = parseExplicitHttpLike(defaultScheme + '://' + str, rawInput);
    if (built && built.ok) {
      built.explicitProtocol = false;
    }
    return built || { ok: false, reason: 'invalid-url' };
  }

  function parseBrowserTarget(raw, options) {
    if (typeof raw !== 'string') {
      return { ok: false, reason: 'empty' };
    }
    if (raw.length > MAX_INPUT_LENGTH) {
      return { ok: false, reason: 'too-long' };
    }
    var trimmed = stripOuterWrappers(raw);
    if (!trimmed) {
      return { ok: false, reason: 'empty' };
    }
    if (/[\r\n]/.test(trimmed)) {
      return { ok: false, reason: 'multiline' };
    }

    var str = normalizeFullWidthPunctuation(trimmed);

    // 1. Check unsafe/non-browser schemes early
    var schemeMatch = str.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/);
    if (schemeMatch) {
      var schemeLower = schemeMatch[1].toLowerCase();
      if (UNSAFE_OR_NON_BROWSER_SCHEMES.has(schemeLower)) {
        return { ok: false, reason: 'unsafe-scheme' };
      }

      // 2. view-source:http(s)://...
      if (schemeLower === 'view-source') {
        var innerRaw = schemeMatch[2];
        if (!/^https?:\/\//i.test(innerRaw)) {
          return { ok: false, reason: 'invalid-view-source' };
        }
        var innerParsed = parseExplicitHttpLike(innerRaw, raw);
        if (!innerParsed || !innerParsed.ok) {
          return { ok: false, reason: 'invalid-view-source' };
        }
        var vsUrl = 'view-source:' + innerParsed.openUrl;
        var vsResult = {
          ok: true,
          kind: 'browser-internal',
          label: getKindLabel('browser-internal'),
          scheme: 'view-source',
          rawInput: raw,
          normalizedInput: str,
          openUrl: vsUrl,
          displayUrl: 'view-source:' + innerParsed.displayUrl,
          localPath: '',
          host: innerParsed.host,
          displayHost: innerParsed.displayHost,
          port: innerParsed.port,
          pathname: innerParsed.pathname,
          search: innerParsed.search,
          hash: innerParsed.hash,
          rootFolder: '',
          pageStem: '',
          fileName: '',
          uncServer: '',
          explicitProtocol: true,
          canonicalKey: 'view-source:' + innerParsed.canonicalKey
        };
        vsResult.defaultTitle = '源码 · ' + innerParsed.defaultTitle;
        return buildSuccessResult(vsResult);
      }

      // 3. Browser internal pages: chrome://settings, edge://flags, about:blank
      if (BROWSER_INTERNAL_SCHEMES.has(schemeLower)) {
        var internalBody = schemeMatch[2];
        if (/^\/\/[a-z0-9._-]+(?:\/[^\s]*)?$/i.test(internalBody)) {
          var internalOpen = schemeLower + ':' + internalBody;
          var hostPart = internalBody.slice(2).split('/')[0].toLowerCase();
          var internalRes = {
            ok: true,
            kind: 'browser-internal',
            label: getKindLabel('browser-internal'),
            scheme: schemeLower,
            rawInput: raw,
            normalizedInput: str,
            openUrl: internalOpen,
            displayUrl: internalOpen,
            localPath: '',
            host: hostPart,
            displayHost: hostPart,
            port: '',
            pathname: '/',
            search: '',
            hash: '',
            rootFolder: '',
            pageStem: '',
            fileName: '',
            uncServer: '',
            explicitProtocol: true,
            canonicalKey: internalOpen.toLowerCase()
          };
          internalRes.defaultTitle = internalOpen;
          return buildSuccessResult(internalRes);
        }
        return { ok: false, reason: 'invalid-internal-url' };
      }

      if (schemeLower === 'about') {
        if (/^[a-z0-9._-]+$/i.test(schemeMatch[2])) {
          var aboutUrl = 'about:' + schemeMatch[2].toLowerCase();
          var aboutRes = {
            ok: true,
            kind: 'browser-internal',
            label: getKindLabel('browser-internal'),
            scheme: 'about',
            rawInput: raw,
            normalizedInput: str,
            openUrl: aboutUrl,
            displayUrl: aboutUrl,
            localPath: '',
            host: schemeMatch[2].toLowerCase(),
            displayHost: schemeMatch[2].toLowerCase(),
            port: '',
            pathname: '',
            search: '',
            hash: '',
            rootFolder: '',
            pageStem: '',
            fileName: '',
            uncServer: '',
            explicitProtocol: true,
            canonicalKey: aboutUrl
          };
          aboutRes.defaultTitle = aboutUrl;
          return buildSuccessResult(aboutRes);
        }
        return { ok: false, reason: 'invalid-about-url' };
      }

      // 4. file:// URL
      if (schemeLower === 'file') {
        var decoded = fileUrlToLocalPath(str);
        if (!decoded) {
          return { ok: false, reason: 'invalid-file-url' };
        }
        var openFileUrl = normalizeLocalPathToFileUrl(decoded.localPath, decoded.search, decoded.hash);
        var fileParts = extractLocalFileParts(decoded.localPath);
        var displayFileUrl = decoded.localPath + decoded.search + decoded.hash;
        var canonicalFileKey = 'file:' + (decoded.isUnc || /^[a-zA-Z]:/.test(decoded.localPath) ? decoded.localPath.toLowerCase() : decoded.localPath) + decoded.search;
        var fileResult = {
          ok: true,
          kind: 'local-file',
          label: getKindLabel('local-file'),
          scheme: 'file',
          rawInput: raw,
          normalizedInput: str,
          openUrl: openFileUrl || str,
          displayUrl: displayFileUrl,
          localPath: decoded.localPath,
          host: '',
          displayHost: '',
          port: '',
          pathname: decoded.localPath,
          search: decoded.search,
          hash: decoded.hash,
          rootFolder: fileParts.rootFolder,
          pageStem: fileParts.fileStem,
          fileName: fileParts.fileName,
          uncServer: fileParts.uncServer,
          explicitProtocol: true,
          canonicalKey: canonicalFileKey
        };
        fileResult.defaultTitle = computeDefaultTitle(fileResult);
        return buildSuccessResult(fileResult);
      }

      // 5. http / https / ftp explicit URL
      if (schemeLower === 'http' || schemeLower === 'https' || schemeLower === 'ftp') {
        return parseExplicitHttpLike(str, raw);
      }
    }

    // 6. Local file path (Windows drive, UNC, POSIX, ~/)
    if (/^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/]|\/(?!\/)|~(?:$|[\\/]))/.test(str)) {
      var localRes = parseLocalFileInput(str, raw, options);
      if (localRes) return localRes;
    }

    // 7. Shorthand domain / IP / localhost / :port / //protocol-relative
    return parseShorthandTarget(str, raw);
  }

  return {
    MAX_INPUT_LENGTH: MAX_INPUT_LENGTH,
    LOCAL_WEB_EXTS: LOCAL_WEB_EXTS,
    BLOCKED_SYSTEM_DIRS: BLOCKED_SYSTEM_DIRS,
    GENERIC_BUILD_SUBDIRS: GENERIC_BUILD_SUBDIRS,
    GENERIC_PAGE_STEMS: GENERIC_PAGE_STEMS,
    BLOCKED_STANDALONE_TOKENS: BLOCKED_STANDALONE_TOKENS,
    parseBrowserTarget: parseBrowserTarget,
    extractSearchTokens: extractSearchTokens,
    normalizeLocalPathToFileUrl: normalizeLocalPathToFileUrl,
    fileUrlToLocalPath: fileUrlToLocalPath,
    isBlockedAutoToken: isBlockedAutoToken,
    getKindLabel: getKindLabel
  };
});
