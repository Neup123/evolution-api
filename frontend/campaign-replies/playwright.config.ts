import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: ['board.spec.ts', 'api.spec.ts', 'states.spec.ts', 'rtl.spec.ts', 'keyboard.spec.ts', 'inbox-states.spec.ts', 'results.spec.ts'],
  use: { baseURL: 'http://127.0.0.1:4173', browserName: 'chromium' },
  webServer: {
    command: 'node frontend/campaign-replies/node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4173 --strictPort',
    cwd: '../..',
    url: 'http://127.0.0.1:4173/frontend/campaign-replies/',
    reuseExistingServer: false,
  },
});
