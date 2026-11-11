import {
  CodexAccountUsage,
  CodexAccountUsageWindow,
} from './shared-with-frontend/codex-planning.model';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toWindow = (value: unknown): CodexAccountUsageWindow | null => {
  if (!isRecord(value)) {
    return null;
  }
  const usedPercent = Number(value.usedPercent);
  const windowDurationMins = Number(value.windowDurationMins);
  const resetsAt = Number(value.resetsAt);
  if (
    !Number.isFinite(usedPercent) ||
    !Number.isFinite(windowDurationMins) ||
    !Number.isFinite(resetsAt) ||
    windowDurationMins <= 0 ||
    resetsAt <= 0
  ) {
    return null;
  }
  const clampedUsed = Math.min(100, Math.max(0, usedPercent));
  return {
    usedPercent: clampedUsed,
    remainingPercent: 100 - clampedUsed,
    windowDurationMins,
    resetsAt,
  };
};

export const sanitizeCodexAccountUsage = (value: unknown): CodexAccountUsage | null => {
  if (!isRecord(value)) {
    return null;
  }
  const legacyLimits = isRecord(value.rateLimits) ? value.rateLimits : null;
  const limitsById = isRecord(value.rateLimitsByLimitId)
    ? Object.values(value.rateLimitsByLimitId).find(isRecord)
    : null;
  const limits = legacyLimits ?? limitsById ?? null;
  if (!limits) {
    return null;
  }
  const windows = [toWindow(limits.primary), toWindow(limits.secondary)]
    .filter((window): window is CodexAccountUsageWindow => window !== null)
    .sort((a, b) => a.windowDurationMins - b.windowDurationMins);
  const credits = isRecord(limits.credits) ? limits.credits : {};
  if (!windows.length) {
    return null;
  }
  return {
    ordinaryUsageAllowed: value.ordinaryUsageAllowed !== false,
    windows,
    hasCredits: credits.hasCredits === true,
    unlimitedCredits: credits.unlimited === true,
  };
};
