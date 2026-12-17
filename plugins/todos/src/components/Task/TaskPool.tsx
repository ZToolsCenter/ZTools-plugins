import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { useTasks } from '../../hooks/useTasks';
import { useAppContext } from '../../context/AppContext';
import { TaskGroup } from './TaskGroup';
import { DatePickerDialog } from './DatePickerDialog';
import { UndoToast } from './UndoToast';
import { EmptyState } from '../Common/EmptyState';
import { isToday, isThisWeek } from '../../utils/dateUtils';
import { getTaskStatus, getTopLevelTasks, groupSubtasksByParent, searchTasks } from '../../utils/taskUtils';
import { FileText, Search } from 'lucide-react';
import { Task } from '../../types';
import './Task.css';

interface TaskPoolProps {
  hoveredTaskId?: string | null;
  onHoverTask?: (taskId: string | null) => void;
}

export function TaskPool({ hoveredTaskId, onHoverTask }: TaskPoolProps) {
  const { state, dispatch } = useAppContext();
  const {
    addTask,
    completeTask,
    deleteTask,
    updateTask,
    addDateToTask,
    removeDateFromTask,
    getCurrentTasks
  } = useTasks();
  const [inputValue, setInputValue] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const skipScrollRef = useRef(false);
  
  // Refs for task groups
  const overdueRef = useRef<HTMLDivElement>(null);
  const todayRef = useRef<HTMLDivElement>(null);
  const weekRef = useRef<HTMLDivElement>(null);
  const unscheduledRef = useRef<HTMLDivElement>(null);
  const completedRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<HTMLDivElement>(null);

  // Track expanded state for each group
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({
    overdue: false,
    today: true,
    week: true,
    unscheduled: true,
    completed: false
  });

  // 键盘焦点：任务列表使用 roving tabindex，同一时间只有一个任务在 Tab 序列里
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null);
  const focusedTaskIdRef = useRef<string | null>(null);
  const [tabStopTaskId, setTabStopTaskId] = useState<string | null>(null);
  const pendingFocusRef = useRef<{ candidates: string[] } | null>(null);
  const [datePickerTaskId, setDatePickerTaskId] = useState<string | null>(null);

  interface UndoState {
    message: string;
    workspace: string;
    taskId: string;
    removed: Array<{ task: Task; index: number }>;
  }
  const [undoState, setUndoState] = useState<UndoState | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const tasks = getCurrentTasks();
  const datePickerTask = datePickerTaskId
    ? tasks.find(task => task.id === datePickerTaskId) ?? null
    : null;
  // 子任务只跟在主任务下面展示，不单独参与分组
  const parentTasks = useMemo(() => getTopLevelTasks(tasks), [tasks]);
  const subtasksByParent = useMemo(() => groupSubtasksByParent(tasks), [tasks]);
  const matchedTasks = searchTasks(tasks, state.searchQuery);
  const hasSearch = state.searchQuery.trim().length > 0;
  const hasSearchResults = matchedTasks.length > 0;

  // 主任务自身命中，或任一子任务命中，都保留这个主任务
  const filteredTasks = useMemo(() => {
    if (!hasSearch) {
      return parentTasks;
    }
    const matchedIds = new Set(matchedTasks.map(task => task.id));
    return parentTasks.filter(parent =>
      matchedIds.has(parent.id) ||
      (subtasksByParent.get(parent.id) || []).some(subtask => matchedIds.has(subtask.id))
    );
  }, [hasSearch, matchedTasks, parentTasks, subtasksByParent]);

  // 自动调整 textarea 高度
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
    }
  }, [inputValue]);

  // Ctrl/Cmd+Enter：输入框没聚焦时先把光标送进去；已聚焦则交给输入框自己提交。
  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) {
        return;
      }

      const textarea = textareaRef.current;
      if (!textarea) {
        return;
      }

      // 已聚焦：沿用输入框的 Ctrl+Enter 提交逻辑，避免重复提交
      if (document.activeElement === textarea) {
        return;
      }

      // 弹层打开时不抢焦点
      if (document.querySelector('.shortcut-panel-overlay, .workspace-settings-overlay')) {
        return;
      }

      event.preventDefault();
      textarea.focus();
      const end = textarea.value.length;
      textarea.setSelectionRange(end, end);
    };

    document.addEventListener('keydown', handleGlobalKeyDown);
    return () => document.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  const updateFocusedTaskId = useCallback((taskId: string | null) => {
    focusedTaskIdRef.current = taskId;
    setFocusedTaskId(taskId);
  }, []);

  const getVisibleTaskElements = useCallback(() => {
    const container = contentRef.current;
    if (!container) {
      return [];
    }
    return Array.from(container.querySelectorAll<HTMLElement>('.task-item[data-task-id]'));
  }, []);

  const findTaskElement = useCallback((taskId: string) => {
    return getVisibleTaskElements().find(el => el.getAttribute('data-task-id') === taskId) ?? null;
  }, [getVisibleTaskElements]);

  // 当前唯一进入 Tab 序列的任务：优先最近聚焦的任务，其次选中的任务，最后第一个可见任务
  useEffect(() => {
    const rows = getVisibleTaskElements();
    if (rows.length === 0) {
      if (tabStopTaskId !== null) {
        setTabStopTaskId(null);
      }
      return;
    }
    const ids = rows
      .map(el => el.getAttribute('data-task-id'))
      .filter((id): id is string => !!id);
    const candidate = focusedTaskId ?? state.selectedTaskId;
    const next = candidate && ids.includes(candidate) ? candidate : ids[0] ?? null;
    if (next !== tabStopTaskId) {
      setTabStopTaskId(next);
    }
  });

  // 完成 / 删除 / 撤销 / 关闭日期弹层后统一恢复焦点
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) {
      return;
    }
    pendingFocusRef.current = null;
    const rows = getVisibleTaskElements();
    for (const candidateId of pending.candidates) {
      const target = rows.find(el => el.getAttribute('data-task-id') === candidateId);
      if (target) {
        target.focus();
        target.scrollIntoView?.({ block: 'nearest' });
        return;
      }
    }
    rows[0]?.focus();
  }, [tasks, expandedGroups, datePickerTaskId, getVisibleTaskElements]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current);
      }
    };
  }, []);

  const jumpToTaskDeadline = useCallback((taskId: string) => {
    const task = tasks.find(t => t.id === taskId);
    if (!task || task.dates.length === 0) {
      return;
    }
    const deadline = [...task.dates].sort().pop() as string;
    dispatch({ type: 'SET_CURRENT_DATE', payload: { date: deadline } });
  }, [dispatch, tasks]);

  // 键盘聚焦任务行（Tab 进入 / 方向键移动）：焦点即选中，并同步日历日期
  const handleFocusTask = useCallback((taskId: string) => {
    updateFocusedTaskId(taskId);
    if (state.selectedTaskId === taskId) {
      return;
    }
    skipScrollRef.current = true;
    dispatch({ type: 'FOCUS_TASK', payload: { taskId } });
    jumpToTaskDeadline(taskId);
  }, [state.selectedTaskId, dispatch, jumpToTaskDeadline, updateFocusedTaskId]);

  const handleOpenDatePicker = useCallback((taskId: string) => {
    setDatePickerTaskId(taskId);
  }, []);

  const handleCloseDatePicker = useCallback(() => {
    const taskId = datePickerTaskId;
    setDatePickerTaskId(null);
    if (taskId) {
      pendingFocusRef.current = { candidates: [taskId] };
    }
  }, [datePickerTaskId]);

  const pendingCandidateIds = useCallback((taskId: string, removedIds?: Set<string>) => {
    const rows = getVisibleTaskElements();
    const index = rows.findIndex(el => el.getAttribute('data-task-id') === taskId);
    if (index === -1) {
      return [];
    }
    const isRemoved = (el: HTMLElement) => {
      const id = el.getAttribute('data-task-id') || '';
      return id === taskId || !!removedIds?.has(id);
    };
    const before = rows.slice(0, index).filter(el => !isRemoved(el));
    const after = rows.slice(index + 1).filter(el => !isRemoved(el));
    const candidates: string[] = [];
    const nextId = after[0]?.getAttribute('data-task-id');
    const prevId = before[before.length - 1]?.getAttribute('data-task-id');
    if (nextId) {
      candidates.push(nextId);
    }
    if (prevId) {
      candidates.push(prevId);
    }
    return candidates;
  }, [getVisibleTaskElements]);

  const handleCompleteTask = useCallback((taskId: string) => {
    const neighbors = pendingCandidateIds(taskId);
    pendingFocusRef.current = { candidates: [taskId, ...neighbors] };
    completeTask(taskId);
  }, [completeTask, pendingCandidateIds]);

  const clearUndoTimer = () => {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  };

  const showUndo = (next: UndoState) => {
    clearUndoTimer();
    setUndoState(next);
    undoTimerRef.current = setTimeout(() => {
      setUndoState(null);
      undoTimerRef.current = null;
    }, 5000);
  };

  const handleDeleteTask = useCallback((taskId: string) => {
    const workspace = state.currentWorkspace;
    const workspaceTasks = state.workspaces[workspace] || [];
    const removed: UndoState['removed'] = [];
    workspaceTasks.forEach((task, index) => {
      if (task.id === taskId || task.parentId === taskId) {
        removed.push({ task, index });
      }
    });
    const removedIds = new Set(removed.map(item => item.task.id));
    const neighbors = pendingCandidateIds(taskId, removedIds);
    pendingFocusRef.current = { candidates: neighbors };
    const target = workspaceTasks.find(task => task.id === taskId);
    deleteTask(taskId);
    if (removed.length > 0) {
      showUndo({
        message: `已删除「${target?.title ?? '任务'}」`,
        workspace,
        taskId,
        removed
      });
    }
  }, [state.currentWorkspace, state.workspaces, deleteTask, pendingCandidateIds]);

  const handleUndo = () => {
    if (!undoState) {
      return;
    }
    const target = undoState;
    clearUndoTimer();
    setUndoState(null);
    pendingFocusRef.current = { candidates: [target.taskId] };
    dispatch({
      type: 'RESTORE_TASKS',
      payload: { workspace: target.workspace, tasks: target.removed }
    });
  };

  // 处理提交任务 / Esc 退出输入框
  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (inputValue.trim()) {
        addTask(inputValue.trim());
        setInputValue('');
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto';
        }
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setInputValue('');
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
      const lastFocused = focusedTaskIdRef.current;
      const target = (lastFocused ? findTaskElement(lastFocused) : null)
        ?? getVisibleTaskElements()[0]
        ?? null;
      target?.focus();
    }
  };

  // 任务列表方向键：在可见任务之间移动焦点
  const handleContentKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) {
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    const row = target.closest('.task-item[data-task-id]') as HTMLElement | null;
    if (!row) {
      return;
    }
    const rows = getVisibleTaskElements();
    const index = rows.indexOf(row);
    if (index === -1) {
      return;
    }
    const nextIndex = event.key === 'ArrowDown'
      ? Math.min(rows.length - 1, index + 1)
      : Math.max(0, index - 1);
    if (nextIndex === index) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const nextRow = rows[nextIndex];
    nextRow.focus();
    nextRow.scrollIntoView?.({ block: 'nearest' });
  };

  // 处理拖拽
  const handleDragStart = (taskId: string) => {
    dispatch({ type: 'SET_DRAG_STATE', payload: { taskId, dropTarget: null } });
  };

  const handleDragEnd = () => {
    dispatch({ type: 'SET_DRAG_STATE', payload: { taskId: null, dropTarget: null } });
  };

  const handleSelectTask = useCallback((taskId: string) => {
    updateFocusedTaskId(taskId);
    skipScrollRef.current = true;
    dispatch({ type: 'SET_SELECTED_TASK', payload: { taskId } });

    if (taskId === state.selectedTaskId) return;

    jumpToTaskDeadline(taskId);
  }, [dispatch, state.selectedTaskId, jumpToTaskDeadline, updateFocusedTaskId]);

  const isPoolOnly = state.layoutMode === 'pool-only';

  // 使用 useMemo 缓存分组计算
  const { overdueTasks, todayTasks, thisWeekTasks, unscheduledTasks, completedTasks, pendingTasks } = useMemo(() => {
    if (isPoolOnly) {
      return {
        overdueTasks: [],
        todayTasks: [],
        thisWeekTasks: [],
        unscheduledTasks: [],
        completedTasks: filteredTasks.filter(t => t.status === 'done'),
        pendingTasks: filteredTasks.filter(t => t.status !== 'done')
      };
    }
    // 已完成的任务优先归入「已完成」，不再重复出现在逾期 / 今天 / 本周 / 未安排里。
    const completedTasks = filteredTasks.filter(t => t.status === 'done');
    const activeTasks = filteredTasks.filter(t => t.status !== 'done');

    return {
      overdueTasks: activeTasks.filter(t => getTaskStatus(t) === 'overdue'),
      todayTasks: activeTasks.filter(t => t.dates.some(d => isToday(d))),
      thisWeekTasks: activeTasks.filter(t =>
        t.dates.some(d => isThisWeek(d)) &&
        !t.dates.some(d => isToday(d)) &&
        getTaskStatus(t) !== 'overdue'
      ),
      unscheduledTasks: activeTasks.filter(t => t.dates.length === 0),
      completedTasks,
      pendingTasks: []
    };
  }, [filteredTasks, isPoolOnly]);

  // Handle status click to scroll and expand
  const handleStatusClick = useCallback((groupType: string) => {
    const refs: Record<string, React.RefObject<HTMLDivElement>> = {
      overdue: overdueRef,
      today: todayRef,
      week: weekRef,
      unscheduled: unscheduledRef
    };

    const ref = refs[groupType];
    if (ref?.current) {
      // Expand the group
      setExpandedGroups(prev => ({ ...prev, [groupType]: true }));
      
      // Scroll into view
      ref.current.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  // Scroll to selected task when selectedTaskId changes
  useEffect(() => {
    if (isPoolOnly) return;
    if (skipScrollRef.current) {
      skipScrollRef.current = false;
      return;
    }

    const taskId = state.selectedTaskId;
    if (!taskId) return;

    let groupType: string | null = null;
    if (overdueTasks.some(t => t.id === taskId)) groupType = 'overdue';
    else if (todayTasks.some(t => t.id === taskId)) groupType = 'today';
    else if (thisWeekTasks.some(t => t.id === taskId)) groupType = 'week';
    else if (unscheduledTasks.some(t => t.id === taskId)) groupType = 'unscheduled';
    else if (completedTasks.some(t => t.id === taskId)) groupType = 'completed';

    if (!groupType) return;

    if (!expandedGroups[groupType]) {
      setExpandedGroups(prev => ({ ...prev, [groupType!]: true }));
    }

    const scrollToEl = () => {
      const container = contentRef.current;
      if (!container) return false;
      const el = container.querySelector(`[data-task-id="${taskId}"]`) as HTMLElement | null;
      if (!el) return false;
      el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      return true;
    };

    if (scrollToEl()) return;

    let resolved = false;
    const onMutate = () => {
      if (resolved) return;
      if (scrollToEl()) {
        resolved = true;
        observer.disconnect();
      }
    };

    const container = contentRef.current;
    if (!container) return;
    const observer = new MutationObserver(onMutate);
    observer.observe(container, { childList: true, subtree: true });

    requestAnimationFrame(() => {
      if (!resolved) onMutate();
    });

    const timer = setTimeout(() => { resolved = true; observer.disconnect(); }, 3000);
    return () => { clearTimeout(timer); resolved = true; observer.disconnect(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.selectedTaskId]);

  return (
    <div className="task-pool">
      <div className="task-pool-header">
        <h2>待办池</h2>
        {isPoolOnly ? (
          <div className="task-status-distribution">
            {pendingTasks.length > 0 && (
              <button
                className="status-item pending"
                aria-label={`待办 ${pendingTasks.length}`}
                onClick={() => {
                  setExpandedGroups(prev => ({ ...prev, completed: false }));
                  setTimeout(() => pendingRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
                }}
              >
                <span className="status-dot"></span>
                <span className="status-text">待办</span>
                <span className="status-count">{pendingTasks.length}</span>
              </button>
            )}
            {completedTasks.length > 0 && (
              <button
                className="status-item done"
                aria-label={`已完成 ${completedTasks.length}`}
                onClick={() => {
                  setExpandedGroups(prev => ({ ...prev, completed: true }));
                  setTimeout(() => completedRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
                }}
              >
                <span className="status-dot"></span>
                <span className="status-text">已完成</span>
                <span className="status-count">{completedTasks.length}</span>
              </button>
            )}
          </div>
        ) : (
          <div className="task-status-distribution">
            {overdueTasks.length > 0 && (
              <button 
                className="status-item overdue"
                aria-label={`逾期 ${overdueTasks.length}`}
                onClick={() => handleStatusClick('overdue')}
              >
                <span className="status-dot"></span>
                <span className="status-text">逾期</span>
                <span className="status-count">{overdueTasks.length}</span>
              </button>
            )}
            {todayTasks.length > 0 && (
              <button 
                className="status-item today"
                aria-label={`今天 ${todayTasks.length}`}
                onClick={() => handleStatusClick('today')}
              >
                <span className="status-dot"></span>
                <span className="status-text">今天</span>
                <span className="status-count">{todayTasks.length}</span>
              </button>
            )}
            {thisWeekTasks.length > 0 && (
              <button 
                className="status-item week"
                aria-label={`本周 ${thisWeekTasks.length}`}
                onClick={() => handleStatusClick('week')}
              >
                <span className="status-dot"></span>
                <span className="status-text">本周</span>
                <span className="status-count">{thisWeekTasks.length}</span>
              </button>
            )}
            {unscheduledTasks.length > 0 && (
              <button 
                className="status-item unscheduled"
                aria-label={`未安排 ${unscheduledTasks.length}`}
                onClick={() => handleStatusClick('unscheduled')}
              >
                <span className="status-dot"></span>
                <span className="status-text">未安排</span>
                <span className="status-count">{unscheduledTasks.length}</span>
              </button>
            )}
          </div>
        )}
      </div>

      <div className="task-pool-content" ref={contentRef} onKeyDown={handleContentKeyDown}>
        {hasSearch && !hasSearchResults ? (
          <EmptyState
            icon={Search}
            title="没有找到任务"
            description="换个关键词试试，或清空搜索。"
            action={{
              label: '清空搜索',
              onClick: () => dispatch({ type: 'SET_SEARCH_QUERY', payload: { query: '' } }),
            }}
          />
        ) : tasks.length === 0 ? (
          <EmptyState
            icon={FileText}
            title="暂无任务"
            description="在下方输入框中添加新任务"
          />
        ) : isPoolOnly ? (
          <>
            <div ref={pendingRef}>
              <TaskGroup
                title="待办"
                tasks={pendingTasks}
                onComplete={handleCompleteTask}
                onDelete={handleDeleteTask}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                subtasksByParent={subtasksByParent}
                hoveredTaskId={hoveredTaskId}
                selectedTaskId={state.selectedTaskId}
                onHoverTask={onHoverTask}
                onSelectTask={handleSelectTask}
                tabStopTaskId={tabStopTaskId}
                onFocusTask={handleFocusTask}
                onOpenDatePicker={handleOpenDatePicker}
                showDates={false}
              />
            </div>
            <div ref={completedRef}>
              <TaskGroup
                title="已完成"
                tasks={completedTasks}
                onComplete={handleCompleteTask}
                onDelete={handleDeleteTask}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                subtasksByParent={subtasksByParent}
                collapsed={!expandedGroups.completed}
                hoveredTaskId={hoveredTaskId}
                selectedTaskId={state.selectedTaskId}
                onHoverTask={onHoverTask}
                onSelectTask={handleSelectTask}
                tabStopTaskId={tabStopTaskId}
                onFocusTask={handleFocusTask}
                onOpenDatePicker={handleOpenDatePicker}
                onToggleCollapse={() => setExpandedGroups(prev => ({ ...prev, completed: !prev.completed }))}
                showDates={false}
              />
            </div>
          </>
        ) : (
          <>
            <div ref={overdueRef}>
              <TaskGroup
                title="逾期任务"
                tasks={overdueTasks}
                onComplete={handleCompleteTask}
                onDelete={handleDeleteTask}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                subtasksByParent={subtasksByParent}
                hoveredTaskId={hoveredTaskId}
                selectedTaskId={state.selectedTaskId}
                onHoverTask={onHoverTask}
                onSelectTask={handleSelectTask}
                tabStopTaskId={tabStopTaskId}
                onFocusTask={handleFocusTask}
                onOpenDatePicker={handleOpenDatePicker}
                onToggleCollapse={() => setExpandedGroups(prev => ({ ...prev, overdue: !prev.overdue }))}
                showDates
                collapsed={!expandedGroups.overdue}
              />
            </div>
            <div ref={todayRef}>
              <TaskGroup
                title="今天的任务"
                tasks={todayTasks}
                onComplete={handleCompleteTask}
                onDelete={handleDeleteTask}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                subtasksByParent={subtasksByParent}
                hoveredTaskId={hoveredTaskId}
                selectedTaskId={state.selectedTaskId}
                onHoverTask={onHoverTask}
                onSelectTask={handleSelectTask}
                tabStopTaskId={tabStopTaskId}
                onFocusTask={handleFocusTask}
                onOpenDatePicker={handleOpenDatePicker}
                onToggleCollapse={() => setExpandedGroups(prev => ({ ...prev, today: !prev.today }))}
                showDates
                collapsed={!expandedGroups.today}
              />
            </div>
            <div ref={weekRef}>
              <TaskGroup
                title="本周任务"
                tasks={thisWeekTasks}
                onComplete={handleCompleteTask}
                onDelete={handleDeleteTask}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                subtasksByParent={subtasksByParent}
                hoveredTaskId={hoveredTaskId}
                selectedTaskId={state.selectedTaskId}
                onHoverTask={onHoverTask}
                onSelectTask={handleSelectTask}
                tabStopTaskId={tabStopTaskId}
                onFocusTask={handleFocusTask}
                onOpenDatePicker={handleOpenDatePicker}
                onToggleCollapse={() => setExpandedGroups(prev => ({ ...prev, week: !prev.week }))}
                showDates
                collapsed={!expandedGroups.week}
              />
            </div>
            <div ref={unscheduledRef}>
              <TaskGroup
                title="未安排任务"
                tasks={unscheduledTasks}
                onComplete={handleCompleteTask}
                onDelete={handleDeleteTask}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                subtasksByParent={subtasksByParent}
                hoveredTaskId={hoveredTaskId}
                selectedTaskId={state.selectedTaskId}
                onHoverTask={onHoverTask}
                onSelectTask={handleSelectTask}
                tabStopTaskId={tabStopTaskId}
                onFocusTask={handleFocusTask}
                onOpenDatePicker={handleOpenDatePicker}
                onToggleCollapse={() => setExpandedGroups(prev => ({ ...prev, unscheduled: !prev.unscheduled }))}
                showDates={false}
                collapsed={!expandedGroups.unscheduled}
              />
            </div>
            <div ref={completedRef}>
              <TaskGroup
                title="已完成任务"
                tasks={completedTasks}
                onComplete={handleCompleteTask}
                onDelete={handleDeleteTask}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                subtasksByParent={subtasksByParent}
                collapsed={!expandedGroups.completed}
                hoveredTaskId={hoveredTaskId}
                selectedTaskId={state.selectedTaskId}
                onHoverTask={onHoverTask}
                onSelectTask={handleSelectTask}
                tabStopTaskId={tabStopTaskId}
                onFocusTask={handleFocusTask}
                onOpenDatePicker={handleOpenDatePicker}
                onToggleCollapse={() => setExpandedGroups(prev => ({ ...prev, completed: !prev.completed }))}
                showDates
              />
            </div>
          </>
        )}
      </div>

      <div className="task-pool-input">
        <textarea
          ref={textareaRef}
          className="app-input"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          onKeyDown={handleComposerKeyDown}
          placeholder="输入任务名称...&#10;Ctrl+Enter 提交"
          rows={2}
        />
      </div>

      {datePickerTask && (
        <DatePickerDialog
          task={datePickerTask}
          onClose={handleCloseDatePicker}
          onAddDate={addDateToTask}
          onRemoveDate={removeDateFromTask}
          onClearDates={(taskId) => updateTask(taskId, { dates: [] })}
        />
      )}

      {undoState && (
        <UndoToast message={undoState.message} onUndo={handleUndo} />
      )}
    </div>
  );
}