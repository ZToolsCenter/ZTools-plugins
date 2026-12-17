import { render, screen, fireEvent } from '@testing-library/react';
import { ReactNode } from 'react';
import { CalendarView } from './CalendarView';
import { AppProvider } from '../../context/AppContext';
import { loadData } from '../../utils/storageUtils';
import { formatDate } from '../../utils/dateUtils';
import { DEFAULT_WORKSPACE_CONFIGS } from '../../constants/colorSchemes';

jest.mock('../../utils/storageUtils', () => ({
  loadData: jest.fn(),
  saveData: jest.fn(),
  loadWorkspaceConfigs: jest.fn(() => [
    { id: 'work', name: '工作', colorScheme: 'teal', order: 0 },
    { id: 'life', name: '生活', colorScheme: 'orange', order: 1 },
    { id: 'study', name: '学习', colorScheme: 'purple', order: 2 },
  ]),
  saveWorkspaceConfigs: jest.fn(),
}));

const mockedLoadData = loadData as jest.Mock;

function wrapper({ children }: { children: ReactNode }) {
  return <AppProvider>{children}</AppProvider>;
}

describe('CalendarView', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedLoadData.mockReturnValue(null);
  });

  it('renders calendar nav', () => {
    const { container } = render(<CalendarView />, { wrapper });
    expect(screen.getAllByText('今天').length).toBeGreaterThan(0);
    expect(container.querySelector('.lucide-chevron-left')).toBeInTheDocument();
    expect(container.querySelector('.lucide-chevron-right')).toBeInTheDocument();
  });

  it('renders with calendar-view class', () => {
    const { container } = render(<CalendarView />, { wrapper });
    expect(container.querySelector('.calendar-view')).toBeInTheDocument();
  });

  it('renders week view by default', () => {
    const { container } = render(<CalendarView />, { wrapper });
    expect(container.querySelector('.week-view')).toBeInTheDocument();
  });

  it('highlights the clicked day after jumping from month to week view', () => {
    const today = formatDate(new Date());
    mockedLoadData.mockReturnValue({
      version: '1.0.0',
      workspaces: { work: [], life: [], study: [] },
      currentWorkspace: 'work',
      workspaceConfigs: DEFAULT_WORKSPACE_CONFIGS,
      viewMode: 'month',
      layoutMode: 'split',
      taskViewMode: 'tag',
      taskColorMode: 'random',
      currentDate: today,
    });

    const { container } = render(<CalendarView />, { wrapper });
    fireEvent.click(container.querySelector(`.day-cell[data-date="${today}"]`)!);

    const weekView = container.querySelector('.week-view')!;
    expect(weekView).toBeInTheDocument();
    const focusedRows = container.querySelectorAll('.day-row.focused');
    expect(focusedRows).toHaveLength(1);
    expect(focusedRows[0]).toHaveAttribute('data-date', today);
  });
});
