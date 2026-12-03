export const config = {
  clientId: (import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '').trim(),
  calendarName: (import.meta.env.VITE_PLANNING_CALENDAR_NAME ?? 'Planning').trim() || 'Planning',
};

export const hasClientId = () => /\.apps\.googleusercontent\.com$/.test(config.clientId) && !config.clientId.startsWith('1234567890-');
