import React, { useRef } from 'react';
import { ArrowRight, Check, MousePointerClick, Pencil, Trash2 } from 'lucide-react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import './KeyboardShortcutPanel.css';

interface KeyboardShortcutPanelProps {
  visible: boolean;
  onClose: () => void;
}

export function KeyboardShortcutPanel({ visible, onClose }: KeyboardShortcutPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, { active: visible, onClose });

  if (!visible) return null;

  return (
    <div className="shortcut-panel-overlay" data-testid="shortcut-panel-overlay" onClick={onClose}>
      <div
        ref={panelRef}
        className="shortcut-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-panel-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="shortcut-panel-title">操作指引</h3>
        <div className="shortcut-columns">
          <div className="shortcut-section">
            <h4>快捷键</h4>
            <div className="shortcut-item">
              <span className="shortcut-label">切换视图</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">Ctrl</span>
                <span className="shortcut-key">E</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">搜索</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">Ctrl</span>
                <span className="shortcut-key">F</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">清空搜索</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">Esc</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">聚焦 / 提交任务</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">Ctrl</span>
                <span className="shortcut-key">Enter</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">日历上一页</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">Alt</span>
                <span className="shortcut-key">←</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">日历下一页</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">Alt</span>
                <span className="shortcut-key">→</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">日历回到今天</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">Alt</span>
                <span className="shortcut-key">T</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">操作指引</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">?</span>
              </div>
            </div>
          </div>
          <div className="shortcut-section">
            <h4>任务操作</h4>
            <div className="shortcut-item">
              <span className="shortcut-label">移动焦点</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">↑</span>
                <span className="shortcut-key">↓</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">完成 / 取消完成</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">Space</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">编辑标题</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">Enter</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">编辑描述</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">Shift</span>
                <span className="shortcut-key">Enter</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">删除（可撤销）</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">Delete</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">设置日期</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">D</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">添加子任务</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">A</span>
              </div>
            </div>
            <div className="shortcut-item">
              <span className="shortcut-label">折叠 / 展开</span>
              <div className="shortcut-keys">
                <span className="shortcut-key">←</span>
                <span className="shortcut-key">→</span>
              </div>
            </div>
          </div>
          <div className="shortcut-section">
            <h4>手势操作</h4>
            <div className="gesture-item">
              <div className="gesture-icon complete">
                <Check size={12} />
              </div>
              <span className="gesture-label">右上 → 完成</span>
            </div>
            <div className="gesture-item">
              <div className="gesture-icon delete">
                <Trash2 size={12} />
              </div>
              <span className="gesture-label">右下 → 删除</span>
            </div>
            <div className="gesture-item">
              <div className="gesture-icon edit">
                <Pencil size={12} />
              </div>
              <span className="gesture-label">双击 → 编辑标题/描述</span>
            </div>
            <div className="gesture-item">
              <div className="gesture-icon drag">
                <ArrowRight size={12} />
              </div>
              <span className="gesture-label">拖拽 → 分配日期</span>
            </div>
            <div className="gesture-item">
              <div className="gesture-icon drag">
                <MousePointerClick size={12} />
              </div>
              <span className="gesture-label">鼠标右键滑动（备用）</span>
            </div>
          </div>
        </div>
        <div className="shortcut-panel-close">
          <button type="button" onClick={onClose}>关闭 (Esc)</button>
        </div>
      </div>
    </div>
  );
}
