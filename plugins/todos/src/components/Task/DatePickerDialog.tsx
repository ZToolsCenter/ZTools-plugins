import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Task } from '../../types';
import { formatDate } from '../../utils/dateUtils';
import { formatTaskDates } from '../../utils/taskUtils';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import './DatePickerDialog.css';

interface DatePickerDialogProps {
  task: Task;
  onClose: () => void;
  onAddDate: (taskId: string, date: string) => void;
  onRemoveDate: (taskId: string, date: string) => void;
  onClearDates: (taskId: string) => void;
}

const WEEK_DAYS = ['一', '二', '三', '四', '五', '六', '日'];
const MONTH_NAMES = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];

function parseDate(dateStr: string): Date {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function addDays(dateStr: string, days: number): string {
  const date = parseDate(dateStr);
  date.setDate(date.getDate() + days);
  return formatDate(date);
}

function addMonths(dateStr: string, delta: number): string {
  const date = parseDate(dateStr);
  const day = date.getDate();
  const target = new Date(date.getFullYear(), date.getMonth() + delta, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, lastDay));
  return formatDate(target);
}

interface MonthCell {
  date: string;
  day: number;
  isCurrentMonth: boolean;
}

function buildMonthGrid(cursorDate: string): MonthCell[] {
  const cursor = parseDate(cursorDate);
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const firstDay = new Date(year, month, 1);
  const firstWeekday = (firstDay.getDay() + 6) % 7; // 周一 = 0
  const gridStart = new Date(year, month, 1 - firstWeekday);

  const cells: MonthCell[] = [];
  for (let i = 0; i < 42; i++) {
    const day = new Date(gridStart);
    day.setDate(gridStart.getDate() + i);
    cells.push({
      date: formatDate(day),
      day: day.getDate(),
      isCurrentMonth: day.getMonth() === month
    });
  }
  return cells;
}

export function DatePickerDialog({
  task,
  onClose,
  onAddDate,
  onRemoveDate,
  onClearDates
}: DatePickerDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const today = formatDate(new Date());
  const initialDate = task.dates.length > 0 ? [...task.dates].sort().pop() as string : today;
  const [cursorDate, setCursorDate] = useState(initialDate);

  useFocusTrap(dialogRef, { active: true, onClose });

  const cursor = parseDate(cursorDate);
  const cells = useMemo(() => buildMonthGrid(cursorDate), [cursorDate]);
  const scheduledDates = useMemo(() => new Set(task.dates), [task.dates]);

  // 光标日期变化后，把 DOM 焦点同步到对应的日期按钮
  const isFirstRenderRef = useRef(true);
  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }
    const button = dialogRef.current?.querySelector<HTMLElement>(
      `[data-date-picker-date="${cursorDate}"]`
    );
    button?.focus();
  }, [cursorDate]);

  const toggleDate = (date: string) => {
    if (scheduledDates.has(date)) {
      onRemoveDate(task.id, date);
    } else {
      onAddDate(task.id, date);
    }
  };

  const handleDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault();
        event.stopPropagation();
        setCursorDate(date => addDays(date, -1));
        break;
      case 'ArrowRight':
        event.preventDefault();
        event.stopPropagation();
        setCursorDate(date => addDays(date, 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        event.stopPropagation();
        setCursorDate(date => addDays(date, -7));
        break;
      case 'ArrowDown':
        event.preventDefault();
        event.stopPropagation();
        setCursorDate(date => addDays(date, 7));
        break;
      case 'PageUp':
        event.preventDefault();
        event.stopPropagation();
        setCursorDate(date => addMonths(date, -1));
        break;
      case 'PageDown':
        event.preventDefault();
        event.stopPropagation();
        setCursorDate(date => addMonths(date, 1));
        break;
      case 't':
      case 'T':
        event.preventDefault();
        event.stopPropagation();
        setCursorDate(today);
        break;
      case 'Backspace':
        event.preventDefault();
        event.stopPropagation();
        onClearDates(task.id);
        break;
      default:
        break;
    }
  };

  return (
    <div className="date-picker-overlay" onClick={onClose}>
      <div
        ref={dialogRef}
        className="date-picker-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="date-picker-title"
        onClick={event => event.stopPropagation()}
        onKeyDown={handleDialogKeyDown}
      >
        <div className="date-picker-header">
          <h3 id="date-picker-title">为「{task.title}」设置日期</h3>
          <button type="button" className="date-picker-close" onClick={onClose} aria-label="关闭日期选择">
            ×
          </button>
        </div>

        <div className="date-picker-nav">
          <button
            type="button"
            className="date-picker-nav-btn"
            aria-label="上一月"
            onClick={() => setCursorDate(date => addMonths(date, -1))}
          >
            <ChevronLeft size={16} />
          </button>
          <span className="date-picker-month">
            {cursor.getFullYear()}年{MONTH_NAMES[cursor.getMonth()]}
          </span>
          <button
            type="button"
            className="date-picker-nav-btn"
            aria-label="下一月"
            onClick={() => setCursorDate(date => addMonths(date, 1))}
          >
            <ChevronRight size={16} />
          </button>
        </div>

        <div className="date-picker-weekdays" aria-hidden="true">
          {WEEK_DAYS.map(day => (
            <span key={day} className="date-picker-weekday">周{day}</span>
          ))}
        </div>

        <div className="date-picker-grid" role="grid" aria-label="选择日期">
          {cells.map(cell => {
            const isScheduled = scheduledDates.has(cell.date);
            const isToday = cell.date === today;
            const isCursor = cell.date === cursorDate;
            return (
              <button
                key={cell.date}
                type="button"
                className={`date-picker-day ${cell.isCurrentMonth ? '' : 'other-month'} ${isToday ? 'today' : ''} ${isScheduled ? 'scheduled' : ''} ${isCursor ? 'cursor' : ''}`}
                data-date-picker-date={cell.date}
                data-autofocus={isCursor ? 'true' : undefined}
                tabIndex={isCursor ? 0 : -1}
                aria-label={cell.date}
                aria-pressed={isScheduled}
                onClick={() => toggleDate(cell.date)}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    event.stopPropagation();
                    toggleDate(cell.date);
                  }
                }}
              >
                {cell.day}
              </button>
            );
          })}
        </div>

        <div className="date-picker-footer">
          <span className="date-picker-scheduled" aria-live="polite">
            {task.dates.length > 0 ? `已排期：${formatTaskDates(task.dates)}` : '未安排日期'}
          </span>
          <span className="date-picker-hint">
            方向键选择 · Enter 添加/移除 · PgUp/PgDn 切月 · T 今天 · Backspace 清空 · Esc 关闭
          </span>
        </div>
      </div>
    </div>
  );
}
