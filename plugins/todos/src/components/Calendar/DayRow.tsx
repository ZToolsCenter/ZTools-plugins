import React from 'react';
import { Task } from '../../types';
import { TaskChip } from '../Task/TaskChip';
import { TaskBlock } from '../Task/TaskBlock';

interface DayRowProps {
  date: string;
  tasks: Task[];
  isToday: boolean;
  /** 从月视图点选跳转过来的日期，需要高亮提醒 */
  isFocused?: boolean;
  accentColor?: { primary: string; border: string };
  taskViewMode: 'tag' | 'block';
  dropTarget?: string | null;
  hoveredTaskId?: string | null;
  selectedTaskId?: string | null;
  onHoverTask?: (taskId: string | null) => void;
  onSelectTask?: (taskId: string) => void;
  onDragStart?: (taskId: string) => void;
  onDragEnd?: () => void;
  onRemoveDate?: (taskId: string, date: string) => void;
  onComplete?: (taskId: string) => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
}

export function DayRow({ date, tasks, isToday, isFocused, accentColor, taskViewMode, dropTarget, hoveredTaskId, selectedTaskId, onHoverTask, onSelectTask, onDragStart, onDragEnd, onRemoveDate, onComplete, onDragOver, onDragLeave, onDrop }: DayRowProps) {
  const dayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const dateObj = new Date(date);
  const dayName = dayNames[dateObj.getDay()];
  const dayNum = dateObj.getDate();

  const handleRemove = (taskId: string) => {
    onRemoveDate?.(taskId, date);
  };

  return (
    <div
      className={`day-row ${isToday ? 'today' : ''} ${isFocused ? 'focused' : ''} ${dropTarget === date ? 'drag-over' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      data-date={date}
      role="group"
      aria-label={`${date}${isToday ? '，今天' : ''}${isFocused ? '，已选中' : ''}${tasks.length > 0 ? `，${tasks.length} 项任务` : ''}`}
      style={accentColor ? {
        '--accent': accentColor.primary,
        '--accent-border': accentColor.border,
      } as React.CSSProperties : undefined}
    >
      <div className="day-header">
        <div className="day-date-card">
          <span className="day-name">{dayName}</span>
          <span className="day-date">{dayNum}</span>
        </div>
        {isToday && <span className="today-badge">今天</span>}
      </div>
      <div className={`day-tasks ${taskViewMode}`}>
        {tasks.map(task => (
          taskViewMode === 'tag' ? (
            <TaskChip
              key={task.id}
              task={task}
              isHighlighted={hoveredTaskId === task.id}
              onHover={onHoverTask}
              onSelect={onSelectTask}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onRemove={handleRemove}
              onComplete={onComplete}
            />
          ) : (
            <TaskBlock
              key={task.id}
              task={task}
              isHighlighted={hoveredTaskId === task.id}
              onHover={onHoverTask}
              onSelect={onSelectTask}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onRemove={handleRemove}
              onComplete={onComplete}
            />
          )
        ))}
      </div>
    </div>
  );
}
