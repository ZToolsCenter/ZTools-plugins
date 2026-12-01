import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { isEqual } from 'lodash-es'
import { namingModes } from './naming-modes'
import { readPreference, removePreference, writePreference } from './preferences'
import { useSession } from './session'
import { useSettings } from './settings'

const storageKey = 'namingModeConfig'
const modeByName = new Map(namingModes.map((mode) => [mode.name, mode]))
const namingCodes = namingModes.map(({ keyConfig }) => keyConfig.code)

function defaultModes() {
  return namingModes.map(({ name, remark, label, keyConfig }) => ({
    name,
    remark,
    label,
    keyConfig,
    enable: true,
    keyEnable: true,
    anyKeyEnable: false,
  }))
}

function loadModes() {
  const saved = readPreference(storageKey, null)
  if (!Array.isArray(saved)) return defaultModes()
  return saved.flatMap((mode) => {
    const definition = modeByName.get(mode?.name)
    return definition ? [{ ...mode, keyConfig: definition.keyConfig }] : []
  })
}

function syncNamingCommands(modes) {
  const host = window.ztools
  if (!host) return

  const desired = new Map()
  for (const { keyEnable, anyKeyEnable, keyConfig } of modes) {
    const { code, explain } = keyConfig
    const cmds = [...(keyEnable ? keyConfig.cmds : []), ...(anyKeyEnable ? keyConfig.anyCmds : [])]
    desired.set(code, cmds.length ? { code, explain, label: '易翻翻译', cmds } : null)
  }

  let registered
  try {
    const features = host.getFeatures?.(namingCodes)
    if (Array.isArray(features)) {
      registered = new Map(features.map((feature) => [feature.code, feature]))
    }
  } catch {}

  for (const [code, feature] of desired) {
    if (!feature) continue
    const current = registered?.get(code)
    if (current &&
        current.label === feature.label &&
        current.explain === feature.explain &&
        isEqual(current.cmds, feature.cmds)) continue

    try {
      host.setFeature(JSON.parse(JSON.stringify(feature)))
    } catch {}
  }

  for (const code of namingCodes) {
    if (desired.get(code) || (registered && !registered.has(code))) continue
    try {
      host.removeFeature(code)
    } catch {}
  }
}

export const useNamingSettings = defineStore('nameSetting', () => {
  const modes = ref(loadModes())

  function save(nextModes) {
    modes.value = nextModes
    writePreference(storageKey, modes.value)
    syncNamingCommands(modes.value)
  }

  function reset() {
    removePreference(storageKey)
    save(defaultModes())
  }

  syncNamingCommands(modes.value)
  return { modes, save, reset }
})

function toVariableName(text = '', style = 'camelCase') {
  const mode = modeByName.get(style)
  if (!text || !mode) return text

  const separator = text.includes('\r\n') ? '\r\n' : text.includes('\r') ? '\r' : '\n'
  return text
    .split(separator)
    .map((line) => mode.handle(line))
    .join(separator)
}

export function useNamingMode(openSettings) {
  const settings = useSettings()
  const namingSettings = useNamingSettings()
  const namingEnabled = computed(() => settings.baseConfig.codeMode)
  const availableNamingStyles = computed(() => namingSettings.modes.filter((mode) => mode.enable))
  const selectedStyle = ref('')
  const namingStyle = computed({
    get() {
      const activeStyle = availableNamingStyles.value.find((mode) => mode.name === selectedStyle.value)
      return activeStyle?.name ?? availableNamingStyles.value[0]?.name
    },
    set(style) {
      selectedStyle.value = style
    },
  })

  function formatResultName() {
    return toVariableName(useSession().translatedText, namingStyle.value)
  }

  function handleNamingCommand(code) {
    if (code === 'codeMode__setting') {
      openSettings()
    } else if (/^codeMode__/.test(code)) {
      settings.saveBaseConfigByKey('codeMode', true)
      namingStyle.value = code.split('__')[1]
    } else {
      settings.saveBaseConfigByKey('codeMode', false)
    }
  }

  return {
    namingEnabled,
    namingStyle,
    availableNamingStyles,
    formatResultName,
    handleNamingCommand,
    toVariableName,
  }
}
