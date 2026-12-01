import { watch } from 'vue'
import { nanoid } from 'nanoid'
import { readPreference, writePreference } from './preferences'

const languageLabels = {
  auto: '自动检测',
  last: '最近',
  zh: '中文-简',
  en: '英语',
  jp: '日语',
  ru: '俄语',
  kor: '韩语',
  de: '德语',
  fra: '法语',
  spa: '西班牙语',
  it: '意大利语',
  pt: '葡萄牙语',
  th: '泰语',
  yue: '粤语',
  cht: '中文-繁',
  wyw: '文言文',
}

const shortLabels = { zh: '简中', spa: '西语', it: '意语', pt: '葡语', cht: '繁中', wyw: '文言' }
const languages = [
  'zh',
  'en',
  'jp',
  'ru',
  'kor',
  'de',
  'fra',
  'spa',
  'it',
  'pt',
  'th',
  'cht',
  'yue',
  'wyw',
]
const excluding = (...omitted) => languages.filter((language) => !omitted.includes(language))
const commonLanguages = excluding('yue', 'wyw')

function languageSupport(
  targets = languages,
  { sources = ['auto', ...targets], targetsBySource = {} } = {},
) {
  return { sources, targets, targetsBySource }
}

const providerLanguageSupport = {
  google: languageSupport(commonLanguages),
  transmart: languageSupport(commonLanguages, {
    targetsBySource: Object.fromEntries(
      commonLanguages.map((source) => [source, commonLanguages.filter((target) => target !== source)]),
    ),
  }),
  baidu: languageSupport(),
  tencent: languageSupport(commonLanguages, {
    targetsBySource: {
      jp: ['zh', 'cht', 'en', 'kor'],
      ru: ['zh', 'cht', 'en', 'fra', 'spa', 'it', 'de', 'pt'],
      kor: ['zh', 'cht', 'en', 'jp'],
      de: ['zh', 'cht', 'en', 'fra', 'spa', 'it', 'ru', 'pt'],
      fra: ['zh', 'cht', 'en', 'spa', 'it', 'de', 'ru', 'pt'],
      pt: ['zh', 'cht', 'en', 'fra', 'spa', 'it', 'de', 'ru'],
      spa: ['zh', 'cht', 'en', 'fra', 'it', 'de', 'ru', 'pt'],
      it: ['zh', 'cht', 'en', 'fra', 'spa', 'de', 'ru', 'pt'],
      th: ['zh', 'cht', 'en'],
    },
  }),
  ali: languageSupport(excluding('cht', 'wyw', 'yue'), {
    sources: ['auto', ...excluding('wyw')],
    targetsBySource: {
      auto: commonLanguages,
      zh: excluding('wyw'),
      yue: ['zh'],
      cht: ['zh'],
    },
  }),
  youdao: languageSupport(excluding('wyw')),
  caiyun: languageSupport([], {
    sources: ['auto', 'zh', 'en', 'jp', 'ru'],
    targetsBySource: {
      auto: ['zh', 'en', 'jp', 'ru'],
      zh: ['en', 'jp', 'ru'],
      en: ['zh'],
      jp: ['zh'],
      ru: ['zh'],
    },
  }),
  huoshan: languageSupport(commonLanguages, {
    sources: ['auto', ...excluding('wyw')],
    targetsBySource: { yue: ['zh'] },
  }),
  xiaoniu: languageSupport(excluding('wyw')),
  deepl: languageSupport(excluding('cht', 'yue', 'wyw', 'th')),
}

function languageOption(value, label) {
  return { value, label, disabled: false, id: nanoid() }
}

const sourceOptions = Object.entries(languageLabels).map(([value, label]) =>
  languageOption(value, label),
)
const targetOptions = sourceOptions.filter(
  (option) => option.value !== 'auto' && option.value !== 'last',
)
const directionStorageKey = 'lastFromTo'

function recentOptions(limit) {
  return readPreference(directionStorageKey, [])
    .slice(0, limit)
    .flatMap((pair) => {
      if (typeof pair !== 'string') return []
      const [from, to] = pair.split('>>')
      if (!languageLabels[from] || !languageLabels[to]) return []
      const fromLabel = shortLabels[from] || languageLabels[from].slice(0, 2)
      const toLabel = shortLabels[to] || languageLabels[to].slice(0, 2)
      return [languageOption(pair, `${fromLabel} > ${toLabel}`)]
    })
}

export function getLanguageTree(limit) {
  return sourceOptions.map((option) => ({
    ...option,
    children:
      option.value === 'last'
        ? recentOptions(limit)
        : targetOptions.map((target) => ({ ...target, id: nanoid() })),
  }))
}

export function rememberDirection(from, to, limit) {
  const pair = `${from}>>${to}`
  const previous = readPreference(directionStorageKey, [])
  writePreference(
    directionStorageKey,
    [pair, ...previous.filter((item) => item !== pair)].slice(0, limit),
  )
}

export function clearDirections() {
  writePreference(directionStorageKey, [])
}

export function formatDirection(options) {
  const labels =
    options.length > 1 && options[0].value === 'last'
      ? options[1].label.split(' > ')
      : options.map((option) => option.label)
  return labels.join('　  　')
}

function supportsDirection(support, from, to) {
  const targets = support?.targetsBySource[from] ?? support?.targets
  return Boolean(support?.sources.includes(from) && targets?.includes(to))
}

export function useDirectionConstraints({ provider, options, direction, resetDirection }) {
  function getDirection() {
    const [from, to] = direction.value
    return from === 'last' ? to.split('>>') : [from, to]
  }

  watch(
    [provider, options],
    ([providerId, tree]) => {
      const support = providerLanguageSupport[providerId]
      if (!support) return

      for (const source of tree) {
        if (source.value === 'last') {
          for (const item of source.children ?? []) {
            const [from, to] = item.value.split('>>')
            item.disabled = !supportsDirection(support, from, to)
          }
        } else {
          source.disabled = !support.sources.includes(source.value)
          for (const target of source.children ?? []) {
            target.disabled = !supportsDirection(support, source.value, target.value)
          }
        }
      }
    },
    { immediate: true },
  )

  watch(
    [provider, () => direction.value[0], () => direction.value[1]],
    ([providerId]) => {
      if (providerId && !supportsDirection(providerLanguageSupport[providerId], ...getDirection())) {
        resetDirection()
      }
    },
    { immediate: true, flush: 'sync' },
  )

  return getDirection
}
