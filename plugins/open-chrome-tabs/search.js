(function () {
  function fold(text) {
    return text.normalize('NFKC').toLowerCase();
  }

  function decodedUrl(url) {
    try { return decodeURI(url); } catch { return url; }
  }

  function searchTabs(tabs, query) {
    const text = fold(query).trim();
    const terms = text.split(/\s+/u).filter(Boolean);
    const matches = [];
    for (const tab of tabs) {
      const title = fold(tab.title);
      const url = fold(tab.url);
      const decoded = fold(decodedUrl(tab.url));
      if (!terms.every(term => title.includes(term) || url.includes(term) || decoded.includes(term))) continue;
      const exact = text && (title === text || url === text || decoded === text);
      const score = exact ? 3 : title.startsWith(text) ? 2 : title.includes(text) ? 1 : 0;
      matches.push({ tab, score });
    }
    return matches.sort((a, b) => b.score - a.score || (b.tab.lastAccessed || 0) - (a.tab.lastAccessed || 0))
      .map(match => match.tab);
  }

  if (typeof module === 'object') module.exports = { searchTabs };
  if (typeof window === 'object') window.searchChromeTabs = searchTabs;
})();
