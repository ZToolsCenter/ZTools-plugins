import { isPlainObject, sortBy } from 'lodash-es'
import { createDefaultSettings, useSettings } from './settings'
import { namingModes } from './naming-modes'
import { providers } from './providers'
import {
  copyShortcutBehaviors,
  deepLTypeChoices,
  directionHistoryBounds,
  fontSizeBounds,
  foreignLanguageChoices,
  speechModes,
  themeChoices,
  translationButtonChoices,
  triggerModes,
  voicePreferences,
} from './settings-options'

// These field names are also used by existing exported backups.
const baseFields = {
  homeHasApi: 'homeOption',
  defaultApi: 'defaultApi',
  textFont: 'fontSize',
  copyBtnBehavior: 'copyBtnBehavior',
  copyBtnShow: 'copyBtnShow',
  codeMode: 'codeMode',
  codeModeOption: 'codeModeOption',
  readAloud: 'readAloud',
  readingPreference: 'readingPreference',
  theme: 'theme',
  defaultForeignLanguage: 'defaultForeignLanguage',
  readingModel: 'readingModel',
  removeN: 'removeN',
  tripleBackspaceClear: 'tripleBackspaceClear',
  translationTriggerMode: 'translationTriggerMode',
  lastDirectionStorageNum: 'lastDirectionStorageNum',
}

const credentialFields = {
  baidu: { appid: 'appid', token: 'token' },
  tencent: { secretId: 'secretId', secretKey: 'secretKey' },
  ali: { accessKeyId: 'accessKeyId', accessKeySecret: 'accessKeySecret' },
  youdao: { appid: 'youdaoId', appkey: 'youdaoSecret' },
  caiyun: { token: 'caiyunToken' },
  huoshan: { accessKeyId: 'huoshanAccessKeyId', secretAccessKey: 'huoshanSecretAccessKey' },
  xiaoniu: { xiaoniuApiKey: 'xiaoniuApiKey' },
  transmart: { token: 'transmartToken', user: 'transmartName' },
  deepl: { key: 'deeplKey', apiType: 'deeplType', deeplxUrl: 'deeplxUrl', deeplxToken: 'deeplxToken' },
}

function toSettingsForm(baseConfig, credentials) {
  const draft = Object.fromEntries(
    Object.entries(baseFields).map(([field, key]) => [field, baseConfig[key]]),
  )
  for (const [provider, mapping] of Object.entries(credentialFields)) {
    for (const [key, field] of Object.entries(mapping)) {
      const value = credentials[provider]?.[key]
      draft[field] = typeof value === 'string' ? value : undefined
    }
  }
  draft.deeplType ||= 'Free'
  return draft
}

export function getDefaultSettingsForm() {
  return toSettingsForm(createDefaultSettings(), {})
}

function toBaseConfig(draft) {
  // Toggling naming mode is a main-view action.
  return Object.fromEntries(
    Object.entries(baseFields)
      .filter(([field]) => field !== 'codeMode')
      .map(([field, key]) => [key, draft[field]]),
  )
}

function toCredentials(draft) {
  return Object.fromEntries(
    Object.entries(credentialFields).map(([provider, mapping]) => [
      provider,
      Object.fromEntries(Object.entries(mapping).map(([key, field]) => [key, draft[field]])),
    ]),
  )
}

export function normalizeSettingsSnapshot(snapshot) {
  return Object.fromEntries(
    Object.entries(snapshot).map(([key, value]) => {
      if (Array.isArray(value)) {
        const sortable = value.every((item) => typeof item === 'number' || typeof item === 'string')
        return [key, sortable ? sortBy(value) : [...value]]
      }
      return [key, isPlainObject(value) ? normalizeSettingsSnapshot(value) : value]
    }),
  )
}

const optionValues = (options) => options.map((option) => option.value)
const isString = (value) => typeof value === 'string'
const isBoolean = (value) => typeof value === 'boolean'
const oneOf = (values) => (value) => values.includes(value)
const withinBounds =
  ({ min, max }) =>
  (value) =>
    Number.isInteger(value) && value >= min && value <= max
const hasUniqueValues = (values) => new Set(values).size === values.length
const validList =
  (values, { min = 0, max = Infinity } = {}) =>
  (value) =>
    Array.isArray(value) &&
    value.length >= min &&
    value.length <= max &&
    hasUniqueValues(value) &&
    value.every((item) => values.includes(item))

const providerIds = optionValues(providers)
const validators = {
  ...Object.fromEntries(
    Object.values(credentialFields).flatMap((mapping) =>
      Object.values(mapping).map((field) => [field, isString]),
    ),
  ),
  homeHasApi: validList(providerIds, { min: 1, max: 7 }),
  defaultApi: oneOf(providerIds),
  textFont: withinBounds(fontSizeBounds),
  copyBtnBehavior: oneOf(optionValues(copyShortcutBehaviors)),
  copyBtnShow: validList(optionValues(translationButtonChoices)),
  codeMode: isBoolean,
  codeModeOption: validList(
    namingModes.map((mode) => mode.name),
    { min: 1 },
  ),
  readAloud: isBoolean,
  readingPreference: oneOf(optionValues(voicePreferences)),
  theme: oneOf(optionValues(themeChoices)),
  defaultForeignLanguage: oneOf(optionValues(foreignLanguageChoices)),
  readingModel: oneOf(optionValues(speechModes)),
  removeN: isBoolean,
  tripleBackspaceClear: isBoolean,
  translationTriggerMode: oneOf(optionValues(triggerModes)),
  lastDirectionStorageNum: withinBounds(directionHistoryBounds),
  deeplType: oneOf(optionValues(deepLTypeChoices)),
}

function validateBackup(config) {
  if (!isPlainObject(config)) throw new Error('配置必须是普通对象')
  for (const [key, value] of Object.entries(config)) {
    if (!Object.hasOwn(validators, key)) throw new Error(`配置包含未知字段 ${key}`)
    if (!validators[key](value)) throw new Error(`配置字段 ${key} 无效`)
  }
  if (config.homeHasApi && config.defaultApi && !config.homeHasApi.includes(config.defaultApi)) {
    throw new Error('配置字段 defaultApi 必须属于 homeHasApi')
  }
}

export function useSettingsForm(draft) {
  const settings = useSettings()

  function getSnapshot() {
    return toSettingsForm(settings.baseConfig, settings.keyConfig)
  }

  function reloadForm() {
    Object.assign(draft, getSnapshot())
  }

  function saveForm() {
    settings.saveBaseConfig(toBaseConfig(draft))
    settings.saveKeyConfig(toCredentials(draft))
  }

  function createBackup(password) {
    return window.easyTranslate.exportBackup(getSnapshot(), password)
  }

  function loadBackup(text, password) {
    const config = window.easyTranslate.importBackup(text, password)
    validateBackup(config)
    Object.assign(draft, config)
  }

  return { reloadForm, saveForm, resetForm: settings.reset, createBackup, loadBackup, getSnapshot }
}
