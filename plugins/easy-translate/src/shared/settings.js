import { computed, reactive, ref } from 'vue'
import { defineStore } from 'pinia'
import { namingModes } from './naming-modes'
import { parsePreference, readPreference, removePreference, writePreference } from './preferences'
import { providerLabels, providers } from './providers'

export function createDefaultSettings() {
  const enabledProviders = providers.slice(0, 4).map((provider) => provider.value)
  return {
    homeOption: enabledProviders,
    defaultApi: enabledProviders[0],
    fontSize: 16,
    copyBtnBehavior: 'open',
    codeMode: false,
    codeModeOption: namingModes.map((mode) => mode.name),
    copyBtnShow: [1, 2, 3],
    readAloud: true,
    readingPreference: 'default',
    theme: 'auto',
    defaultForeignLanguage: 'en',
    readingModel: '在线',
    removeN: false,
    tripleBackspaceClear: false,
    translationTriggerMode: 'input',
    lastDirectionStorageNum: 6,
  }
}

const legacyKeys = [
  'homeOption',
  'defaultApi',
  'fontSize',
  'copyBtnBehavior',
  'copyBtnShow',
  'codeMode',
  'readAloud',
  'readingPreference',
  'theme',
  'defaultForeignLanguage',
  'readingModel',
  'removeN',
  'tripleBackspaceClear',
]

function loadBaseConfig() {
  const saved = readPreference('baseConfig', {})
  if (Object.keys(saved).length) return saved

  const defaults = createDefaultSettings()
  const legacyValues = {}
  for (const key of legacyKeys) {
    const value = readPreference(key)
    if (value) legacyValues[key] = parsePreference(value, defaults[key])
  }
  if (!Object.keys(legacyValues).length) return defaults

  const migrated = { ...defaults, ...legacyValues }
  writePreference('baseConfig', migrated)
  for (const key of legacyKeys) removePreference(key)
  return migrated
}

export const useSettings = defineStore('userSetting', () => {
  const baseConfig = reactive({ ...createDefaultSettings(), ...loadBaseConfig() })
  const keyConfig = ref(readPreference('keyConfig', {}))
  const getHomeApiOptions = computed(() =>
    baseConfig.homeOption.map((id) => providerLabels.get(id)).filter(Boolean),
  )

  function saveBaseConfig(updates) {
    Object.assign(baseConfig, updates)
    writePreference('baseConfig', baseConfig)
  }

  function saveBaseConfigByKey(key, value) {
    saveBaseConfig({ [key]: value })
  }

  function saveKeyConfig(credentials) {
    keyConfig.value = credentials
    writePreference('keyConfig', credentials)
  }

  function getKeyByTag(provider) {
    return keyConfig.value[provider] ?? {}
  }

  function reset() {
    removePreference('baseConfig')
    removePreference('keyConfig')
    Object.assign(baseConfig, createDefaultSettings())
    keyConfig.value = {}
  }

  return {
    baseConfig,
    keyConfig,
    getHomeApiOptions,
    saveBaseConfig,
    saveBaseConfigByKey,
    saveKeyConfig,
    getKeyByTag,
    reset,
  }
})
