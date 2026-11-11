import { posix, resolve } from 'node:path';
import {
  CodexAgentRunState,
  CodexAgentWorkerState,
} from './shared-with-frontend/codex-planning.model';

const active = (worker: CodexAgentWorkerState): boolean =>
  ['preparing', 'running'].includes(worker.status);

/** All delegation is owned by SP's primary coordinator, never hidden child runs. */
export const managedAgentCodexArgs = (): string[] => [
  '-c',
  'features.multi_agent=false',
  '-c',
  'features.multi_agent_v2=false',
];

export const normalizeAgentFileScopes = (value: unknown): string[] => {
  if (!Array.isArray(value) || !value.length) return ['*'];
  const scopes = value.map((scope: unknown) =>
    typeof scope === 'string' ? scope.trim().replace(/\\/g, '/') : '*',
  );
  if (
    scopes.some(
      (scope) =>
        !scope ||
        scope.startsWith('/') ||
        scope.includes('..') ||
        /[:*?\[\]{}]/.test(scope),
    )
  )
    return ['*'];
  const normalized = scopes.map((scope) => posix.normalize(scope).replace(/\/+$/, ''));
  return normalized.includes('.') ? ['*'] : [...new Set(normalized)].slice(0, 40);
};

export const agentScopesOverlap = (left: string[], right: string[]): boolean =>
  left.some((a) =>
    right.some((b) => {
      const x = a.replace(/\/+$/, '');
      const y = b.replace(/\/+$/, '');
      return (
        x === '*' ||
        y === '*' ||
        x === y ||
        x.startsWith(`${y}/`) ||
        y.startsWith(`${x}/`)
      );
    }),
  );

export const assertAgentIssuesUnowned = (
  issues: ReadonlyArray<{ taskId: string; issueId: string }>,
  runs: ReadonlyArray<CodexAgentRunState>,
  exceptRunId?: string,
): void => {
  for (const run of runs) {
    if (run.id === exceptRunId || run.status === 'cancelled') continue;
    if (
      run.workers.some((worker) =>
        issues.some(
          (issue) =>
            issue.taskId === worker.taskId ||
            issue.issueId.toLowerCase() === worker.issueId.toLowerCase(),
        ),
      )
    ) {
      throw new Error(
        `This task already belongs to coordinating run "${run.title}". Review or cancel that run before starting another.`,
      );
    }
  }
};

export const getAgentLaunchCandidates = (
  run: CodexAgentRunState,
  runs: ReadonlyArray<CodexAgentRunState>,
  limit: number,
): CodexAgentWorkerState[] => {
  const running = runs.flatMap((candidate) => candidate.workers.filter(active));
  const reviewed = new Set(run.coordinator?.reviewedWorkerIds ?? []);
  const selected: CodexAgentWorkerState[] = [];
  for (const worker of run.workers) {
    if (selected.length >= limit || worker.status !== 'queued') continue;
    if (
      !worker.dependsOn.every((issueId) =>
        run.workers.some(
          (dependency) =>
            dependency.issueId === issueId &&
            dependency.status === 'needs_review' &&
            reviewed.has(dependency.id),
        ),
      )
    )
      continue;
    if (
      [...running, ...selected].some(
        (other) =>
          resolve(other.repositoryPath) === resolve(worker.repositoryPath) &&
          agentScopesOverlap(
            normalizeAgentFileScopes(other.fileScopes),
            normalizeAgentFileScopes(worker.fileScopes),
          ),
      )
    )
      continue;
    selected.push(worker);
  }
  return selected;
};

export interface AgentCoordinationDecision {
  summary: string;
  launchWorkerIds: string[];
  reviewedWorkerIds: string[];
  pauseReason: string | null;
}

export const sanitizeAgentCoordinationDecision = (
  value: unknown,
  readyIds: string[],
  completedIds: string[],
): AgentCoordinationDecision => {
  if (!value || typeof value !== 'object')
    throw new Error('Coordinator returned no decision.');
  const result = value as Record<string, unknown>;
  const ids = (field: string, allowed: string[]): string[] => {
    const list = result[field];
    if (
      !Array.isArray(list) ||
      list.some((id: unknown) => typeof id !== 'string' || !allowed.includes(id))
    ) {
      throw new Error(
        `Coordinator returned invalid ${field}. No additional workers were launched.`,
      );
    }
    return [...new Set(list)] as string[];
  };
  const reviewedWorkerIds = ids('reviewedWorkerIds', completedIds);
  if (completedIds.some((id) => !reviewedWorkerIds.includes(id))) {
    throw new Error(
      'Coordinator must review every returned worker result before continuing.',
    );
  }
  const pauseReason =
    typeof result.pauseReason === 'string'
      ? result.pauseReason.trim().slice(0, 2000) || null
      : null;
  const launchWorkerIds = ids('launchWorkerIds', readyIds);
  if (pauseReason && launchWorkerIds.length)
    throw new Error('A paused coordinator cannot launch workers.');
  if (readyIds.length && !launchWorkerIds.length && !pauseReason) {
    throw new Error(
      'Coordinator must authorize ready work or explain why the run is paused.',
    );
  }
  if (typeof result.summary !== 'string' || !result.summary.trim())
    throw new Error('Coordinator returned no summary.');
  return {
    summary: result.summary.slice(0, 10000),
    launchWorkerIds,
    reviewedWorkerIds,
    pauseReason,
  };
};

export const agentCoordinationSchema = (): Record<string, unknown> => ({
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'launchWorkerIds', 'reviewedWorkerIds', 'pauseReason'],
  properties: {
    summary: { type: 'string' },
    launchWorkerIds: { type: 'array', items: { type: 'string' } },
    reviewedWorkerIds: { type: 'array', items: { type: 'string' } },
    pauseReason: { type: ['string', 'null'] },
  },
});

export const readAgentThreadId = (events: string): string | null => {
  for (const line of events.split('\n')) {
    try {
      const event = JSON.parse(line) as { type?: string; thread_id?: string };
      if (
        event.type === 'thread.started' &&
        typeof event.thread_id === 'string' &&
        /^[a-zA-Z0-9_-]{1,200}$/.test(event.thread_id)
      )
        return event.thread_id;
    } catch {
      /* Non-JSON progress is not a session identifier. */
    }
  }
  return null;
};
