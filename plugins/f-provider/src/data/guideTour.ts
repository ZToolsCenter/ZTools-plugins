/**
 * 新手指南引导的步骤与页面类型。
 *
 * 引导浮层（components/GuideTour.vue）按本文件逐步展示；需要高亮的目标元素
 * 一律通过 `data-tour` 属性锚定，锚点与所属组件登记在 scripts/tour-selectors.json，
 * 并由 scripts/test-tour.mjs 校验，避免改版后选择器悄悄失效。
 */

/** 引导结构版本：步骤或锚点发生结构变化时递增，让已看过的用户重新看到新引导。 */
export const GUIDE_TOUR_VERSION = 'v1'

/** 引导过程中可以切换到的页面。 */
export type GuideTourPage = 'recognize' | 'translate' | 'history' | 'settings'

/** 新手指南页可跳转的目标：工作页、设置的两个分类，以及常见问题。 */
export type GuideLink = GuideTourPage | 'services' | 'preferences' | 'faq'

/** 单步引导的展示方式：居中欢迎卡、带高亮目标的提示卡、居中结束卡。 */
export type GuideTourVariant = 'intro' | 'spot' | 'outro'

export interface GuideTourStep {
  /** 步骤唯一标识，用于测试与锚点登记。 */
  id: string
  /** 该步骤所在的工作页；为空表示停留在当前页。 */
  page?: GuideTourPage
  /** 高亮目标的 data-tour 值；为空表示居中卡片，不遮挡页面。 */
  target?: string
  /** 提示卡片相对目标的首选方位，空间不足时自动翻到另一侧。 */
  placement?: 'top' | 'bottom'
  /** 展示方式。 */
  variant: GuideTourVariant
  /** 标题与正文，正文中的 {mod} 会替换为当前平台的修饰键。 */
  title: string
  body: string
  /** 补充说明，以左侧定位线弱化显示。 */
  hint?: string
  /** 主按钮文案，默认「下一步」。 */
  primary?: string
  /** 左侧辅助按钮文案；intro 默认「跳过引导」，outro 默认「再看一遍」。 */
  secondary?: string
}

/** 8 步引导：欢迎 → 识别页三处 → 翻译 → 历史 → 设置 → 完成。 */
export const GUIDE_TOUR_STEPS: readonly GuideTourStep[] = [
  {
    id: 'welcome',
    variant: 'intro',
    title: '欢迎使用 ZTools 提供商',
    body: '识别图片里的文字、公式和表格，翻译文字，还能把选中的文本变成代码命名。\n接下来看 6 个常用位置，大约半分钟。',
    hint: '按 Esc 可随时退出，之后在顶部「新手指南」里重看。',
    primary: '开始了解',
    secondary: '跳过引导'
  },
  {
    id: 'recognize-source',
    page: 'recognize',
    target: 'recognize-source',
    placement: 'bottom',
    variant: 'spot',
    title: '放入一张图片',
    body: '把图片拖进窗口，按 {mod} + V 粘贴，或点「截图识别」「选择图片」。',
    hint: '识别页支持文字、公式和表格三种内容。'
  },
  {
    id: 'recognize-modes',
    page: 'recognize',
    target: 'recognize-modes',
    placement: 'bottom',
    variant: 'spot',
    title: '选择识别内容与方式',
    body: '先选文字、公式或表格，再在右侧选择识别方式。本机引擎离线可用；AI 识别需先在服务管理里选择视觉模型。',
    hint: '本机引擎可在「服务管理」下载，RapidOCR 约 32 MB。'
  },
  {
    id: 'recognize-result',
    page: 'recognize',
    target: 'recognize-result',
    placement: 'top',
    variant: 'spot',
    title: '校对、翻译或复制',
    body: '识别结果会显示在这里。可以切换段落或逐行校对，鼠标移到某一行，原图会同步高亮。',
    hint: '底栏可复制全部，或把全文、选中内容带入翻译。'
  },
  {
    id: 'translate-controls',
    page: 'translate',
    target: 'translate-controls',
    placement: 'bottom',
    variant: 'spot',
    title: '原文、服务与译文',
    body: '上方输入或粘贴原文，中间切换翻译服务和语言，下方查看译文。开启「自动翻译」后，停止输入 1 秒就会翻译。',
    hint: '按 {mod} + Enter 可以立即翻译。'
  },
  {
    id: 'history-toolbar',
    page: 'history',
    target: 'history-toolbar',
    placement: 'bottom',
    variant: 'spot',
    title: '回看识别和翻译记录',
    body: '每次识别和翻译都会自动保存在这里。可以按类型筛选，或搜索识别内容、原文和译文；删除后 6 秒内可撤销。',
    hint: '历史里的表格只读，修改请回到识别页。'
  },
  {
    id: 'settings-tabs',
    page: 'settings',
    target: 'settings-tabs',
    placement: 'bottom',
    variant: 'spot',
    title: '按需配置',
    body: '在「服务管理」下载本机引擎、配置翻译服务和图片传输；在「使用偏好」调整窗口高度、框内字号和默认显示方式。',
    hint: '没安装本机引擎时，识别页会提示下载。'
  },
  {
    id: 'outro',
    variant: 'outro',
    title: '可以开始了',
    body: '回到识别页，拖入一张图片试试。之后随时可以从顶部「新手指南」重看引导、查看准备清单和快捷键。',
    primary: '开始使用',
    secondary: '再看一遍'
  }
]
