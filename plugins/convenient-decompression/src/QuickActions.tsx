import ContextMenuCard from './ContextMenu'
import { IconGear, IconKey } from './icons'
import type { SettingsSection } from './SettingsPanel'

interface QuickActionsProps {
  onOpenSettings: (section: SettingsSection) => void
  /** 已保存密码条数，用于在入口上提示 */
  passwordCount?: number
  /** 常驻的新建任务入口：随时选文件/文件夹，不影响已有任务 */
  onNewExtract: () => void
  onNewCompress: (kind: 'file' | 'dir') => void
}

/**
 * 首屏快捷区：新建任务、设置、密码管理、导入导出与右键菜单状态。
 * 不依赖是否已选择文件，打开插件就能看到并直接操作。
 */
export default function QuickActions({
  onOpenSettings,
  passwordCount = 0,
  onNewExtract,
  onNewCompress
}: QuickActionsProps) {
  return (
    <div className="quick">
      <div className="quick-head">
        <span>快捷入口</span>
        <span className="quick-hint">无需先选文件，已有任务在跑也可以继续新建</span>
      </div>
      <div className="quick-row">
        <button className="btn btn-sm btn-primary" onClick={onNewExtract}>
          新建解压
        </button>
        <button className="btn btn-sm" onClick={() => onNewCompress('file')}>
          新建压缩
        </button>
        <button className="btn btn-sm" onClick={() => onNewCompress('dir')}>
          压缩文件夹
        </button>
        <button className="btn btn-sm" onClick={() => onOpenSettings('general')}>
          <IconGear /> 设置与引擎
        </button>
        <button className="btn btn-sm" onClick={() => onOpenSettings('password')}>
          <IconKey /> 密码管理{passwordCount ? ` · ${passwordCount}` : ''}
        </button>
        <button className="btn btn-sm" onClick={() => onOpenSettings('backup')}>
          导入 / 导出
        </button>
        <ContextMenuCard compact />
      </div>
    </div>
  )
}
