import React, { useState, useCallback } from 'react';
import { AppProvider } from '../context/AppContext';
import { Header } from './Header';
import { CalendarView } from './Calendar/CalendarView';
import { TaskPool } from './Task/TaskPool';
import { WorkspaceGradient } from './WorkspaceGradient';
import { DevRefreshButton } from './DevRefreshButton';
import { BottomLegend } from './BottomLegend';
import { DragActionDock } from './Task/DragActionDock';
import { TaskDragController } from './Task/TaskDragController';
import { KeyboardShortcutPanel } from './KeyboardShortcutPanel';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { useCalendar } from '../hooks/useCalendar';
import { useAppContext } from '../context/AppContext';

function isDialogOpen() {
  return !!document.querySelector('[role="dialog"]');
}

function TodoAppContent() {
  const { state, dispatch } = useAppContext();
  const { navigatePrev, navigateNext, goToToday } = useCalendar();
  const [hoveredTaskId, setHoveredTaskId] = useState<string | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);

  const handleHoverTask = useCallback((taskId: string | null) => {
    setHoveredTaskId(taskId);
  }, []);

  const handleSelectTask = useCallback((taskId: string) => {
    dispatch({ type: 'SET_SELECTED_TASK', payload: { taskId } });
  }, [dispatch]);

  // 拖拽中把扇形的真实语义提示到底部图例：已完成任务可取消完成，日历来源只移除当天。
  const draggedTask = state.draggedTaskId
    ? (state.workspaces[state.currentWorkspace] || []).find(task => task.id === state.draggedTaskId)
    : undefined;
  const dragHint = draggedTask
    ? {
        complete: draggedTask.status === 'done' ? ('undo' as const) : ('complete' as const),
        remove: state.dragSourceDate ? ('unschedule' as const) : ('delete' as const),
      }
    : undefined;

  const toggleShortcuts = useCallback(() => {
    setShowShortcuts(prev => !prev);
  }, []);

  const closeShortcuts = useCallback(() => {
    setShowShortcuts(false);
  }, []);

  useKeyboardShortcuts({
    onSearch: () => {
      if (isDialogOpen()) {
        return;
      }
      const searchInput = document.querySelector('.search-input input') as HTMLInputElement;
      if (searchInput) {
        searchInput.focus();
        searchInput.select();
      }
    },
    onToggleView: () => {
      if (isDialogOpen()) {
        return;
      }
      const newMode = state.viewMode === 'week' ? 'month' : 'week';
      dispatch({ type: 'SET_VIEW_MODE', payload: { viewMode: newMode } });
    },
    onEscape: () => {
      if (showShortcuts) {
        setShowShortcuts(false);
      } else if (state.searchQuery) {
        dispatch({ type: 'SET_SEARCH_QUERY', payload: { query: '' } });
      }
    },
    onShowShortcuts: () => {
      if (isDialogOpen()) {
        return;
      }
      toggleShortcuts();
    },
    onCalendarPrev: () => {
      if (isDialogOpen() || state.layoutMode === 'pool-only') {
        return;
      }
      navigatePrev();
    },
    onCalendarNext: () => {
      if (isDialogOpen() || state.layoutMode === 'pool-only') {
        return;
      }
      navigateNext();
    },
    onCalendarToday: () => {
      if (isDialogOpen() || state.layoutMode === 'pool-only') {
        return;
      }
      goToToday();
    }
  });

  return (
    <div className="todo-app">
      <Header />
      <div className={`todo-content ${state.layoutMode === 'pool-only' ? 'pool-only' : ''}`}>
        {state.layoutMode === 'split' && (
          <CalendarView hoveredTaskId={hoveredTaskId} onHoverTask={handleHoverTask} onSelectTask={handleSelectTask} />
        )}
        <TaskPool hoveredTaskId={hoveredTaskId} onHoverTask={handleHoverTask} />
        <WorkspaceGradient />
      </div>
      <TaskDragController />
      <DragActionDock />
      <BottomLegend onShowShortcuts={toggleShortcuts} dragHint={dragHint} />
      <KeyboardShortcutPanel visible={showShortcuts} onClose={closeShortcuts} />
      <DevRefreshButton />
    </div>
  );
}

export default function TodoApp() {
  return (
    <AppProvider>
      <TodoAppContent />
    </AppProvider>
  );
}
