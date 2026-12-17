import React from 'react';
import { Task } from '../../types';

interface DayCellProps {
  date: string;
  tasks: Task[];
  isToday: boolean;
  accentColor?: { primary: string; border: string };
  isCurrentMonth: boolean;
  /** 当月单日最大任务数，用来把每天的排期量映射到同一套密度色阶 */
  maxTaskCount?: number;
  dropTarget?: string | null;
  hoveredTaskId?: string | null;
  selectedTaskId?: string | null;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
  onClick?: () => void;
}

/** 密度色阶对应的主色透明度，索引即密度等级 0-4 */
export const DENSITY_ALPHAS = [0, 0.08, 0.15, 0.23, 0.32];

const MAX_PIPS = 8;

function hexToRgba(hex: string, alpha: number) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

export function getDensityLevel(count: number, maxCount: number): number {
  if (count <= 0) return 0;
  const ratio = count / Math.max(maxCount, 1);
  return Math.min(4, Math.max(1, Math.ceil(ratio * 4)));
}

export function DayCell({
  date,
  tasks,
  isToday,
  accentColor,
  isCurrentMonth,
  maxTaskCount = 1,
  dropTarget,
  hoveredTaskId,
  selectedTaskId,
  onDragOver,
  onDragLeave,
  onDrop,
  onClick,
}: DayCellProps) {
  const dateObj = new Date(date);
  const dayNum = dateObj.getDate();

  const total = tasks.length;
  const doneCount = tasks.filter(t => t.status === 'done').length;
  const pendingCount = total - doneCount;

  const primary = accentColor?.primary || '#0F766E';
  const level = getDensityLevel(total, maxTaskCount);
  const densityBg = total > 0 ? hexToRgba(primary, DENSITY_ALPHAS[level]) : 'transparent';

  // 待办在前、已完成在后，超出一屏时优先保留待办的圆点
  const orderedTasks = [...tasks].sort(
    (a, b) => Number(a.status === 'done') - Number(b.status === 'done')
  );
  const visiblePips = orderedTasks.slice(0, MAX_PIPS);
  const hiddenPipCount = total - visiblePips.length;

  const containsHovered = !!hoveredTaskId && tasks.some(t => t.id === hoveredTaskId);
  const containsSelected = !!selectedTaskId && tasks.some(t => t.id === selectedTaskId);

  const tooltip = total === 0
    ? `${date} · 无排期`
    : `${date} · ${total} 项（待办 ${pendingCount} / 已完成 ${doneCount}）\n` +
      orderedTasks.map(t => `${t.status === 'done' ? '✓' : '·'} ${t.title}`).join('\n');

  return (
    <div
      className={`day-cell level-${level} ${isToday ? 'today' : ''} ${!isCurrentMonth ? 'other-month' : ''} ${dropTarget === date ? 'drag-over' : ''} ${containsHovered ? 'contains-hovered' : ''} ${containsSelected ? 'contains-selected' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onClick={onClick}
      onKeyDown={onClick ? (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick();
        }
      } : undefined}
      role={onClick ? 'button' : 'gridcell'}
      tabIndex={onClick ? 0 : undefined}
      data-date={date}
      title={tooltip}
      aria-label={`${date}，共 ${total} 项任务，待办 ${pendingCount}，已完成 ${doneCount}`}
      style={{
        '--accent': primary,
        '--accent-border': accentColor?.border || 'rgba(15, 118, 110, 0.3)',
        '--density-bg': densityBg,
      } as React.CSSProperties}
    >
      <div className="cell-header">
        <span className={`cell-date ${isToday ? 'today' : ''}`}>{dayNum}</span>
      </div>
      <div className="cell-pips" aria-hidden="true">
        {visiblePips.map(task => (
          <span
            key={task.id}
            className={`cell-pip ${task.status === 'done' ? 'done' : 'pending'}`}
          />
        ))}
        {hiddenPipCount > 0 && <span className="cell-pip-more">+{hiddenPipCount}</span>}
      </div>
    </div>
  );
}
