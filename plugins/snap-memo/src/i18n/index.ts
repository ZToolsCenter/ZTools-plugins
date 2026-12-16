import { ref } from 'vue'
import type { Settings } from '../core/types'
import { zhCN, type Dict } from './zh-CN'
import { enUS } from './en-US'

const dictionaries: Record<Settings['locale'], Dict> = { 'zh-CN': zhCN, 'en-US': enUS }
const locale = ref<Settings['locale']>('zh-CN')

/** 由设置同步当前语言，组件渲染和计算属性会自动追踪取词时的依赖。 */
export function setLocale(value: Settings['locale']): void {
  locale.value = value
}

/** 按点路径查找文案，缺失的键原样返回。变量值仅插入一次，保留用户输入的 $ 和花括号。 */
export function t(key: string, vars?: Record<string, string | number>): string {
  let text: unknown = dictionaries[locale.value]
  for (const part of key.split('.')) {
    text = (text as Record<string, unknown>)?.[part]
  }
  if (typeof text !== 'string') return key
  if (!vars) return text
  return text.replace(/\{(\w+)\}/g, (match, name: string) => String(vars[name] ?? match))
}
