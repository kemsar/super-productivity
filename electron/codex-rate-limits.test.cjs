const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

require('ts-node/register/transpile-only');

const { sanitizeCodexAccountUsage } = require(
  path.resolve(__dirname, 'codex-rate-limits.util.ts'),
);

test('normalizes Codex account usage windows and remaining percentages', () => {
  assert.deepEqual(
    sanitizeCodexAccountUsage({
      ordinaryUsageAllowed: true,
      rateLimits: {
        primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1000 },
        secondary: {
          usedPercent: 80,
          windowDurationMins: 10_080,
          resetsAt: 2000,
        },
        credits: { hasCredits: true, unlimited: false },
      },
    }),
    {
      ordinaryUsageAllowed: true,
      windows: [
        {
          usedPercent: 25,
          remainingPercent: 75,
          windowDurationMins: 300,
          resetsAt: 1000,
        },
        {
          usedPercent: 80,
          remainingPercent: 20,
          windowDurationMins: 10_080,
          resetsAt: 2000,
        },
      ],
      hasCredits: true,
      unlimitedCredits: false,
    },
  );
});

test('returns null when Codex does not provide a usable reset window', () => {
  assert.equal(sanitizeCodexAccountUsage({ rateLimits: null }), null);
});
