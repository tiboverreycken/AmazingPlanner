/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Tests run in a fixed timezone with daylight-saving transitions so that the
// DST-sensitive scheduling code is exercised deterministically.
process.env.TZ = 'Europe/Luxembourg';

export default defineConfig({
  base: process.env.GITHUB_ACTIONS === 'true' ? '/AmazingPlanner/' : '/',
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    pool: 'forks',
    env: { TZ: 'Europe/Luxembourg' },
    testTimeout: 20000,
  },
});
