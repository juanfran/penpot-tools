import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

// Screenshot baselines depend on the host's fonts (text falls back to system
// fonts), so they are made and checked only inside the pinned Playwright
// image: `pnpm test:screenshots` at the root sets CONVERTER_SCREENSHOTS=1.
const screenshots = process.env['CONVERTER_SCREENSHOTS'] === '1';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: ['src/intengration/**'],
        },
      },
      ...(screenshots
        ? [
            {
              test: {
                name: 'integration',
                include: ['src/intengration/**/*.test.ts'],
                browser: {
                  enabled: true,
                  provider: playwright(),
                  headless: true,
                  screenshotFailures: false,
                  instances: [{ browser: 'chromium' }],
                },
              },
            },
          ]
        : []),
    ],
  },
});
