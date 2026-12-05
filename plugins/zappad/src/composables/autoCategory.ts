/**
 * 自动分类规则
 * 用于「扫描添加」时推断分组，也用于「一键整理」
 */
import type { LaunchItem } from '../types'

interface Rule {
  re: RegExp
  category: string
}

// 顺序即优先级：先命中先生效
const RULES: Rule[] = [
  {
    re: /chatgpt|openai|claude|anthropic|copilot|cursor|kimi|moonshot|豆包|doubao|文心|通义|千问|qwen|deepseek|gemini|perplexity|midjourney|stable ?diffusion|ollama|lm ?studio|chatbox|cherry ?studio|\btrae\b|grok|mistral|llama|huggingface|智谱|chatglm|星火|即梦|可灵|suno|minimax/,
    category: 'ai',
  },
  {
    re: /vscode|code|studio|visual|git|python|java|node|docker|terminal|powershell|cmd|postman|apifox|navicat|dbeaver|xshell|winscp|hbuilder|idea|pycharm|webstorm|sublime|notepad\+\+|vim|emacs|goland|clion|unity|unreal|eclipse|sourcetree|github|gitlab|mysql|redis|mongodb|ssh|ftp|开发|编程|调试/,
    category: 'dev',
  },
  {
    re: /photoshop|illustrator|figma|sketch|blender|coreldraw|cad|3dsmax|3ds max|maya|paint|gimp|inkscape|canva|剪映|capcut|premiere|after effects|设计|绘图|剪辑|美图/,
    category: 'design',
  },
  {
    re: /word|excel|powerpoint|wps|office|pdf|notion|obsidian|onenote|evernote|印象笔记|foxit|acrobat|钉钉|飞书|feishu|lark|企业微信|邮箱|mail|outlook|翻译|词典|有道|石墨|腾讯文档|zoom|teams|会议/,
    category: 'office',
  },
  {
    re: /music|video|player|steam|game|游戏|音乐|视频|影视|bilibili|哔哩|cloudmusic|网易云|qq|wechat|微信|telegram|potplayer|vlc|抖音|快手|爱奇艺|优酷|腾讯视频|obs/,
    category: 'entertainment',
  },
  {
    re: /driver|驱动|tool|工具|clean|清理|zip|rar|7-zip|bandizip|压缩|杀毒|安全|huorong|火绒|电脑管家|360|nvidia|amd|intel|realtek|磁盘|分区|备份|系统|更新|设置|control|snipaste|截图/,
    category: 'system',
  },
]

/** 按名称与路径推断分类 id */
export function guessCategory(name: string, targetPath: string): string {
  const text = `${name} ${targetPath}`.toLowerCase()
  for (const rule of RULES) {
    if (rule.re.test(text)) return rule.category
  }
  return 'other'
}

/** 结合应用类型推断分类：URL 优先用域名判断 */
export function guessCategoryForItem(item: LaunchItem): string {
  if (item.type === 'url') {
    try {
      const host = new URL(item.path).hostname.replace(/^www\./, '')
      const byHost = guessCategory(item.name, host)
      if (byHost !== 'other') return byHost
    } catch {
      // 非法 URL，退回按文本判断
    }
  }
  return guessCategory(item.name, item.path)
}
