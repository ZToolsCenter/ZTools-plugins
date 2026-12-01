import { detect } from 'tinyld'
import { languageDetails } from './detected-languages'

const languageNoise = /[\u0021-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u007E\s\d]/g
const chineseCharacter =
  /[\p{Script=Han}\u3002\uFF1F\uFF01\uFF0C\u3001\uFF1B\uFF1A\u201C\u201D\u2018\u2019\uFF08\uFF09\u300A\u300B\u3008\u3009\u3010\u3011\u300E\u300F\u300C\u300D\uFE43\uFE44\u3014\u3015\u2026\u2014\uFF5E\uFE4F\uFFE5]/u
const japaneseKana = /[\u3040-\u30FF]/
const languageByDetectedCode = new Map(
  Object.entries(languageDetails)
    .filter(([, language]) => language.detectedCode)
    .map(([tag, language]) => [language.detectedCode, tag]),
)

export function deepLDirection(from, to) {
  return {
    from: languageDetails[from]?.deepLCode || from,
    to: languageDetails[to]?.deepLCode || to,
  }
}

export function languageResult(tag) {
  return { tag, languageText: languageDetails[tag]?.name || '' }
}

export function detectChinese(text) {
  const sample = text.replace(languageNoise, '').slice(0, 20)
  if (sample.length < 20) return chineseCharacter.test(sample[0] ?? '') ? 'zh' : 'other'
  const matches = sample.match(new RegExp(chineseCharacter, 'gu'))
  return (matches?.length ?? 0) / 20 >= 0.35 ? 'zh' : 'other'
}

export function detectLanguage(text) {
  const sample = text.replace(languageNoise, '')
  const tag = languageByDetectedCode.get(detect(sample)) ?? ''
  return tag === 'jp' && !japaneseKana.test(sample) ? '' : tag
}

export function detectSourceLanguage(text, signal) {
  return languageResult(signal?.aborted ? '' : detectLanguage(text))
}
