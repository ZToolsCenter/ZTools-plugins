/**
 * Fuzzy matching used by searchable comboboxes.
 * Returns a score (higher is better) or null when the query does not match.
 * Supports case-insensitive substring matches, ordered subsequences and
 * multi-token queries ("open ai" matches "OpenAI").
 */
export function fuzzyScore(query: string, target: string): number | null {
  const q = query.trim().toLowerCase()
  const t = target.toLowerCase()
  if (!q) return 0
  if (!t) return null
  if (t === q) return 1000
  if (t.startsWith(q)) return 800 - Math.min(t.length, 100)
  const idx = t.indexOf(q)
  if (idx >= 0) return 600 - Math.min(idx * 4 + t.length, 120)

  // Subsequence match: characters must appear in order.
  let cursor = 0
  let score = 0
  let consecutive = 0
  for (const ch of q) {
    const found = t.indexOf(ch, cursor)
    if (found < 0) return null
    if (found === cursor) {
      consecutive += 1
      score += 8 + consecutive * 2
    } else {
      consecutive = 0
      score += 4
    }
    cursor = found + 1
  }
  return Math.max(1, score)
}

export function scoreParts(query: string, parts: Array<string | null | undefined>): number | null {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  if (tokens.length === 0) return 0
  let total = 0
  for (const token of tokens) {
    let best: number | null = null
    for (const part of parts) {
      if (!part) continue
      const score = fuzzyScore(token, part)
      if (score != null && (best == null || score > best)) best = score
    }
    if (best == null) return null
    total += best
  }
  return total
}
