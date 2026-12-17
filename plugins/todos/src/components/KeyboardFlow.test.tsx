import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WorkspaceSettings } from './WorkspaceSettings';
import { KeyboardShortcutPanel } from './KeyboardShortcutPanel';
import { Header } from './Header';
import { TaskPool } from './Task/TaskPool';
import { AppProvider } from '../context/AppContext';
import { DEFAULT_WORKSPACE_CONFIGS } from '../constants/colorSchemes';
import { Task } from '../types';

function SettingsHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>打开设置</button>
      {open && (
        <WorkspaceSettings
          configs={DEFAULT_WORKSPACE_CONFIGS}
          onUpdate={() => {}}
          layoutMode="split"
          onChangeLayoutMode={() => {}}
          colorMode="random"
          onChangeColorMode={() => {}}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function ShortcutsHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>打开指引</button>
      <KeyboardShortcutPanel visible={open} onClose={() => setOpen(false)} />
    </>
  );
}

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

describe('dialog keyboard accessibility', () => {
  it('moves focus into WorkspaceSettings, traps Tab, closes with Esc and restores focus', async () => {
    render(<SettingsHarness />);
    const trigger = screen.getByRole('button', { name: '打开设置' });
    act(() => trigger.focus());
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: '工作空间设置' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    const closeButton = screen.getByRole('button', { name: '关闭设置' });
    await waitFor(() => expect(document.activeElement).toBe(closeButton));

    const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button'));
    const lastButton = buttons[buttons.length - 1];

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(lastButton);

    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(closeButton);

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.activeElement).toBe(trigger);
  });

  it('traps focus in KeyboardShortcutPanel, closes with Esc and restores focus', async () => {
    render(<ShortcutsHarness />);
    const trigger = screen.getByRole('button', { name: '打开指引' });
    act(() => trigger.focus());
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: '操作指引' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    const closeButton = screen.getByRole('button', { name: '关闭 (Esc)' });
    await waitFor(() => expect(document.activeElement).toBe(closeButton));

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.activeElement).toBe(trigger);
  });

  it('shows the task keyboard shortcuts in the panel', () => {
    render(<KeyboardShortcutPanel visible onClose={() => {}} />);
    expect(screen.getByText('任务操作')).toBeInTheDocument();
    expect(screen.getByText('设置日期')).toBeInTheDocument();
    expect(screen.getByText('添加子任务')).toBeInTheDocument();
    expect(screen.getByText('删除（可撤销）')).toBeInTheDocument();
  });
});

describe('search Escape flow', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('clears the search and returns focus to the task list', async () => {
    localStorage.setItem('todos-data', JSON.stringify({
      version: '1.0.0',
      workspaces: { work: [makeTask('a', '任务 A')], life: [], study: [] },
      currentWorkspace: 'work',
      workspaceConfigs: DEFAULT_WORKSPACE_CONFIGS,
      viewMode: 'week',
      layoutMode: 'split',
      currentDate: '2026-01-15'
    }));

    render(
      <AppProvider>
        <Header />
        <TaskPool />
      </AppProvider>
    );

    const search = await screen.findByLabelText('搜索任务...') as HTMLInputElement;
    fireEvent.change(search, { target: { value: '任务' } });
    expect(search.value).toBe('任务');
    search.focus();

    fireEvent.keyDown(search, { key: 'Escape' });

    expect(search.value).toBe('');
    const row = document.querySelector('.task-item[data-task-id="a"]') as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(row));
  });
});
