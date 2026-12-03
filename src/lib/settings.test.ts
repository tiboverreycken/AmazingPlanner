import { colorForLabels, defaultSettings, findLabel, parseSettingsFromDescription, sanitizeSettings, serializeSettingsToDescription } from './settings';

describe('settings', () => {
  it('defaults: 08:30-23:00 every day, 15 min slots, 35 day horizon', () => {
    const s = defaultSettings();
    expect(s.workingHours).toHaveLength(7);
    expect(s.workingHours.every((h) => h.enabled && h.start === 510 && h.end === 1380)).toBe(true);
    expect(s.slotMinutes).toBe(15);
    expect(s.horizonDays).toBeGreaterThanOrEqual(28);
    expect(s.labels.map((l) => l.name)).toEqual(['Work', 'Studies', 'Personal', 'Break', 'Health', 'Errand']);
    expect(s.freezeMinutes).toBe(8 * 60);
  });

  it('migrates v1 settings to the 8-hour freeze window', () => {
    expect(sanitizeSettings({ v: 1, freezeMinutes: 0 }).freezeMinutes).toBe(480);
    expect(sanitizeSettings({ freezeMinutes: 30 }).freezeMinutes).toBe(480);
    expect(sanitizeSettings({ v: 1, freezeMinutes: 600 }).freezeMinutes).toBe(600);
    // v2 keeps whatever you chose
    expect(sanitizeSettings({ v: 2, freezeMinutes: 0 }).freezeMinutes).toBe(0);
    expect(sanitizeSettings({ v: 2, freezeMinutes: 120 }).v).toBe(2);
  });

  it('round trips through the calendar description and keeps user text', () => {
    const s = { ...defaultSettings(), bufferMinutes: 10, busyCalendarIds: ['primary@x'] };
    const desc = serializeSettingsToDescription(s, 'My planning calendar');
    expect(desc.startsWith('My planning calendar')).toBe(true);
    const back = parseSettingsFromDescription(desc);
    expect(back.found).toBe(true);
    expect(back.settings).toEqual(s);
    expect(back.userText).toBe('My planning calendar');
  });

  it('falls back to defaults on missing or corrupt data', () => {
    expect(parseSettingsFromDescription(undefined).found).toBe(false);
    const r = parseSettingsFromDescription('hello [planner-settings]{not json');
    expect(r.found).toBe(false);
    expect(r.settings).toEqual(defaultSettings());
    expect(r.userText).toBe('hello');
  });

  it('sanitizes bad values', () => {
    const s = sanitizeSettings({
      slotMinutes: 7,
      bufferMinutes: -5,
      horizonDays: 9999,
      workingHours: [{ enabled: true, start: 1200, end: 600 }, 1, 2, 3, 4, 5, 6],
      labels: [{ name: 'A,B', colorId: '99' }, { name: 'a b' }, { name: '' }, null],
      weekStartsOn: 3,
    });
    expect(s.slotMinutes).toBe(15);
    expect(s.bufferMinutes).toBe(0);
    expect(s.horizonDays).toBe(180);
    expect(s.workingHours[0]).toEqual({ enabled: true, start: 600, end: 1200 });
    expect(s.workingHours[1]).toEqual(defaultSettings().workingHours[1]);
    expect(s.labels).toHaveLength(1);
    expect(s.labels[0].name).toBe('A B');
    expect(s.labels[0].colorId).toBe('8');
    expect(s.weekStartsOn).toBe(1);
  });

  it('label lookup and colours', () => {
    const s = defaultSettings();
    expect(findLabel(s, 'work')?.name).toBe('Work');
    expect(colorForLabels(s, ['unknown', 'Health'])).toBe('10');
    expect(colorForLabels(s, [])).toBeUndefined();
  });
});
