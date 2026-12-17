import React from 'react';
import { Task } from '../../types';
import { TaskNode } from './TaskNode';

interface TaskGroupProps {
  title: string;
  tasks: Task[];
  subtasksByParent?: Map<string, Task[]>;
  onComplete: (taskId: string) => void;
  onDelete: (taskId: string) => void;
  onDragStart?: (taskId: string) => void;
  onDragEnd?: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  showDates?: boolean;
  hoveredTaskId?: string | null;
  selectedTaskId?: string | null;
  onHoverTask?: (taskId: string | null) => void;
  onSelectTask?: (taskId: string) => void;
  tabStopTaskId?: string | null;
  onFocusTask?: (taskId: string) => void;
  onOpenDatePicker?: (taskId: string) => void;
}

export function TaskGroup({
  title,
  tasks,
  subtasksByParent,
  onComplete,
  onDelete,
  onDragStart,
  onDragEnd,
  collapsed = false,
  onToggleCollapse,
  showDates = true,
  hoveredTaskId,
  selectedTaskId,
  onHoverTask,
  onSelectTask,
  tabStopTaskId,
  onFocusTask,
  onOpenDatePicker
}: TaskGroupProps) {
  if (tasks.length === 0) {
    return null;
  }

  // Determine group type for styling
  const getGroupClass = () => {
    if (title === '逾期任务') return 'overdue-group';
    if (title === '今天的任务') return 'today-group';
    if (title === '本周任务') return 'week-group';
    if (title === '未安排任务') return 'unscheduled-group';
    if (title === '已完成任务') return 'completed-group';
    return '';
  };

  const groupClass = getGroupClass();

  const handleHeaderKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (event.key === 'ArrowLeft' && !collapsed) {
      event.preventDefault();
      onToggleCollapse?.();
    } else if (event.key === 'ArrowRight' && collapsed) {
      event.preventDefault();
      onToggleCollapse?.();
    }
  };

  return (
    <div className={`task-group ${collapsed ? 'collapsed' : ''} ${groupClass}`}>
      <button
        type="button"
        className="task-group-header"
        aria-expanded={!collapsed}
        onClick={onToggleCollapse}
        onKeyDown={handleHeaderKeyDown}
      >
        <span className="task-group-title">
          <span className="arrow" aria-hidden="true">{collapsed ? '▶' : '▼'}</span>
          {title}
        </span>
        <span className="task-group-count">{tasks.length}</span>
      </button>
      {!collapsed && (
        <div className="task-group-list" role="list">
          {tasks.map(task => (
            <TaskNode
              key={task.id}
              task={task}
              subtasks={subtasksByParent?.get(task.id) ?? []}
              onComplete={onComplete}
              onDelete={onDelete}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              showDates={showDates}
              hoveredTaskId={hoveredTaskId}
              selectedTaskId={selectedTaskId}
              onHoverTask={onHoverTask}
              onSelectTask={onSelectTask}
              tabStopTaskId={tabStopTaskId}
              onFocusTask={onFocusTask}
              onOpenDatePicker={onOpenDatePicker}
            />
          ))}
        </div>
      )}
    </div>
  );
}