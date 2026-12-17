import { renderHook, act } from '@testing-library/react';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';
import { appReducer, initialState } from '../reducers/appReducer';
import { Task } from '../types';
import { DEFAULT_WORKSPACE_CONFIGS } from '../constants/colorSchemes';

function createKeyboardEvent(key: string, options: Partial<KeyboardEventInit> = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key, bubbles: true, ...options });
}

describe('useKeyboardShortcuts calendar navigation', () => {
  it('calls calendar handlers for Alt+Arrow and Alt+T', () => {
    const onCalendarPrev = jest.fn();
    const onCalendarNext = jest.fn();
    const onCalendarToday = jest.fn();
    renderHook(() => useKeyboardShortcuts({ onCalendarPrev, onCalendarNext, onCalendarToday }));

    act(() => {
      window.dispatchEvent(createKeyboardEvent('ArrowLeft', { altKey: true }));
      window.dispatchEvent(createKeyboardEvent('ArrowRight', { altKey: true }));
      window.dispatchEvent(createKeyboardEvent('t', { altKey: true }));
    });

    expect(onCalendarPrev).toHaveBeenCalledTimes(1);
    expect(onCalendarNext).toHaveBeenCalledTimes(1);
    expect(onCalendarToday).toHaveBeenCalledTimes(1);
  });

  it('does not intercept Alt shortcuts while typing in an input', () => {
    const onCalendarToday = jest.fn();
    renderHook(() => useKeyboardShortcuts({ onCalendarToday }));

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();

    act(() => {
      input.dispatchEvent(createKeyboardEvent('t', { altKey: true }));
    });

    expect(onCalendarToday).not.toHaveBeenCalled();
    input.remove();
  });
});

describe('appReducer RESTORE_TASKS', () => {
  it('restores deleted tasks at their original positions', () => {
    const make = (id: string, parentId?: string): Task => ({
      id,
      title: id,
      priority: 'medium',
      dates: [],
      status: 'todo',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      parentId
    });
    const a = make('a');
    const b = make('b');
    const c = make('c');
    const b1 = make('b1', 'b');
    const state = {
      ...initialState,
      workspaceConfigs: DEFAULT_WORKSPACE_CONFIGS,
      workspaces: { work: [a, b, c, b1], life: [], study: [] }
    };

    const afterDelete = appReducer(state, { type: 'DELETE_TASK', payload: { taskId: 'b' } });
    expect(afterDelete.workspaces.work.map(t => t.id)).toEqual(['a', 'c']);

    const afterRestore = appReducer(afterDelete, {
      type: 'RESTORE_TASKS',
      payload: {
        workspace: 'work',
        tasks: [
          { task: b, index: 1 },
          { task: b1, index: 3 }
        ]
      }
    });
    expect(afterRestore.workspaces.work.map(t => t.id)).toEqual(['a', 'b', 'c', 'b1']);
  });
});
