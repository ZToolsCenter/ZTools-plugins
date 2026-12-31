/** 待办分组：待处理、已完成与全部。 */
export type GroupId = 'pending' | 'done' | 'all'

/** 「全部」分组的排序字段：创建时间或完成时间。 */
export type AllSortKey = 'created' | 'completed'

/** 已完成列表的时间分区。 */
export type DoneSection = 'recent' | 'older'

/** 单条待办任务。 */
export interface TodoItem {
  /** 任务唯一标识，由前端生成，只包含小写字母、数字和中划线。 */
  id: string
  /** 任务文本，保留换行，去除首尾空白后非空。 */
  text: string
  /** 是否已完成；完成后自动归入已完成分组。 */
  done: boolean
  /** 创建时间戳（毫秒）。 */
  createdAt: number
  /** 完成时间戳（毫秒）；未完成或旧版本遗留数据为 null。 */
  completedAt: number | null
  /** 父待办 id；根节点与旧版本遗留数据为 null。 */
  parentId: string | null
}

/** 用户可调整的显示设置。 */
export interface TodoSettings {
  /** 是否按 Markdown 渲染任务文本。 */
  renderMarkdown: boolean
  /** 是否显示任务创建时间。 */
  showCreatedAt: boolean
  /** 是否在已完成任务上显示完成时间。 */
  showCompletedAt: boolean
  /** 已完成列表是否按「近三天 / 更早」分区。 */
  groupDoneByDate: boolean
  /** 复制所有子分支下的待办时是否分行输出（true：每项一行；false：多行合并）。 */
  copySubtreeMultiline: boolean
}

/** 持久化的完整状态。 */
export interface TodoState {
  version: 2
  items: TodoItem[]
  settings: TodoSettings
}
