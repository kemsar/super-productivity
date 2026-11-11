const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

require('ts-node/register/transpile-only');

const {
  codexChatProgressFromNotification,
  codexChatTokenUsageFromNotification,
} = require(path.resolve(__dirname, 'codex-chat-progress.util.ts'));

test('reports a connected app without exposing tool arguments or results', () => {
  const progress = codexChatProgressFromNotification({
    method: 'item/started',
    params: {
      item: {
        type: 'mcpToolCall',
        server: 'codex_apps',
        tool: 'search',
        arguments: { query: 'private email subject' },
        appContext: { appName: 'Microsoft Outlook Email' },
      },
    },
  });

  assert.deepEqual(progress, {
    phase: 'source',
    source: 'Microsoft Outlook Email',
  });
  assert.doesNotMatch(JSON.stringify(progress), /private email subject/);
});

test('reports analysis and writing phases', () => {
  assert.deepEqual(
    codexChatProgressFromNotification({
      method: 'item/started',
      params: { item: { type: 'reasoning' } },
    }),
    { phase: 'analyzing' },
  );
  assert.deepEqual(
    codexChatProgressFromNotification({
      method: 'item/started',
      params: { item: { type: 'agentMessage' } },
    }),
    { phase: 'writing' },
  );
});

test('reports best-effort thread token usage and remaining context', () => {
  const usage = codexChatTokenUsageFromNotification({
    method: 'thread/tokenUsage/updated',
    params: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      tokenUsage: {
        total: { totalTokens: 48_000 },
        last: {
          totalTokens: 18_000,
          inputTokens: 15_000,
          cachedInputTokens: 4_000,
          outputTokens: 3_000,
          reasoningOutputTokens: 2_000,
        },
        modelContextWindow: 128_000,
      },
    },
  });

  assert.deepEqual(usage, {
    totalTokens: 48_000,
    contextTokens: 18_000,
    contextWindow: 128_000,
    remainingContextTokens: 110_000,
    inputTokens: 15_000,
    cachedInputTokens: 4_000,
    outputTokens: 3_000,
    reasoningTokens: 2_000,
  });
});
