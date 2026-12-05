import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// jsdom suites on a loaded 4-vCPU runner run 2-3x slower than on a workstation, so vitest's 5 s test and
// Testing Library's 1 s async-util defaults fail healthy tests (#3782). CI gets a generous finite budget; local runs keep the fast default for hangs.
const ciBudget = process.env.CI ? { testTimeout: 30_000, hookTimeout: 30_000, setupFiles: ['src/test/ciAsyncTimeout.ts'] } : {};

export default defineConfig({
  plugins: [react()],
  test: { include: ['src/**/*.test.{ts,tsx}', 'bench/**/*.test.ts'], ...ciBudget },
});
