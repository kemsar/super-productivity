import {
  CodexChatProgressUpdate,
  CodexChatTokenUsage,
} from './shared-with-frontend/codex-planning.model';

interface CodexNotification {
  method: string;
  params?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const safeLabel = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const label = value.trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').slice(0, 80);
  return label || undefined;
};

const tokenCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;

export const codexChatTokenUsageFromNotification = (
  notification: CodexNotification,
): CodexChatTokenUsage | null => {
  if (
    notification.method !== 'thread/tokenUsage/updated' ||
    !isRecord(notification.params) ||
    !isRecord(notification.params.tokenUsage)
  ) {
    return null;
  }
  const total = isRecord(notification.params.tokenUsage.total)
    ? notification.params.tokenUsage.total
    : {};
  const last = isRecord(notification.params.tokenUsage.last)
    ? notification.params.tokenUsage.last
    : {};
  const contextTokens = tokenCount(last.totalTokens);
  const rawContextWindow = notification.params.tokenUsage.modelContextWindow;
  const contextWindow =
    typeof rawContextWindow === 'number' && Number.isFinite(rawContextWindow)
      ? Math.max(0, rawContextWindow)
      : null;
  return {
    totalTokens: tokenCount(total.totalTokens),
    contextTokens,
    contextWindow,
    remainingContextTokens:
      contextWindow === null ? null : Math.max(0, contextWindow - contextTokens),
    inputTokens: tokenCount(last.inputTokens),
    cachedInputTokens: tokenCount(last.cachedInputTokens),
    outputTokens: tokenCount(last.outputTokens),
    reasoningTokens: tokenCount(last.reasoningOutputTokens),
  };
};

export const codexChatProgressFromNotification = (
  notification: CodexNotification,
): CodexChatProgressUpdate | null => {
  if (!isRecord(notification.params)) return null;
  const item = isRecord(notification.params.item) ? notification.params.item : null;
  if (notification.method === 'item/started' && item) {
    if (item.type === 'mcpToolCall') {
      const appContext = isRecord(item.appContext) ? item.appContext : null;
      return {
        phase: 'source',
        source:
          safeLabel(appContext?.appName) ?? safeLabel(item.server) ?? 'connected source',
      };
    }
    if (item.type === 'dynamicToolCall') {
      return {
        phase: 'source',
        source: safeLabel(item.namespace) ?? 'connected source',
      };
    }
    if (item.type === 'reasoning') return { phase: 'analyzing' };
    if (item.type === 'agentMessage') return { phase: 'writing' };
  }
  if (notification.method === 'turn/plan/updated') return { phase: 'analyzing' };
  return null;
};
