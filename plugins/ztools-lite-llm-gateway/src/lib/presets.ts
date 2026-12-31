import type { AuthMode, Protocol } from './types'

export interface VendorPreset {
  id: string
  name: string
  protocol: Protocol
  apiBase: string
  authMode: AuthMode
  hint?: string
  aliases?: string[]
}

export const VENDOR_PRESETS: VendorPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    apiBase: 'https://api.openai.com/v1',
    authMode: 'api_key',
    aliases: ['gpt', 'chatgpt', 'oai'],
  },
  {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    protocol: 'anthropic',
    apiBase: 'https://api.anthropic.com',
    authMode: 'api_key',
    aliases: ['claude', '克劳德'],
  },
  {
    id: 'google',
    name: 'Google Gemini',
    protocol: 'gemini',
    apiBase: 'https://generativelanguage.googleapis.com/v1beta',
    authMode: 'api_key',
    aliases: ['gemini', '谷歌', 'gemini ai'],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    apiBase: 'https://api.deepseek.com/v1',
    authMode: 'api_key',
    aliases: ['ds', '深度求索'],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    protocol: 'openai',
    apiBase: 'https://openrouter.ai/api/v1',
    authMode: 'api_key',
    aliases: ['or', 'router'],
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    protocol: 'openai',
    apiBase: 'https://api.siliconflow.cn/v1',
    authMode: 'api_key',
    aliases: ['硅基', '硅基流动', 'silicon', 'sf'],
  },
  {
    id: 'dashscope',
    name: '通义千问 DashScope',
    protocol: 'openai',
    apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    authMode: 'api_key',
    aliases: ['通义', '通义千问', 'qwen', '阿里', 'aliyun'],
  },
  {
    id: 'zhipu',
    name: '智谱 BigModel',
    protocol: 'openai',
    apiBase: 'https://open.bigmodel.cn/api/paas/v4',
    authMode: 'api_key',
    aliases: ['智谱', 'glm', 'bigmodel'],
  },
  {
    id: 'moonshot',
    name: 'Moonshot Kimi',
    protocol: 'openai',
    apiBase: 'https://api.moonshot.cn/v1',
    authMode: 'api_key',
    aliases: ['kimi', '月之暗面'],
  },
  {
    id: 'groq',
    name: 'Groq',
    protocol: 'openai',
    apiBase: 'https://api.groq.com/openai/v1',
    authMode: 'api_key',
    aliases: ['groq cloud'],
  },
  {
    id: 'xai',
    name: 'xAI Grok',
    protocol: 'openai',
    apiBase: 'https://api.x.ai/v1',
    authMode: 'api_key',
    aliases: ['grok', 'xai'],
  },
  {
    id: 'together',
    name: 'Together AI',
    protocol: 'openai',
    apiBase: 'https://api.together.xyz/v1',
    authMode: 'api_key',
    aliases: ['together ai', 'tog'],
  },
  {
    id: 'ollama',
    name: 'Ollama（本地）',
    protocol: 'openai',
    apiBase: 'http://localhost:11434/v1',
    authMode: 'none',
    aliases: ['local', '本地', 'lm'],
    hint: 'Ollama 默认无需 API Key；请填写模型名，例如 qwen2.5:7b。',
  },
  {
    id: 'custom',
    name: '自定义 / OpenAI 兼容',
    protocol: 'openai',
    apiBase: '',
    authMode: 'api_key',
    aliases: ['自定义', '兼容', 'compatible', 'other'],
    hint: 'API Base 需要包含版本前缀（如 /v1），网关会直接拼接 /chat/completions 等路径。',
  },
]

export function getVendorPreset(id: string): VendorPreset | undefined {
  return VENDOR_PRESETS.find((p) => p.id === id)
}

export const STRATEGY_OPTIONS: Array<{ value: '' | 'weighted' | 'priority' | 'cooldown' | 'latency'; label: string }> = [
  { value: '', label: '继承默认策略' },
  { value: 'priority', label: '优先级（权重从高到低）' },
  { value: 'weighted', label: '加权随机（按权重分流）' },
  { value: 'cooldown', label: '冷却优先（避开冷却目标）' },
  { value: 'latency', label: '延迟优先（EWMA 最低延迟）' },
]

export const PROTOCOL_OPTIONS: Array<{ value: Protocol; label: string }> = [
  { value: 'openai', label: 'OpenAI 兼容（/chat/completions）' },
  { value: 'anthropic', label: 'Anthropic Messages（/v1/messages）' },
  { value: 'gemini', label: 'Google Gemini（generateContent）' },
]
