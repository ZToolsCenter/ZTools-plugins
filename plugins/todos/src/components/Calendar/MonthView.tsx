import React, { useMemo } from 'react';
import { useCalendar } from '../../hooks/useCalendar';
import { useTasks } from '../../hooks/useTasks';
import { useAppContext } from '../../context/AppContext';
import { DayCell, DENSITY_ALPHAS } from './DayCell';
import { isToday } from '../../utils/dateUtils';
import { sortTasksByCompletion } from '../../utils/taskUtils';
import { COLOR_SCHEMES } from '../../constants/colorSchemes';
import { Task } from '../../types';

interface MonthViewProps {
  hoveredTaskId?: string | null;
  onHoverTask?: (taskId: string | null) => void;
  onSelectTask?: (taskId: string) => void;
  onDateClick?: (date: string) => void;
}

function hexToRgba(hex: string, alpha: number) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

export function MonthView({ hoveredTaskId, onDateClick }: MonthViewProps) {
  const { state, dispatch } = useAppContext();
  const { getCurrentMonth } = useCalendar();
  const { getCurrentTasks, addDateToTask } = useTasks();

  const accentColor = useMemo(() => {
    const config = state.workspaceConfigs.find(c => c.id === state.currentWorkspace);
    const scheme = config ? COLOR_SCHEMES.find(s => s.id === config.colorScheme) : undefined;
    const primary = scheme?.primary || '#0F766E';
    return { primary, border: hexToRgba(primary, 0.3) };
  }, [state.currentWorkspace, state.workspaceConfigs]);

  const monthDays = getCurrentMonth();
  // 子任务也是可排期的完整任务，和主任务一样按自己的日期出现在排期里
  const tasks = getCurrentTasks();

  const tasksByDate = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      for (const date of task.dates) {
        const list = map.get(date);
        if (list) list.push(task);
        else map.set(date, [task]);
      }
    }
    // 已完成的任务保留在当天，但排到最后
    for (const [date, list] of map) {
      map.set(date, sortTasksByCompletion(list));
    }
    return map;
  }, [tasks]);

  // 月视图不展示任务标题，改用密度总览：色阶统一按当月单日最大量归一化
  let maxTaskCount = 1;
  let monthTotal = 0;
  let monthDone = 0;
  let busiestDate = '';
  let busiestCount = 0;
  for (const { date, isCurrentMonth } of monthDays) {
    if (!isCurrentMonth) continue;
    const count = tasksByDate.get(date)?.length || 0;
    if (count > maxTaskCount) maxTaskCount = count;
    if (count > 0) {
      monthTotal += count;
      monthDone += tasksByDate.get(date)!.filter(t => t.status === 'done').length;
      if (count > busiestCount) {
        busiestCount = count;
        busiestDate = date;
      }
    }
  }

  const handleDrop = (date: string, e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const taskId = e.dataTransfer.getData('text/plain');
    if (taskId) {
      addDateToTask(taskId, date);
    }
    dispatch({ type: 'SET_DRAG_STATE', payload: { taskId: null, dropTarget: null } });
  };

  const handleDragOver = (date: string, e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    dispatch({ type: 'SET_DRAG_STATE', payload: { taskId: state.draggedTaskId, dropTarget: date } });
  };

  const handleDragLeave = (date: string, e: React.DragEvent) => {
    dispatch({ type: 'SET_DRAG_STATE', payload: { taskId: state.draggedTaskId, dropTarget: null } });
  };

  return (
    <div className="month-view">
      <div className="month-summary">
        <div className="month-stats">
          {monthTotal > 0 ? (
            <>
              <span><strong>{monthTotal}</strong> 项排期</span>
              <span>已完成 <strong>{monthDone}</strong></span>
              <span>最忙 {Number(busiestDate.slice(8))}日 · <strong>{busiestCount}</strong> 项</span>
            </>
          ) : (
            <span>本月暂无排期</span>
          )}
        </div>
        <div className="density-legend" title="颜色越深，当天排期越多">
          <span>少</span>
          {[1, 2, 3, 4].map(level => (
            <i
              key={level}
              className="legend-swatch"
              style={{
                backgroundImage: `linear-gradient(${hexToRgba(accentColor.primary, DENSITY_ALPHAS[level])}, ${hexToRgba(accentColor.primary, DENSITY_ALPHAS[level])})`,
              }}
            />
          ))}
          <span>多</span>
        </div>
      </div>
      <div className="month-header">
        {['一', '二', '三', '四', '五', '六', '日'].map(day => (
          <div key={day} className="header-cell">周{day}</div>
        ))}
      </div>
      <div className="month-grid">
        {monthDays.map(({ date, isCurrentMonth }) => {
          const dayTasks = tasksByDate.get(date) || [];
          return (
            <DayCell
              key={date}
              date={date}
              tasks={dayTasks}
              isToday={isToday(date)}
              accentColor={accentColor}
              isCurrentMonth={isCurrentMonth}
              maxTaskCount={maxTaskCount}
              dropTarget={state.dropTargetDate}
              hoveredTaskId={hoveredTaskId}
              selectedTaskId={state.selectedTaskId}
              onDragOver={(e) => handleDragOver(date, e)}
              onDragLeave={(e) => handleDragLeave(date, e)}
              onDrop={(e) => handleDrop(date, e)}
              onClick={() => onDateClick?.(date)}
            />
          );
        })}
      </div>
    </div>
  );
}
