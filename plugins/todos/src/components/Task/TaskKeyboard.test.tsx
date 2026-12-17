import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TaskPool } from './TaskPool';
import { AppProvider, useAppContext } from '../../context/AppContext';
import { DEFAULT_WORKSPACE_CONFIGS } from '../../constants/colorSchemes';
import { Task } from '../../types';

const makeTask = (id: string, title: string, overrides: Partial<Task> = {}): Task => ({
  id,
  title,
  priority: 'medium',
  dates: [],
  status: 'todo',
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
  ...overrides
});

const localDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const todayStr = () => localDate(new Date());

const offsetDate = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return localDate(date);
};

function seedStorage(tasks: Task[], overrides: Record<string, unknown> = {}) {
  localStorage.setItem('todos-data', JSON.stringify({
    version: '1.0.0',
    workspaces: { work: tasks, life: [], study: [] },
    currentWorkspace: 'work',
    workspaceConfigs: DEFAULT_WORKSPACE_CONFIGS,
    viewMode: 'week',
    currentDate: '2026-01-15',
    ...overrides
  }));
}

function CurrentDateProbe() {
  const { state } = useAppContext();
  return <span data-testid="currentDate">{state.currentDate}</span>;
}

function renderPool(extra?: React.ReactNode) {
  return render(
    <AppProvider>
      {extra}
      <TaskPool />
    </AppProvider>
  );
}

const taskRow = (id: string) =>
  document.querySelector(`.task-item[data-task-id="${id}"]`) as HTMLElement;

describe('TaskPool keyboard interactions', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('roving focus and arrow navigation', () => {
    it('puts only one task in the tab order and moves focus with arrow keys', async () => {
      seedStorage([
        makeTask('a', '任务 A', { dates: [todayStr()] }),
        makeTask('b', '任务 B'),
        makeTask('c', '任务 C')
      ]);
      renderPool(<CurrentDateProbe />);

      await waitFor(() => expect(taskRow('a')).toHaveAttribute('tabindex', '0'));
      expect(taskRow('b')).toHaveAttribute('tabindex', '-1');
      expect(taskRow('c')).toHaveAttribute('tabindex', '-1');

      act(() => taskRow('a').focus());
      fireEvent.keyDown(taskRow('a'), { key: 'ArrowDown' });

      expect(document.activeElement).toBe(taskRow('b'));

      fireEvent.keyDown(taskRow('b'), { key: 'ArrowDown' });
      expect(document.activeElement).toBe(taskRow('c'));

      fireEvent.keyDown(taskRow('c'), { key: 'ArrowUp' });
      expect(document.activeElement).toBe(taskRow('b'));
    });

    it('focusing a scheduled task jumps the calendar to its deadline', async () => {
      seedStorage([
        makeTask('a', '任务 A', { dates: [todayStr()] }),
        makeTask('b', '任务 B')
      ]);
      renderPool(<CurrentDateProbe />);

      await waitFor(() => expect(taskRow('a')).toBeInTheDocument());
      act(() => taskRow('a').focus());

      expect(screen.getByTestId('currentDate')).toHaveTextContent(todayStr());
    });
  });

  describe('task actions', () => {
    it('completes a task with Space and moves focus to the next visible task', async () => {
      seedStorage([
        makeTask('a', '任务 A'),
        makeTask('b', '任务 B')
      ]);
      renderPool();

      await waitFor(() => expect(taskRow('a')).toBeInTheDocument());
      act(() => taskRow('a').focus());
      fireEvent.keyDown(taskRow('a'), { key: ' ' });

      await waitFor(() => expect(taskRow('a')).not.toBeInTheDocument());
      expect(document.activeElement).toBe(taskRow('b'));

      // 已完成分组默认折叠，展开后能看到刚完成的任务
      fireEvent.click(screen.getByRole('button', { name: /已完成任务/ }));
      expect(taskRow('a')).toHaveClass('completed');
    });

    it('edits the title with Enter, commits with Enter and restores focus', async () => {
      seedStorage([makeTask('a', '原标题')]);
      renderPool();

      await waitFor(() => expect(taskRow('a')).toBeInTheDocument());
      act(() => taskRow('a').focus());
      fireEvent.keyDown(taskRow('a'), { key: 'Enter' });

      const input = screen.getByLabelText('编辑任务标题') as HTMLInputElement;
      expect(document.activeElement).toBe(input);

      fireEvent.change(input, { target: { value: '新标题' } });
      fireEvent.keyDown(input, { key: 'Enter' });

      await waitFor(() => expect(screen.getByText('新标题')).toBeInTheDocument());
      expect(document.activeElement).toBe(taskRow('a'));
    });

    it('cancels title editing with Escape and restores focus', async () => {
      seedStorage([makeTask('a', '原标题')]);
      renderPool();

      await waitFor(() => expect(taskRow('a')).toBeInTheDocument());
      act(() => taskRow('a').focus());
      fireEvent.keyDown(taskRow('a'), { key: 'Enter' });
      const input = screen.getByLabelText('编辑任务标题');
      fireEvent.change(input, { target: { value: '改一半' } });
      fireEvent.keyDown(input, { key: 'Escape' });

      await waitFor(() => expect(screen.queryByLabelText('编辑任务标题')).not.toBeInTheDocument());
      expect(screen.getByText('原标题')).toBeInTheDocument();
      expect(document.activeElement).toBe(taskRow('a'));
    });

    it('edits the description with Shift+Enter', async () => {
      seedStorage([makeTask('a', '任务 A')]);
      renderPool();

      await waitFor(() => expect(taskRow('a')).toBeInTheDocument());
      act(() => taskRow('a').focus());
      fireEvent.keyDown(taskRow('a'), { key: 'Enter', shiftKey: true });

      const textarea = screen.getByLabelText('编辑任务描述') as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: '新的描述' } });
      fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });

      await waitFor(() => expect(screen.getByText('新的描述')).toBeInTheDocument());
      expect(document.activeElement).toBe(taskRow('a'));
    });

    it('deletes with Delete, shows undo toast, and restores the task with its subtask', async () => {
      seedStorage([
        makeTask('a', '任务 A'),
        makeTask('b', '任务 B'),
        makeTask('a1', '任务 A 的子任务', { parentId: 'a' })
      ]);
      renderPool();

      await waitFor(() => expect(taskRow('a')).toBeInTheDocument());
      act(() => taskRow('a').focus());
      fireEvent.keyDown(taskRow('a'), { key: 'Delete' });

      await waitFor(() => expect(screen.queryByText('任务 A')).not.toBeInTheDocument());
      expect(screen.queryByText('任务 A 的子任务')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(taskRow('b'));
      expect(screen.getByText('已删除「任务 A」')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '撤销' }));

      await waitFor(() => expect(screen.getByText('任务 A')).toBeInTheDocument());
      expect(screen.getByText('任务 A 的子任务')).toBeInTheDocument();
      expect(screen.queryByText('已删除「任务 A」')).not.toBeInTheDocument();
    });
  });

  describe('subtasks', () => {
    it('opens the subtask input with A and adds a subtask with Enter', async () => {
      seedStorage([makeTask('a', '主任务')]);
      renderPool();

      await waitFor(() => expect(taskRow('a')).toBeInTheDocument());
      act(() => taskRow('a').focus());
      fireEvent.keyDown(taskRow('a'), { key: 'a' });

      const input = screen.getByLabelText('子任务名称');
      expect(document.activeElement).toBe(input);
      fireEvent.change(input, { target: { value: '子任务 1' } });
      fireEvent.keyDown(input, { key: 'Enter' });

      expect(screen.getByText('子任务 1')).toBeInTheDocument();
    });

    it('cancels subtask input with Escape and returns focus to the parent row', async () => {
      seedStorage([makeTask('a', '主任务')]);
      renderPool();

      await waitFor(() => expect(taskRow('a')).toBeInTheDocument());
      act(() => taskRow('a').focus());
      fireEvent.keyDown(taskRow('a'), { key: 'a' });
      const input = screen.getByLabelText('子任务名称');
      fireEvent.keyDown(input, { key: 'Escape' });

      await waitFor(() => expect(screen.queryByLabelText('子任务名称')).not.toBeInTheDocument());
      expect(document.activeElement).toBe(taskRow('a'));
    });

    it('collapses and expands subtasks with ArrowLeft / ArrowRight on the parent row', async () => {
      seedStorage([
        makeTask('a', '主任务'),
        makeTask('a1', '子任务', { parentId: 'a' })
      ]);
      renderPool();

      await waitFor(() => expect(taskRow('a1')).toBeInTheDocument());
      act(() => taskRow('a').focus());

      fireEvent.keyDown(taskRow('a'), { key: 'ArrowLeft' });
      expect(taskRow('a1')).toBeNull();

      fireEvent.keyDown(taskRow('a'), { key: 'ArrowRight' });
      expect(taskRow('a1')).toBeInTheDocument();
    });
  });

  describe('date picker', () => {
    it('opens with D, toggles a date with Enter, and closes with Escape returning focus', async () => {
      seedStorage([makeTask('a', '任务 A')]);
      renderPool();

      await waitFor(() => expect(taskRow('a')).toBeInTheDocument());
      act(() => taskRow('a').focus());
      fireEvent.keyDown(taskRow('a'), { key: 'd' });

      const dialog = screen.getByRole('dialog');
      expect(dialog).toBeInTheDocument();
      const cursorButton = dialog.querySelector('[data-autofocus="true"]') as HTMLElement;
      expect(cursorButton).toBeTruthy();
      expect(document.activeElement).toBe(cursorButton);

      const initialDate = cursorButton.getAttribute('data-date-picker-date');
      fireEvent.keyDown(cursorButton, { key: 'ArrowRight' });
      const nextDate = offsetDate(1);
      expect(initialDate).toBe(todayStr());
      const movedButton = dialog.querySelector(`[data-date-picker-date="${nextDate}"]`) as HTMLElement;
      expect(document.activeElement).toBe(movedButton);

      fireEvent.keyDown(movedButton, { key: 'Enter' });
      expect(dialog.querySelector(`[data-date-picker-date="${nextDate}"]`)).toHaveAttribute('aria-pressed', 'true');

      fireEvent.keyDown(movedButton, { key: 'Enter' });
      expect(dialog.querySelector(`[data-date-picker-date="${nextDate}"]`)).toHaveAttribute('aria-pressed', 'false');

      fireEvent.keyDown(movedButton, { key: 'Enter' });
      fireEvent.keyDown(movedButton, { key: 'Escape' });

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(document.activeElement).toBe(taskRow('a'));
      expect(taskRow('a').querySelector('.task-dates')).not.toBeNull();
    });

    it('moves months with PageDown, jumps to today with T, and clears dates with Backspace', async () => {
      const initialDate = todayStr();
      const [year, month, day] = initialDate.split('-').map(Number);
      const nextMonth = new Date(year, month, day);
      const nextMonthStr = localDate(nextMonth);

      seedStorage([makeTask('a', '任务 A', { dates: [initialDate] })]);
      renderPool();

      await waitFor(() => expect(taskRow('a')).toBeInTheDocument());
      act(() => taskRow('a').focus());
      fireEvent.keyDown(taskRow('a'), { key: 'd' });

      const dialog = screen.getByRole('dialog');
      const initial = dialog.querySelector('[data-autofocus="true"]') as HTMLElement;
      expect(initial).toHaveAttribute('data-date-picker-date', initialDate);

      fireEvent.keyDown(initial, { key: 'PageDown' });
      expect(dialog.querySelector('[data-autofocus="true"]')).toHaveAttribute('data-date-picker-date', nextMonthStr);

      fireEvent.keyDown(dialog.querySelector('[data-autofocus="true"]') as HTMLElement, { key: 't' });
      expect(dialog.querySelector('[data-autofocus="true"]')).toHaveAttribute('data-date-picker-date', todayStr());

      fireEvent.keyDown(dialog.querySelector('[data-autofocus="true"]') as HTMLElement, { key: 'Backspace' });
      fireEvent.keyDown(dialog.querySelector('[data-autofocus="true"]') as HTMLElement, { key: 'Escape' });

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(taskRow('a').querySelector('.task-dates')).toBeNull();
    });
  });

  describe('group headers', () => {
    it('toggles groups with ArrowLeft / ArrowRight and exposes aria-expanded', async () => {
      seedStorage([makeTask('a', '任务 A')]);
      renderPool();

      const header = await screen.findByRole('button', { name: /未安排任务/ });
      expect(header).toHaveAttribute('aria-expanded', 'true');

      act(() => header.focus());
      fireEvent.keyDown(header, { key: 'ArrowLeft' });
      expect(header).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByText('任务 A')).not.toBeInTheDocument();

      fireEvent.keyDown(header, { key: 'ArrowRight' });
      expect(header).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByText('任务 A')).toBeInTheDocument();
    });
  });

  describe('composer', () => {
    it('clears and returns focus to the task list with Escape', async () => {
      seedStorage([makeTask('a', '任务 A')]);
      renderPool();

      await waitFor(() => expect(taskRow('a')).toBeInTheDocument());
      const composer = screen.getByPlaceholderText(/输入任务名称/) as HTMLTextAreaElement;
      fireEvent.change(composer, { target: { value: '写一半' } });
      composer.focus();
      fireEvent.keyDown(composer, { key: 'Escape' });

      expect(composer.value).toBe('');
      expect(document.activeElement).toBe(taskRow('a'));
    });
  });
});
