import { render, screen, fireEvent } from '@testing-library/react';
import { DayCell, getDensityLevel } from './DayCell';
import { Task } from '../../types';
import { getTaskColor } from '../../utils/colorUtils';

const createMockTask = (overrides: Partial<Task> = {}): Task => ({
  id: '1',
  title: 'Test Task',
  priority: 'medium',
  dates: ['2026-07-08'],
  status: 'todo',
  createdAt: '2026-07-01',
  updatedAt: '2026-07-01',
  ...overrides,
});

describe('DayCell', () => {
  it('renders day number', () => {
    render(
      <DayCell
        date="2026-07-08"
        tasks={[]}
        isToday={false}
        isCurrentMonth={true}
      />
    );
    expect(screen.getByText('8')).toBeInTheDocument();
  });

  it('renders today class on date when isToday is true', () => {
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={[]}
        isToday={true}
        isCurrentMonth={true}
      />
    );
    const cellDate = container.querySelector('.cell-date');
    expect(cellDate).toHaveClass('today');
  });

  it('applies today class on container when isToday is true', () => {
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={[]}
        isToday={true}
        isCurrentMonth={true}
      />
    );
    expect(container.querySelector('.day-cell')).toHaveClass('today');
  });

  it('applies other-month class when not current month', () => {
    const { container } = render(
      <DayCell
        date="2026-06-30"
        tasks={[]}
        isToday={false}
        isCurrentMonth={false}
      />
    );
    expect(container.querySelector('.day-cell')).toHaveClass('other-month');
  });

  it('shows pips instead of titles or numeric counts', () => {
    const tasks = [
      createMockTask({ id: '1', title: 'Task 1' }),
      createMockTask({ id: '2', title: 'Task 2' }),
      createMockTask({ id: '3', title: 'Task 3' }),
    ];
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={tasks}
        isToday={false}
        isCurrentMonth={true}
        maxTaskCount={3}
      />
    );
    expect(container.querySelectorAll('.cell-pip')).toHaveLength(3);
    expect(container.querySelector('.cell-count')).toBeNull();
    expect(screen.queryByText('Task 1')).not.toBeInTheDocument();
    expect(container.querySelector('.task-chip')).toBeNull();
  });

  it('shows no pips when there are no tasks', () => {
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={[]}
        isToday={false}
        isCurrentMonth={true}
      />
    );
    expect(container.querySelector('.cell-count')).toBeNull();
    expect(container.querySelectorAll('.cell-pip')).toHaveLength(0);
  });

  it('renders pending pips first and done pips as hollow rings', () => {
    const tasks = [
      createMockTask({ id: '1', title: 'Done', status: 'done' }),
      createMockTask({ id: '2', title: 'Todo A', status: 'todo' }),
      createMockTask({ id: '3', title: 'Todo B', status: 'todo' }),
      createMockTask({ id: '4', title: 'Done B', status: 'done' }),
    ];
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={tasks}
        isToday={false}
        isCurrentMonth={true}
        maxTaskCount={4}
      />
    );
    const pips = Array.from(container.querySelectorAll('.cell-pip'));
    expect(pips).toHaveLength(4);
    expect(pips.slice(0, 2).every(p => p.classList.contains('pending'))).toBe(true);
    expect(pips.slice(2).every(p => p.classList.contains('done'))).toBe(true);
  });

  it('caps pips at 8 and shows the overflow count', () => {
    const tasks = Array.from({ length: 10 }, (_, i) =>
      createMockTask({ id: `t-${i}`, title: `Task ${i}` })
    );
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={tasks}
        isToday={false}
        isCurrentMonth={true}
        maxTaskCount={10}
      />
    );
    expect(container.querySelectorAll('.cell-pip')).toHaveLength(8);
    expect(container.querySelector('.cell-pip-more')).toHaveTextContent('+2');
  });

  it('maps task count to density level relative to the month maximum', () => {
    expect(getDensityLevel(0, 4)).toBe(0);
    expect(getDensityLevel(1, 4)).toBe(1);
    expect(getDensityLevel(2, 4)).toBe(2);
    expect(getDensityLevel(4, 4)).toBe(4);
    expect(getDensityLevel(3, 3)).toBe(4);
  });

  it('tints busier days more strongly using the workspace accent', () => {
    const tasks = [
      createMockTask({ id: '1', title: 'A' }),
      createMockTask({ id: '2', title: 'B' }),
      createMockTask({ id: '3', title: 'C' }),
    ];
    const quiet = render(
      <DayCell
        date="2026-07-08"
        tasks={tasks.slice(0, 1)}
        isToday={false}
        isCurrentMonth={true}
        maxTaskCount={3}
        accentColor={{ primary: '#0F766E', border: 'rgba(15,118,110,0.3)' }}
      />
    );
    const busy = render(
      <DayCell
        date="2026-07-09"
        tasks={tasks}
        isToday={false}
        isCurrentMonth={true}
        maxTaskCount={3}
        accentColor={{ primary: '#0F766E', border: 'rgba(15,118,110,0.3)' }}
      />
    );
    const quietBg = (quiet.container.querySelector('.day-cell') as HTMLElement).style.getPropertyValue('--density-bg');
    const busyBg = (busy.container.querySelector('.day-cell') as HTMLElement).style.getPropertyValue('--density-bg');
    expect(quietBg).not.toBe(busyBg);
    expect(quiet.container.querySelector('.day-cell')).toHaveClass('level-2');
    expect(busy.container.querySelector('.day-cell')).toHaveClass('level-4');
  });

  it('builds a tooltip with breakdown and task titles', () => {
    const tasks = [
      createMockTask({ id: '1', title: '写周报', status: 'todo' }),
      createMockTask({ id: '2', title: '买菜', status: 'done' }),
    ];
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={tasks}
        isToday={false}
        isCurrentMonth={true}
        maxTaskCount={2}
      />
    );
    const title = container.querySelector('.day-cell')!.getAttribute('title')!;
    expect(title).toContain('2 项');
    expect(title).toContain('待办 1');
    expect(title).toContain('已完成 1');
    expect(title).toContain('· 写周报');
    expect(title).toContain('✓ 买菜');
  });

  it('highlights cells containing the hovered or selected task', () => {
    const tasks = [
      createMockTask({ id: 'task-a', title: 'A' }),
      createMockTask({ id: 'task-b', title: 'B' }),
    ];
    const { container, rerender } = render(
      <DayCell
        date="2026-07-08"
        tasks={tasks}
        isToday={false}
        isCurrentMonth={true}
        hoveredTaskId="task-a"
      />
    );
    expect(container.querySelector('.day-cell')).toHaveClass('contains-hovered');

    rerender(
      <DayCell
        date="2026-07-08"
        tasks={tasks}
        isToday={false}
        isCurrentMonth={true}
        hoveredTaskId="other-task"
        selectedTaskId="task-b"
      />
    );
    const cell = container.querySelector('.day-cell')!;
    expect(cell).not.toHaveClass('contains-hovered');
    expect(cell).toHaveClass('contains-selected');
  });

  it('sets data-date attribute', () => {
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={[]}
        isToday={false}
        isCurrentMonth={true}
      />
    );
    expect(container.querySelector('.day-cell')).toHaveAttribute('data-date', '2026-07-08');
  });

  it('calls onDragOver when dragging over', () => {
    const handleDragOver = jest.fn();
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={[]}
        isToday={false}
        isCurrentMonth={true}
        onDragOver={handleDragOver}
      />
    );
    fireEvent.dragOver(container.querySelector('.day-cell')!);
    expect(handleDragOver).toHaveBeenCalledTimes(1);
  });

  it('calls onDrop when dropped on', () => {
    const handleDrop = jest.fn();
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={[]}
        isToday={false}
        isCurrentMonth={true}
        onDrop={handleDrop}
      />
    );
    fireEvent.drop(container.querySelector('.day-cell')!);
    expect(handleDrop).toHaveBeenCalledTimes(1);
  });

  it('applies drag-over class when dropTarget matches date', () => {
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={[]}
        isToday={false}
        isCurrentMonth={true}
        dropTarget="2026-07-08"
      />
    );
    expect(container.querySelector('.day-cell')).toHaveClass('drag-over');
  });

  it('does not apply drag-over class when dropTarget does not match date', () => {
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={[]}
        isToday={false}
        isCurrentMonth={true}
        dropTarget="2026-07-09"
      />
    );
    expect(container.querySelector('.day-cell')).not.toHaveClass('drag-over');
  });

  it('calls onDragLeave when drag leaves', () => {
    const handleDragLeave = jest.fn();
    const { container } = render(
      <DayCell
        date="2026-07-08"
        tasks={[]}
        isToday={false}
        isCurrentMonth={true}
        onDragLeave={handleDragLeave}
      />
    );
    fireEvent.dragLeave(container.querySelector('.day-cell')!);
    expect(handleDragLeave).toHaveBeenCalledTimes(1);
  });
});
