import React, { useState } from 'react';
import { useCalendar } from '../../hooks/useCalendar';
import { useAppContext } from '../../context/AppContext';
import { CalendarNav } from './CalendarNav';
import { WeekView } from './WeekView';
import { MonthView } from './MonthView';
import './Calendar.css';

interface CalendarViewProps {
  hoveredTaskId?: string | null;
  onHoverTask?: (taskId: string | null) => void;
  onSelectTask?: (taskId: string) => void;
}

export function CalendarView({ hoveredTaskId, onHoverTask, onSelectTask }: CalendarViewProps) {
  const { state, dispatch } = useAppContext();
  const { navigatePrev, navigateNext, goToToday, currentDate, viewMode } = useCalendar();
  // 从月视图点进来的那一天，在周视图里高亮提醒一次
  const [focusedDate, setFocusedDate] = useState<string | null>(null);

  const handleViewModeChange = (mode: 'week' | 'month') => {
    dispatch({ type: 'SET_VIEW_MODE', payload: { viewMode: mode } });
  };

  const handleDateClick = (date: string) => {
    setFocusedDate(date);
    dispatch({ type: 'SET_CURRENT_DATE', payload: { date } });
    dispatch({ type: 'SET_VIEW_MODE', payload: { viewMode: 'week' } });
  };

  const handlePrev = () => {
    setFocusedDate(null);
    navigatePrev();
  };

  const handleNext = () => {
    setFocusedDate(null);
    navigateNext();
  };

  const handleToday = () => {
    setFocusedDate(null);
    goToToday();
  };

  return (
    <div className="calendar-view">
      <CalendarNav
        currentDate={currentDate}
        viewMode={viewMode}
        onPrev={handlePrev}
        onNext={handleNext}
        onToday={handleToday}
      />

      {viewMode === 'week' ? (
        <WeekView
          hoveredTaskId={hoveredTaskId}
          onHoverTask={onHoverTask}
          onSelectTask={onSelectTask}
          focusedDate={focusedDate}
        />
      ) : (
        <MonthView
          hoveredTaskId={hoveredTaskId}
          onHoverTask={onHoverTask}
          onSelectTask={onSelectTask}
          onDateClick={handleDateClick}
        />
      )}
    </div>
  );
}
