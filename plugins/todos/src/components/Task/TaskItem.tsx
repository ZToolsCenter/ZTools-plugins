import React, { useRef, useEffect, useState } from 'react';
import { Task } from '../../types';
import { formatTaskDates } from '../../utils/taskUtils';
import { getPriorityLabel, getTaskColor } from '../../utils/colorUtils';
import { useTaskColorMode } from '../../context/AppContext';
import { useTasks } from '../../hooks/useTasks';
import './Task.css';

interface TaskItemProps {
  task: Task;
  onComplete: (taskId: string) => void;
  onDelete: (taskId: string) => void;
  onDragStart?: (taskId: string) => void;
  onDragEnd?: () => void;
  showDates?: boolean;
  isOverdue?: boolean;
  isToday?: boolean;
  isHighlighted?: boolean;
  isSelected?: boolean;
  onHover?: (taskId: string | null) => void;
  onSelect?: (taskId: string) => void;
  /** 子任务进度，有子任务时才传 */
  subtaskDone?: number;
  subtaskTotal?: number;
  /** roving tabindex：当前唯一进入 Tab 序列的任务 */
  tabStopTaskId?: string | null;
  /** 任务行获得焦点（键盘进入任务列表） */
  onFocusTask?: (taskId: string) => void;
  /** 打开排期弹层（D 键） */
  onOpenDatePicker?: (taskId: string) => void;
}

export const TaskItem = React.memo(function TaskItem({
  task,
  onComplete,
  onDelete,
  showDates = true,
  isOverdue = false,
  isToday = false,
  isHighlighted,
  isSelected,
  onHover,
  onSelect,
  subtaskDone,
  subtaskTotal,
  tabStopTaskId,
  onFocusTask,
  onOpenDatePicker
}: TaskItemProps) {
  const { updateTask } = useTasks();
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState('');
  const [isEditingDesc, setIsEditingDesc] = useState(false);
  const [editDescValue, setEditDescValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const descInputRef = useRef<HTMLTextAreaElement>(null);
  const lastClickRef = useRef(0);
  const suppressSelectRef = useRef(false);
  const suppressDescSelectRef = useRef(false);
  const pointerDownRef = useRef(false);
  const restoreTitleFocusRef = useRef(false);
  const restoreDescFocusRef = useRef(false);

  const colorMode = useTaskColorMode();
  const taskColor = getTaskColor(task, colorMode);
  const priorityLabel = getPriorityLabel(task.priority);
  const itemRef = useRef<HTMLDivElement>(null);
  const callbacksRef = useRef({ onComplete, onDelete });
  callbacksRef.current = { onComplete, onDelete };

  const startTitleEdit = () => {
    setEditValue(task.title);
    setIsEditing(true);
  };

  const handleTitleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    startTitleEdit();
  };

  const startDescEdit = () => {
    setEditDescValue(task.description || '');
    setIsEditingDesc(true);
  };

  const handleTitleClick = (e: React.MouseEvent) => {
    const now = Date.now();
    if (now - lastClickRef.current < 400) {
      suppressSelectRef.current = true;
    }
    lastClickRef.current = now;
  };

  const commitEdit = (restoreFocus = false) => {
    const trimmed = editValue.trim();
    if (trimmed && trimmed !== task.title) {
      updateTask(task.id, { title: trimmed });
    }
    if (restoreFocus) {
      restoreTitleFocusRef.current = true;
    }
    setIsEditing(false);
  };

  const cancelEdit = (restoreFocus = false) => {
    if (restoreFocus) {
      restoreTitleFocusRef.current = true;
    }
    setIsEditing(false);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      commitEdit(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelEdit(true);
    }
  };

  const handleDescDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    startDescEdit();
  };

  const handleDescClick = (e: React.MouseEvent) => {
    const now = Date.now();
    if (now - lastClickRef.current < 400) {
      suppressDescSelectRef.current = true;
    }
    lastClickRef.current = now;
  };

  const commitDescEdit = (restoreFocus = false) => {
    const trimmed = editDescValue.trim();
    if (trimmed !== (task.description || '')) {
      updateTask(task.id, { description: trimmed || undefined });
    }
    if (restoreFocus) {
      restoreDescFocusRef.current = true;
    }
    setIsEditingDesc(false);
  };

  const cancelDescEdit = (restoreFocus = false) => {
    if (restoreFocus) {
      restoreDescFocusRef.current = true;
    }
    setIsEditingDesc(false);
  };

  const handleDescKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelDescEdit(true);
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.stopPropagation();
      commitDescEdit(true);
    }
  };

  const handleItemKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, [contenteditable="true"]')) {
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }

    switch (e.key) {
      case ' ':
        e.preventDefault();
        e.stopPropagation();
        onComplete(task.id);
        break;
      case 'Enter':
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          startDescEdit();
        } else {
          startTitleEdit();
        }
        break;
      case 'Delete':
        e.preventDefault();
        e.stopPropagation();
        onDelete(task.id);
        break;
      case 'd':
      case 'D':
        e.preventDefault();
        e.stopPropagation();
        onOpenDatePicker?.(task.id);
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  useEffect(() => {
    if (isEditingDesc && descInputRef.current) {
      descInputRef.current.focus();
      descInputRef.current.select();
    }
  }, [isEditingDesc]);

  // 提交 / 取消行内编辑后把焦点还给任务行
  useEffect(() => {
    if (!isEditing && restoreTitleFocusRef.current) {
      restoreTitleFocusRef.current = false;
      itemRef.current?.focus();
    }
  }, [isEditing]);

  useEffect(() => {
    if (!isEditingDesc && restoreDescFocusRef.current) {
      restoreDescFocusRef.current = false;
      itemRef.current?.focus();
    }
  }, [isEditingDesc]);

  useEffect(() => {
    const item = itemRef.current;
    if (!item) return;

    let active = false;

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 2 || active) return;
      e.preventDefault();
      e.stopPropagation();
      active = true;

      const rect = item.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const threshold = 40;

      const clone = item.cloneNode(true) as HTMLDivElement;
      const bar = clone.querySelector('.priority-indicator') as HTMLElement;
      const rootStyle = window.getComputedStyle(document.documentElement);
      const paperColor = rootStyle.getPropertyValue('--paper').trim();
      const borderLight = rootStyle.getPropertyValue('--color-border-light').trim();
      if (bar) bar.style.background = taskColor;
      Object.assign(clone.style, {
        position: 'fixed',
        left: rect.x + 'px',
        top: rect.y + 'px',
        width: rect.width + 'px',
        height: rect.height + 'px',
        zIndex: '9999',
        pointerEvents: 'none',
        margin: '0',
        background: paperColor,
        borderColor: borderLight,
        willChange: 'transform',
      });
      document.body.appendChild(clone);
      item.style.opacity = '0.3';

      const actionLabel = document.createElement('div');
      actionLabel.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:10000;pointer-events:none;font-size:16px;font-weight:700;padding:12px 32px;white-space:nowrap;border-radius:10px;opacity:0;background:red;color:white;';
      document.body.appendChild(actionLabel);

      const cloneLabel = document.createElement('div');
      cloneLabel.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700;letter-spacing:1px;pointer-events:none;';
      clone.appendChild(cloneLabel);

      let raf: number | null = null;
      let pendingDx = 0;
      let pendingDy = 0;
      let lastTrend: 'left' | 'right' | null = null;

      const flush = () => {
        raf = null;
        const dx = pendingDx;
        const dy = pendingDy;

        const committedRight = dx > threshold;
        const committedLeft = dx < -threshold;

        // Determine label
        let label = '';
        let labelColor = '';
        let labelBg = '';
        let labelBorder = '';

        if (committedRight) {
          if (lastTrend === 'left') {
            label = '↩ 取消完成';
            labelColor = '#f59e0b';
            labelBg = 'rgba(245,158,11,0.15)';
            labelBorder = '1px solid rgba(245,158,11,0.3)';
          } else {
            label = '✓ 完成';
            labelColor = '#10b981';
            labelBg = 'rgba(16,185,129,0.15)';
            labelBorder = '1px solid rgba(16,185,129,0.3)';
          }
        } else if (committedLeft) {
          if (lastTrend === 'right') {
            label = '↩ 取消删除';
            labelColor = '#f59e0b';
            labelBg = 'rgba(245,158,11,0.15)';
            labelBorder = '1px solid rgba(245,158,11,0.3)';
          } else {
            label = '✕ 删除';
            labelColor = '#e11d48';
            labelBg = 'rgba(225,29,72,0.15)';
            labelBorder = '1px solid rgba(225,29,72,0.3)';
          }
        }

        const showLabel = !!label;

        // Clone visual based on dx (smooth)
        if (dx > 2) {
          const p = Math.min(dx / threshold, 1);
          clone.style.background = `rgba(16,185,129,${0.05 + p * 0.35})`;
          clone.style.borderColor = `rgba(16,185,129,${0.15 + p * 0.5})`;
          clone.style.opacity = '1';
          clone.style.transform = `translate(${dx}px,${dy}px)`;
          if (bar) bar.style.background = '#10b981';
        } else if (dx < -2) {
          const p = Math.min(-dx / threshold, 1);
          clone.style.opacity = String(1 - p * 0.3);
          clone.style.transform = `translate(${dx}px,${dy}px) scale(${1 - p * 0.1})`;
          clone.style.borderColor = borderLight;
          if (bar) bar.style.background = taskColor;
        } else {
          clone.style.background = paperColor;
          clone.style.borderColor = borderLight;
          clone.style.opacity = '1';
          clone.style.transform = `translate(${dx}px,${dy}px)`;
          if (bar) bar.style.background = taskColor;
        }

        // Labels
        actionLabel.textContent = label;
        actionLabel.style.opacity = showLabel ? '1' : '0';
        actionLabel.style.color = labelColor;
        actionLabel.style.background = labelBg;
        actionLabel.style.border = labelBorder;

        cloneLabel.textContent = label;
        cloneLabel.style.color = labelColor;
        cloneLabel.style.opacity = showLabel ? '1' : '0';
      };

      const onMouseMove = (e: MouseEvent) => {
        const newDx = e.clientX - startX;
        const delta = newDx - pendingDx;
        if (Math.abs(delta) > 5) {
          lastTrend = delta > 0 ? 'right' : 'left';
        }
        pendingDx = newDx;
        pendingDy = e.clientY - startY;
        if (raf === null) {
          raf = requestAnimationFrame(flush);
        }
      };

      const onMouseUp = (e: MouseEvent) => {
        if (raf !== null) cancelAnimationFrame(raf);
        const dx = e.clientX - startX;
        const { onComplete, onDelete } = callbacksRef.current;

        // Only fire if past threshold AND not reversing
        if (dx > threshold && lastTrend !== 'left' && onComplete) onComplete(task.id);
        else if (dx < -threshold && lastTrend !== 'right' && onDelete) onDelete(task.id);

        clone.remove();
        actionLabel.remove();
        item.style.opacity = '';
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
        document.removeEventListener('mousedown', onCancelMouseDown);
        document.removeEventListener('keydown', onKeyDown);
        active = false;
      };

      const onCancelMouseDown = (e: MouseEvent) => {
        if (e.button !== 2) {
          e.preventDefault();
          e.stopPropagation();
          if (raf !== null) cancelAnimationFrame(raf);
          clone.remove();
          actionLabel.remove();
          item.style.opacity = '';
          document.removeEventListener('mousemove', onMouseMove);
          document.removeEventListener('mouseup', onMouseUp);
          document.removeEventListener('mousedown', onCancelMouseDown);
          document.removeEventListener('keydown', onKeyDown);
          active = false;
        }
      };

      const onKeyDown = (e: KeyboardEvent) => {
        e.preventDefault();
        if (raf !== null) cancelAnimationFrame(raf);
        clone.remove();
        actionLabel.remove();
        item.style.opacity = '';
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
        document.removeEventListener('mousedown', onCancelMouseDown);
        document.removeEventListener('keydown', onKeyDown);
        active = false;
      };

      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
      document.addEventListener('mousedown', onCancelMouseDown);
      document.addEventListener('keydown', onKeyDown);
    };

    item.addEventListener('mousedown', onMouseDown);
    const onContextMenu = (e: Event) => { if (active) e.preventDefault(); };
    item.addEventListener('contextmenu', onContextMenu);
    return () => {
      item.removeEventListener('mousedown', onMouseDown);
      item.removeEventListener('contextmenu', onContextMenu);
    };
  }, [task.id]);

  return (
    <div
      ref={itemRef}
      data-task-id={task.id}
      role="listitem"
      tabIndex={task.id === tabStopTaskId ? 0 : -1}
      aria-label={`${task.title}${task.status === 'done' ? '，已完成' : ''}`}
      aria-current={isSelected ? 'true' : undefined}
      className={`task-item ${task.status === 'done' ? 'completed' : ''} ${isOverdue ? 'overdue' : ''} ${isToday ? 'today' : ''} ${isHighlighted ? 'highlighted' : ''} ${isSelected ? 'selected' : ''}`}
      onPointerDown={() => {
        pointerDownRef.current = true;
        window.setTimeout(() => {
          pointerDownRef.current = false;
        }, 0);
      }}
      onFocus={(e) => {
        if (e.target !== e.currentTarget) {
          return;
        }
        const fromPointer = pointerDownRef.current;
        pointerDownRef.current = false;
        if (!fromPointer) {
          onFocusTask?.(task.id);
        }
      }}
      onKeyDown={handleItemKeyDown}
      onClick={(e) => {
        if (e.button !== 0) return;
        if (suppressSelectRef.current) {
          suppressSelectRef.current = false;
          return;
        }
        onSelect?.(task.id);
      }}
      onMouseEnter={() => onHover?.(task.id)}
      onMouseLeave={() => onHover?.(null)}
      style={{ '--task-color': taskColor } as React.CSSProperties}
    >
      <div
        className="priority-indicator"
        style={{ backgroundColor: taskColor }}
        role="img"
        aria-label={`优先级：${priorityLabel}`}
        title={`优先级：${priorityLabel}`}
      />
      <div className="task-content">
        {isEditing ? (
          <input
            ref={inputRef}
            className="task-title-input"
            value={editValue}
            onChange={e => setEditValue(e.target.value)}
            onBlur={() => commitEdit()}
            onKeyDown={handleInputKeyDown}
            aria-label="编辑任务标题"
          />
        ) : (
          <span className="task-title" onClick={handleTitleClick} onDoubleClick={handleTitleDoubleClick}>{task.title}</span>
        )}
        {isEditingDesc ? (
          <textarea
            ref={descInputRef}
            className="task-desc-input"
            value={editDescValue}
            onChange={e => setEditDescValue(e.target.value)}
            onBlur={() => commitDescEdit()}
            onKeyDown={handleDescKeyDown}
            aria-label="编辑任务描述"
            rows={2}
          />
        ) : (
          <span
            className={`task-description ${!task.description ? 'empty' : ''}`}
            onClick={handleDescClick}
            onDoubleClick={handleDescDoubleClick}
          >
            {task.description || '添加描述...'}
          </span>
        )}
        {showDates && task.dates.length > 0 && (
          <div className="task-dates">
            {formatTaskDates(task.dates)}
          </div>
        )}
        {typeof subtaskTotal === 'number' && subtaskTotal > 0 && (
          <span
            className="task-subtask-progress"
            title={`子任务 ${subtaskDone}/${subtaskTotal} 已完成`}
          >
            {subtaskDone}/{subtaskTotal}
          </span>
        )}
      </div>
    </div>
  );
});
