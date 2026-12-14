import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import { FakeCalendarApi } from './google/fakeCalendarApi';
import { PlannerService } from './state/service';
import { parseDescription } from './lib/metadata';
import { PROP } from './lib/model';
import { addDays, startOfDay } from './lib/time';
import { defaultRoutineMeta } from './lib/metadata';
import { createDemoService } from './demo';
import { settingsFromProps } from './lib/settings';

let api: FakeCalendarApi;
let service: PlannerService;

const planning = () => api.findCalendar('Planning')!.id;
const liveEvents = () => api.events(planning()).filter((e) => e.status !== 'cancelled');
const storedSettings = () => settingsFromProps(api.events(planning()).find((e) => e.extendedProperties?.private?.[PROP.kind] === 'settings')?.extendedProperties?.private);
const taskEvents = () => liveEvents().filter((e) => e.extendedProperties?.private?.[PROP.kind] === 'task');

async function renderApp() {
  api = new FakeCalendarApi('me@example.com');
  service = new PlannerService({ api, calendarName: 'Planning' });
  const user = userEvent.setup();
  render(<App service={service} />);
  await screen.findByRole('tab', { name: /Calendar/ });
  return user;
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

describe('login screen', () => {
  it('explains the one-time setup when no client id is configured and offers the demo', () => {
    render(<App />);
    expect(screen.getByText(/One-time setup/)).toBeInTheDocument();
    expect(screen.getByText('VITE_GOOGLE_CLIENT_ID')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Try the demo/ })).toBeInTheDocument();
  });
});

describe('demo mode', () => {
  it('seeds example data once and persists it', async () => {
    const first = createDemoService('Planning');
    await first.service.init();
    await first.seed();
    const s = first.service.getState();
    expect(s.model.tasks.length).toBeGreaterThanOrEqual(5);
    expect(s.model.routines.length).toBe(3);
    await new Promise((r) => setTimeout(r, 300)); // debounced save
    const second = createDemoService('Planning');
    await second.service.init();
    await second.seed(); // no-op for existing data
    expect(second.service.getState().model.tasks.length).toBe(s.model.tasks.length);
    second.reset();
    expect(localStorage.getItem('planner.demoCalendar')).toBeNull();
  });
});

describe('app', () => {
  it('connects, creates the Planning calendar and shows the week', async () => {
    await renderApp();
    expect(api.findCalendar('Planning')).toBeDefined();
    expect(screen.getByText('📅 Planning')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Week schedule' })).toBeInTheDocument();
  });

  it('quick add understands shortcuts and creates the event', async () => {
    const user = await renderApp();
    await user.type(screen.getByLabelText('Quick add task'), 'Write report 90m !! #Work by:2099-01-01 17:00');
    expect(screen.getByText(/1h 30m · #Work · must finish by/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(taskEvents()).toHaveLength(1));
    const e = taskEvents()[0];
    expect(e.summary).toBe('Write report');
    const f = parseDescription(e.description).fields;
    expect(f).toMatchObject({ duration: '1h 30m', urgent: 'yes', important: 'yes', labels: 'Work', harddeadline: '2099-01-01 17:00' });
    expect(await screen.findByText(/Planned “Write report”/)).toBeInTheDocument();
    expect((screen.getByLabelText('Quick add task') as HTMLInputElement).value).toBe('');
  });

  it('quick add creates unknown labels', async () => {
    const user = await renderApp();
    await user.type(screen.getByLabelText('Quick add task'), 'Practice scales #Music{Enter}');
    await waitFor(() => expect(taskEvents()).toHaveLength(1));
    expect(service.getState().settings.labels.some((l) => l.name === 'Music')).toBe(true);
  });

  it('creates a pinned task with the full editor', async () => {
    const user = await renderApp();
    await user.click(screen.getByRole('tab', { name: /Tasks/ }));
    await user.click(screen.getByRole('button', { name: '+ New task' }));
    const dialog = screen.getByRole('dialog', { name: 'New task' });
    await user.type(within(dialog).getByLabelText('Title'), 'Doctor');
    await user.click(within(dialog).getByRole('radio', { name: 'Fixed start' }));
    const when = addDays(startOfDay(new Date()), 3);
    const pad2 = (n: number) => String(n).padStart(2, '0');
    fireEvent.change(within(dialog).getByLabelText('Fixed start'), { target: { value: `${when.getFullYear()}-${pad2(when.getMonth() + 1)}-${pad2(when.getDate())}` } });
    // 24-hour text field (no AM/PM)
    fireEvent.change(within(dialog).getByLabelText('Fixed start time'), { target: { value: '10:30' } });
    await user.click(within(dialog).getByRole('button', { name: 'Plan it' }));
    await waitFor(() => expect(taskEvents()).toHaveLength(1));
    const e = taskEvents()[0];
    expect(parseDescription(e.description).fields.locked).toBe('yes');
    expect(new Date(e.start!.dateTime!).getHours()).toBe(10);
    expect(new Date(e.start!.dateTime!).getMinutes()).toBe(30);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('Doctor')).toBeInTheDocument();
  });

  it('setting "Not before" in the editor moves a task planned right now (8-hour rule does not block your edit)', async () => {
    const user = await renderApp();
    const id = await act(() => service.saveTask({ title: 'Not yet', durationMin: 30 }));
    const before = new Date(api.event(planning(), id)!.start!.dateTime!);
    await user.click(screen.getByRole('tab', { name: /Tasks/ }));
    await user.click(screen.getByText('Not yet'));
    const dialog = screen.getByRole('dialog', { name: 'Edit task' });
    const tomorrow = addDays(startOfDay(new Date()), 1);
    const pad = (n: number) => String(n).padStart(2, '0');
    const value = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;
    fireEvent.change(within(dialog).getByLabelText('Not before (optional)'), { target: { value } });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(new Date(api.event(planning(), id)!.start!.dateTime!).getTime()).toBeGreaterThanOrEqual(tomorrow.getTime()));
    expect(new Date(api.event(planning(), id)!.start!.dateTime!).getTime()).not.toBe(before.getTime());
  });

  it('the editor validates input', async () => {
    const user = await renderApp();
    await user.click(screen.getByRole('button', { name: 'More…' }));
    const dialog = screen.getByRole('dialog', { name: 'New task' });
    expect(within(dialog).getByText('Give the task a title.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Plan it' })).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Title'), 'x');
    await user.click(within(dialog).getByRole('radio', { name: 'Fixed start' }));
    expect(within(dialog).getByText(/Pick the fixed start time/)).toBeInTheDocument();
  });

  it('marks tasks done from the list', async () => {
    const user = await renderApp();
    await act(() => service.saveTask({ title: 'Laundry', durationMin: 30 }));
    await user.click(screen.getByRole('tab', { name: /Tasks/ }));
    await user.click(screen.getByLabelText('Mark “Laundry” as done'));
    await waitFor(() => expect(taskEvents()[0].summary).toBe('✓ Laundry'));
  });

  it('deletes tasks', async () => {
    const user = await renderApp();
    await act(() => service.saveTask({ title: 'Obsolete', durationMin: 30 }));
    await user.click(screen.getByRole('tab', { name: /Tasks/ }));
    await user.click(screen.getByRole('button', { name: 'Delete “Obsolete”' }));
    await waitFor(() => expect(taskEvents()).toHaveLength(0));
  });

  it('matrix shows tasks per quadrant and moves them', async () => {
    const user = await renderApp();
    await act(() => service.saveTask({ title: 'Fire', durationMin: 30, urgent: true, important: true }));
    await act(() => service.saveTask({ title: 'Someday', durationMin: 30 }));
    await user.click(screen.getByRole('tab', { name: /Urgent × Important/ }));
    expect(within(screen.getByTestId('quadrant-urgent-important')).getByText('Fire')).toBeInTheDocument();
    expect(within(screen.getByTestId('quadrant-other')).getByText('Someday')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Move “Someday” to quadrant'), 'important');
    await waitFor(() => expect(within(screen.getByTestId('quadrant-important')).getByText('Someday')).toBeInTheDocument());
    const e = taskEvents().find((x) => x.summary === 'Someday')!;
    expect(parseDescription(e.description).fields.important).toBe('yes');
  });

  it('matrix supports drag and drop', async () => {
    const user = await renderApp();
    await act(() => service.saveTask({ title: 'Drag me', durationMin: 30 }));
    await user.click(screen.getByRole('tab', { name: /Urgent × Important/ }));
    const card = screen.getByText('Drag me').closest('li')!;
    const data: Record<string, string> = {};
    const dataTransfer = { setData: (k: string, v: string) => (data[k] = v), getData: (k: string) => data[k], effectAllowed: '' };
    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.dragOver(screen.getByTestId('quadrant-urgent'), { dataTransfer });
    fireEvent.drop(screen.getByTestId('quadrant-urgent'), { dataTransfer });
    await waitFor(() => expect(within(screen.getByTestId('quadrant-urgent')).getByText('Drag me')).toBeInTheDocument());
  });

  it('creates a routine with the routine editor', async () => {
    const user = await renderApp();
    await user.click(screen.getByRole('tab', { name: /Routines/ }));
    await user.click(screen.getByRole('button', { name: '+ New routine' }));
    const dialog = screen.getByRole('dialog', { name: 'New routine' });
    await user.type(within(dialog).getByLabelText('Name'), 'Running');
    await user.click(within(dialog).getByRole('button', { name: '45m' }));
    const per = within(dialog).getByLabelText('Sessions per week');
    await user.clear(per);
    await user.type(per, '2');
    const rest = within(dialog).getByLabelText('Min. rest days between sessions');
    await user.clear(rest);
    await user.type(rest, '1');
    expect(within(dialog).getByText(/2× per week · ≥1 rest day/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Create routine' }));
    await waitFor(() => expect(liveEvents().filter((e) => e.extendedProperties?.private?.[PROP.kind] === 'occ').length).toBeGreaterThanOrEqual(10));
    const master = liveEvents().find((e) => e.extendedProperties?.private?.[PROP.kind] === 'master')!;
    expect(master.summary).toBe('🔁 Running');
    expect(await screen.findByRole('heading', { name: '🔁 Running' })).toBeInTheDocument();
  });

  it('routine editor rejects impossible rules', async () => {
    const user = await renderApp();
    await user.click(screen.getByRole('tab', { name: /Routines/ }));
    await user.click(screen.getByRole('button', { name: '+ New routine' }));
    const dialog = screen.getByRole('dialog', { name: 'New routine' });
    await user.type(within(dialog).getByLabelText('Name'), 'Swim');
    const per = within(dialog).getByLabelText('Sessions per week');
    await user.clear(per);
    await user.type(per, '3');
    await user.click(within(dialog).getByRole('button', { name: 'Mon' }));
    expect(within(dialog).getByText('3 sessions per week need at least 3 allowed days.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Create routine' })).toBeDisabled();
  });

  it('pauses a routine from its card', async () => {
    const user = await renderApp();
    await act(() => service.saveRoutine({ title: 'Read', meta: { ...defaultRoutineMeta(new Date(), 30), repeat: 'daily' } }));
    await user.click(screen.getByRole('tab', { name: /Routines/ }));
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(liveEvents().filter((e) => e.extendedProperties?.private?.[PROP.kind] === 'occ')).toHaveLength(0));
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
  });

  it('adds a label in settings and stores it in the calendar', async () => {
    const user = await renderApp();
    await user.click(screen.getByRole('tab', { name: /Settings/ }));
    await user.type(screen.getByLabelText('New label name'), 'Deep work');
    await user.click(screen.getByRole('button', { name: 'Add label' }));
    await waitFor(() => expect(storedSettings()?.labels.some((l) => l.name === 'Deep work')).toBe(true));
    expect(screen.getByDisplayValue('Deep work')).toBeInTheDocument();
  });

  it('saves working hours', async () => {
    const user = await renderApp();
    await user.click(screen.getByRole('tab', { name: /Settings/ }));
    fireEvent.change(screen.getByLabelText('Monday start'), { target: { value: '09:00' } });
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(service.getState().settings.workingHours[1].start).toBe(540));
    expect(storedSettings()?.workingHours[1].start).toBe(540);
  });

  it('shows issues and lets you resolve a missed task', async () => {
    const user = await renderApp();
    const id = await act(() => service.saveTask({ title: 'Yesterday thing', durationMin: 30, fixedStart: addDays(new Date(), -1) }));
    await act(() => service.sync());
    const panel = screen.getByRole('region', { name: 'Needs attention' });
    expect(within(panel).getByText(/Yesterday thing/)).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(api.event(planning(), id)!.summary).toBe('✓ Yesterday thing'));
  });

  it('shows a reconnect banner when the Google session expires', async () => {
    await renderApp();
    const { AuthError } = await import('./google/calendarApi');
    api.failWith = (m) => (m === 'listEvents' ? new AuthError() : undefined);
    await act(() => service.sync().catch(() => undefined));
    expect(await screen.findByText(/Google session expired/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
  });

  it('opens a session dialog from the week view and skips it', async () => {
    const user = await renderApp();
    const now = new Date();
    await act(() => service.saveRoutine({ title: 'Stretch', meta: { ...defaultRoutineMeta(now, 15), repeat: 'daily', fixedTimes: [23 * 60 + 30] } }));
    const sessions = () => liveEvents().filter((e) => e.extendedProperties?.private?.[PROP.kind] === 'occ');
    const before = sessions().length;
    const block = (await screen.findAllByRole('button', { name: /Stretch/ })).find((b) => b.classList.contains('wk-block'))!;
    await user.click(block);
    const dialog = screen.getByRole('dialog', { name: '🔁 Stretch' });
    await user.click(within(dialog).getByRole('button', { name: 'Skip this session' }));
    await waitFor(() => expect(sessions()).toHaveLength(before - 1));
  });

  describe('week view: drag, resize & pin', () => {
    // Lay out the 7 day columns: 100px wide from x=60, grid body starts at y=300.
    // The grid shows the whole day (00:00-24:00), 46px per hour.
    const HOUR = 46;
    const mockColumns = () => {
      for (let i = 0; i < 7; i++) {
        const col = screen.getByTestId(`day-${i}`);
        col.getBoundingClientRect = () => ({ left: 60 + i * 100, right: 160 + i * 100, top: 300, bottom: 300 + 24 * HOUR, width: 100, height: 24 * HOUR, x: 60 + i * 100, y: 300, toJSON: () => ({}) }) as DOMRect;
      }
      // the "next week" drop strip right of Sunday
      screen.getByTestId('day-next').getBoundingClientRect = () => ({ left: 760, right: 778, top: 300, bottom: 300 + 24 * HOUR, width: 18, height: 24 * HOUR, x: 760, y: 300, toJSON: () => ({}) }) as DOMRect;
    };
    const yFor = (minutes: number) => 300 + (minutes / 60) * HOUR;
    /** A week in the future, so nothing is affected by "now". */
    const nextWeekMonday = () => {
      const d = startOfDay(new Date());
      const diff = (d.getDay() + 6) % 7;
      return addDays(d, 7 - diff);
    };

    async function setupWeek() {
      const user = await renderApp();
      const monday = nextWeekMonday();
      const id = await act(() => service.saveTask({ title: 'Draggable', durationMin: 60, notBefore: new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 10, 0) }));
      await user.click(screen.getByRole('button', { name: 'Next week' }));
      const block = await screen.findByRole('button', { name: /^Draggable,/ });
      mockColumns();
      return { user, id, block, monday };
    }

    it('dragging a block moves it to another day/time and pins it', async () => {
      const { id, block, monday } = await setupWeek();
      // grab the block 10 minutes below its start (Mon 10:00) ...
      fireEvent.pointerDown(block, { clientX: 100, clientY: yFor(10 * 60 + 10), button: 0, pointerId: 1 });
      // ... and drop it on Wednesday ~14:40
      fireEvent.pointerMove(block, { clientX: 310, clientY: yFor(14 * 60 + 40), pointerId: 1 });
      expect(screen.getByTestId('drag-ghost')).toHaveTextContent('14:30–15:30');
      fireEvent.pointerUp(block, { clientX: 310, clientY: yFor(14 * 60 + 40), pointerId: 1 });
      await waitFor(() => {
        const e = api.event(planning(), id)!;
        expect(new Date(e.start!.dateTime!)).toEqual(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 2, 14, 30));
      });
      expect(parseDescription(api.event(planning(), id)!.description).fields.locked).toBe('yes');
      expect(await screen.findByText(/moved to .* and pinned/)).toBeInTheDocument();
      // no editor opened by the drag
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('dropping on the strip right of Sunday moves the item to next week', async () => {
      const { id, block, monday } = await setupWeek();
      fireEvent.pointerDown(block, { clientX: 100, clientY: yFor(10 * 60 + 10), button: 0, pointerId: 1 });
      fireEvent.pointerMove(block, { clientX: 768, clientY: yFor(14 * 60 + 40), pointerId: 1 });
      expect(screen.getByTestId('drag-ghost')).toHaveTextContent('14:30–15:30');
      expect(screen.getByTestId('day-next')).toHaveClass('over');
      fireEvent.pointerUp(block, { clientX: 768, clientY: yFor(14 * 60 + 40), pointerId: 1 });
      await waitFor(() => {
        const e = api.event(planning(), id)!;
        expect(new Date(e.start!.dateTime!)).toEqual(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7, 14, 30));
      });
    });

    it('the snap picker switches dragging to 5 minute steps', async () => {
      const { user, id, block, monday } = await setupWeek();
      await user.click(screen.getByRole('radio', { name: '5m' }));
      mockColumns();
      fireEvent.pointerDown(block, { clientX: 100, clientY: yFor(10 * 60 + 10), button: 0, pointerId: 1 });
      fireEvent.pointerMove(block, { clientX: 100, clientY: yFor(14 * 60 + 47), pointerId: 1 });
      expect(screen.getByTestId('drag-ghost')).toHaveTextContent('14:35–15:35');
      fireEvent.pointerUp(block, { clientX: 100, clientY: yFor(14 * 60 + 47), pointerId: 1 });
      await waitFor(() => {
        const e = api.event(planning(), id)!;
        expect(new Date(e.start!.dateTime!)).toEqual(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 14, 35));
      });
      expect(localStorage.getItem('planner.dragSnap')).toBe('5');
      localStorage.removeItem('planner.dragSnap');
    });

    it('items outside the working hours and across midnight can still be dragged', async () => {
      const user = await renderApp();
      const monday = nextWeekMonday();
      const at = (d: number, h: number, m = 0) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + d, h, m);
      const id = await act(() => service.saveTask({ title: 'Night shift', durationMin: 90, fixedStart: at(0, 23, 30) }));
      await user.click(screen.getByRole('button', { name: 'Next week' }));
      const pieces = await screen.findAllByRole('button', { name: /^Night shift,/ });
      expect(pieces).toHaveLength(2); // Mon 23:30-24:00 and Tue 00:00-01:00
      mockColumns();
      // grab the Tuesday part (00:30 there = 60 min after the start) and drop it on Tuesday 06:30
      fireEvent.pointerDown(pieces[1], { clientX: 200, clientY: yFor(30), button: 0, pointerId: 1 });
      fireEvent.pointerMove(pieces[1], { clientX: 200, clientY: yFor(6 * 60 + 30), pointerId: 1 });
      expect(screen.getByTestId('drag-ghost')).toHaveTextContent('05:30–07:00');
      fireEvent.pointerUp(pieces[1], { clientX: 200, clientY: yFor(6 * 60 + 30), pointerId: 1 });
      await waitFor(() => expect(new Date(api.event(planning(), id)!.start!.dateTime!)).toEqual(at(1, 5, 30)));
    });

    it('a click without movement still opens the editor', async () => {
      const { user, block } = await setupWeek();
      fireEvent.pointerDown(block, { clientX: 100, clientY: yFor(10 * 60 + 10), button: 0 });
      fireEvent.pointerUp(block, { clientX: 101, clientY: yFor(10 * 60 + 10) });
      await user.click(block);
      expect(screen.getByRole('dialog', { name: 'Edit task' })).toBeInTheDocument();
    });

    it('dragging the bottom edge changes the duration', async () => {
      const { id, block } = await setupWeek();
      const handle = block.querySelector('.blk-resize')!;
      fireEvent.pointerDown(handle, { clientX: 100, clientY: yFor(11 * 60), button: 0 });
      fireEvent.pointerMove(handle, { clientX: 100, clientY: yFor(11 * 60 + 47) });
      fireEvent.pointerUp(handle, { clientX: 100, clientY: yFor(11 * 60 + 47) });
      await waitFor(() => expect(parseDescription(api.event(planning(), id)!.description).fields.duration).toBe('1h 45m'));
    });

    it('the pin button pins a planned item and unpins it again', async () => {
      const { user, id } = await setupWeek();
      await user.click(screen.getByRole('button', { name: /^Pin “Draggable”/ }));
      await waitFor(() => expect(parseDescription(api.event(planning(), id)!.description).fields.locked).toBe('yes'));
      expect(await screen.findByRole('button', { name: 'Unpin “Draggable”' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Unpin “Draggable”' }));
      await waitFor(() => expect(parseDescription(api.event(planning(), id)!.description).fields.locked).toBe('no'));
    });

    it('unscheduled items can be dragged from the all-day row into the grid', async () => {
      const user = await renderApp();
      const monday = nextWeekMonday();
      const id = await act(() => service.saveTask({ title: 'Big job', durationMin: 15 * 60, notBefore: monday }));
      await user.click(screen.getByRole('button', { name: 'Next week' }));
      const chip = await screen.findByRole('button', { name: '⚠ Big job' });
      mockColumns();
      fireEvent.pointerDown(chip, { clientX: 100, clientY: 250, button: 0 });
      fireEvent.pointerMove(chip, { clientX: 210, clientY: 260 }); // still above the grid: no target
      expect(screen.queryByTestId('drag-ghost')).not.toBeInTheDocument();
      fireEvent.pointerMove(chip, { clientX: 210, clientY: yFor(8 * 60) });
      fireEvent.pointerUp(chip, { clientX: 210, clientY: yFor(8 * 60) });
      await waitFor(() => expect(api.event(planning(), id)!.start?.dateTime).toBeDefined());
      const e = api.event(planning(), id)!;
      expect(new Date(e.start!.dateTime!)).toEqual(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 1, 8, 0));
      expect(e.summary).toBe('Big job');
    });

    it('the task editor offers pin / unpin', async () => {
      const user = await renderApp();
      const id = await act(() => service.saveTask({ title: 'Editor pin', durationMin: 30, notBefore: addDays(new Date(), 3) }));
      await user.click(screen.getByRole('tab', { name: /Tasks/ }));
      await user.click(screen.getByText('Editor pin'));
      const dialog = screen.getByRole('dialog', { name: 'Edit task' });
      await user.click(within(dialog).getByRole('button', { name: '📌 Pin at this time' }));
      await waitFor(() => expect(parseDescription(api.event(planning(), id)!.description).fields.locked).toBe('yes'));
      // the form follows: saving keeps it pinned
      expect(within(dialog).getByRole('radio', { name: 'Fixed start' })).toHaveAttribute('aria-checked', 'true');
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(parseDescription(api.event(planning(), id)!.description).fields.locked).toBe('yes');
    });
  });
});

describe('energy, day view, analytics, 24-hour times', () => {
  it('rates a task’s energy in the editor and stores it in the event', async () => {
    const user = await renderApp();
    await user.click(screen.getByRole('button', { name: 'More…' }));
    const dialog = screen.getByRole('dialog', { name: 'New task' });
    await user.type(within(dialog).getByLabelText('Title'), 'Deep work');
    await user.click(within(dialog).getByRole('button', { name: '⚡ Rate energy' }));
    const num = within(dialog).getByLabelText('Energy needed (0-100)');
    await user.clear(num);
    await user.type(num, '75');
    await user.click(within(dialog).getByRole('button', { name: 'Plan it' }));
    await waitFor(() => expect(taskEvents()).toHaveLength(1));
    expect(parseDescription(taskEvents()[0].description).fields.energy).toBe('75');
    expect(service.getState().model.tasks[0].meta.energy).toBe(75);
  });

  it('day view lists the daily energy overview', async () => {
    const user = await renderApp();
    const today = startOfDay(new Date());
    await act(() => service.saveTask({ title: 'Report', durationMin: 60, energy: 80, fixedStart: new Date(today.getTime() + 10 * 3600_000) }));
    await act(() => service.saveTask({ title: 'Emails', durationMin: 30, energy: 20, fixedStart: new Date(today.getTime() + 13 * 3600_000) }));
    await act(() => service.saveTask({ title: 'Unrated', durationMin: 30, fixedStart: new Date(today.getTime() + 15 * 3600_000) }));
    await user.click(screen.getByRole('radio', { name: 'Day' }));
    const panel = screen.getByRole('complementary', { name: 'Daily energy overview' });
    expect(panel.querySelector('.energy-total')).toHaveTextContent('100');
    expect(within(panel).getByText(/of 300 budget/)).toBeInTheDocument();
    expect(within(panel).getAllByText('Report').length).toBeGreaterThan(0);
    expect(within(panel).getByText(/Most demanding/)).toBeInTheDocument();
    expect(within(panel).getByText('(1 unrated)')).toBeInTheDocument();
    expect(within(panel).getByRole('meter')).toHaveAttribute('aria-valuenow', '100');
    // back to the week: the day header carries the total
    await user.click(screen.getByRole('radio', { name: 'Week' }));
    expect(screen.getAllByLabelText(/^Energy 100 of 300/).length).toBe(1);
  });

  it('shows the commute margin as gray bands attached to the item, not in Google Calendar', async () => {
    const user = await renderApp();
    const today = startOfDay(new Date());
    const start = new Date(today.getTime() + 19 * 3600_000);
    await act(() => service.saveTask({ title: 'Singing lesson', durationMin: 60, commuteBeforeMin: 30, commuteAfterMin: 30, fixedStart: start }));
    const ev = taskEvents()[0];
    expect(new Date(ev.start!.dateTime!)).toEqual(start);
    expect(new Date(ev.end!.dateTime!)).toEqual(new Date(start.getTime() + 3600_000));
    expect(parseDescription(ev.description).fields.commutemargin).toBe('30m before, 30m after');
    await user.click(screen.getByRole('radio', { name: 'Day' }));
    const before = screen.getByTestId('commute-before');
    const after = screen.getByTestId('commute-after');
    expect(before).toHaveAttribute('title', expect.stringContaining('Commute to “Singing lesson” · 30m (18:30–19:00)'));
    expect(after).toHaveAttribute('title', expect.stringContaining('Commute back from “Singing lesson” · 30m (20:00–20:30)'));
    const block = screen.getByRole('button', { name: /^Singing lesson, 19:00–20:00, Commute: leave 18:30/ });
    expect(block).toHaveClass('c-before', 'c-after');
    // hovering the commute highlights the item it belongs to; clicking it opens that item
    fireEvent.mouseEnter(before);
    expect(block).toHaveClass('hover');
    expect(after).toHaveClass('hover');
    await user.click(after);
    expect(await screen.findByRole('dialog', { name: 'Edit task' })).toBeInTheDocument();
    expect(screen.getByLabelText('Commute before')).toHaveValue('30m');
  });

  it('shows the analytics tab', async () => {
    const user = await renderApp();
    const today = startOfDay(new Date());
    await act(() => service.saveTask({ title: 'Report', durationMin: 90, energy: 60, labels: ['Work'], fixedStart: new Date(today.getTime() + 9 * 3600_000) }));
    await user.click(screen.getByRole('tab', { name: /Analytics/ }));
    expect(await screen.findByText('Where the time goes')).toBeInTheDocument();
    expect(screen.getAllByText('1h 30m').length).toBeGreaterThan(0);
    expect(screen.getByText('Time scheduled')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Group by'), 'priority');
    expect(screen.getByText(/Time per day by priority/)).toBeInTheDocument();
  });

  it('sets the break between two items of a label in settings (Studies defaults to 15 min)', async () => {
    const user = await renderApp();
    await user.click(screen.getByRole('tab', { name: /Settings/ }));
    const studies = screen.getByLabelText('Break between two Studies items (minutes)') as HTMLInputElement;
    expect(studies.value).toBe('15');
    expect((screen.getByLabelText('Break between two Work items (minutes)') as HTMLInputElement).value).toBe('0');
    await user.clear(studies);
    await user.type(studies, '20');
    await user.click(within(studies.closest('li')!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(storedSettings()?.labels.find((l) => l.name === 'Studies')?.breakMin).toBe(20));
  });

  it('logs + / − and "done, needs continuing" on a task and shows them in analytics', async () => {
    const user = await renderApp();
    const today = startOfDay(new Date());
    const id = await act(() => service.saveTask({ title: 'Thesis chapter', durationMin: 60, labels: ['Studies'], fixedStart: new Date(today.getTime() + 2 * 3600_000) }));
    await user.click(screen.getByRole('tab', { name: /Tasks/ }));
    await user.click(await screen.findByText('Thesis chapter', { selector: '.task-title' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit task' });
    await user.click(within(dialog).getByRole('button', { name: 'Log 10 minutes more' }));
    await waitFor(() => expect(service.getState().model.tasks[0].meta.timeLog).toEqual([10]));
    await user.click(within(dialog).getByRole('button', { name: 'Log 5 minutes less' }));
    await user.type(within(dialog).getByLabelText('Custom amount'), '25m');
    await user.click(within(dialog).getByRole('button', { name: 'Log custom amount more' }));
    await waitFor(() => expect(service.getState().model.tasks[0].meta.timeLog).toEqual([10, -5, 25]));
    expect(within(dialog).getByLabelText('Logged adjustments')).toHaveTextContent('+10m×−5m×+25m×');
    expect(within(dialog).getByText(/really spent/)).toHaveTextContent('about 1h 30m really spent');
    await user.click(within(dialog).getByRole('button', { name: 'Remove −5m' }));
    await waitFor(() => expect(service.getState().model.tasks[0].meta.timeLog).toEqual([10, 25]));
    await user.click(within(dialog).getByRole('radio', { name: '↻ Done, needs continuing' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(service.getState().model.tasks[0].meta).toMatchObject({ status: 'done', continued: true }));
    expect(parseDescription(taskEvents().find((e) => e.id === id)!.description).fields.status).toBe('done (needs continuing)');

    await user.click(screen.getByRole('tab', { name: /Analytics/ }));
    const est = await screen.findByRole('region', { name: 'Estimates' });
    expect(within(est).getByText('More than planned').parentElement).toHaveTextContent('+35m');
    expect(within(est).getByText('Needs continuing', { selector: '.st-label' }).parentElement).toHaveTextContent('1 / 1');
    expect(within(est).getByRole('table', { name: 'Estimates by label' })).toHaveTextContent('Studies');
    // time spent: planned ± logged = spent, per day and per item
    const perDay = screen.getByRole('region', { name: 'Time spent per day' });
    expect(perDay).toHaveTextContent('Thesis chapter');
    const row = within(perDay).getByText('Thesis chapter').closest('li')!;
    expect(row.querySelector('.ss-adjust')).toHaveTextContent('+ 35m');
    expect(row.querySelector('.ss-adjust')).toHaveClass('tl-more');
  });

  it('time fields use the 24-hour clock', async () => {
    const user = await renderApp();
    await user.click(screen.getByRole('tab', { name: /Settings/ }));
    const start = screen.getByLabelText('Monday start') as HTMLInputElement;
    expect(start.type).toBe('text');
    expect(start.value).toBe('08:30');
    await user.clear(start);
    await user.type(start, '1745');
    expect(start).not.toHaveAttribute('aria-invalid', 'true');
    await user.tab();
    expect(start.value).toBe('17:45');
    await user.clear(start);
    await user.type(start, '25:00');
    expect(start).toHaveAttribute('aria-invalid', 'true');
  });
});
