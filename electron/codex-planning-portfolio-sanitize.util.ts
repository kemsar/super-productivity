import {
  CodexPlanningRequest,
  CodexPlanningTaskOwnership,
} from './shared-with-frontend/codex-planning.model';

const MAX_PORTFOLIO_ITEMS = 500;
const MAX_EPICS = 100;
const TASK_OWNERSHIP = new Set(['local', 'mine', 'unassigned', 'other', 'unknown']);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, maxLength: number): string =>
  typeof value === 'string' ? value.slice(0, maxLength) : '';

export const sanitizeGitlabPortfolio = (
  value: CodexPlanningRequest['gitlabPortfolio'] | undefined,
): CodexPlanningRequest['gitlabPortfolio'] => {
  const portfolio: Record<string, unknown> = isRecord(value) ? value : {};
  const workItems = Array.isArray(portfolio.workItems)
    ? portfolio.workItems
        .filter(isRecord)
        .slice(0, MAX_PORTFOLIO_ITEMS)
        .map((item) => ({
          ref: text(item.ref, 300),
          title: text(item.title, 500),
          description: text(item.description, 2_000),
          projectPath: text(item.projectPath, 500),
          url: text(item.url, 2_000),
          workItemType: text(item.workItemType, 100) || 'Issue',
          state: text(item.state, 100),
          status: item.status === null ? null : text(item.status, 100),
          labels: Array.isArray(item.labels)
            ? item.labels
                .map((label) => text(label, 200))
                .filter(Boolean)
                .slice(0, 100)
            : [],
          milestone: isRecord(item.milestone)
            ? {
                title: text(item.milestone.title, 300),
                description: text(item.milestone.description, 1_000),
                startDay:
                  item.milestone.startDay === null
                    ? null
                    : text(item.milestone.startDay, 10),
                dueDay:
                  item.milestone.dueDay === null ? null : text(item.milestone.dueDay, 10),
                state: text(item.milestone.state, 100),
              }
            : null,
          createdAt: text(item.createdAt, 100),
          updatedAt: text(item.updatedAt, 100),
          lastActivityAt: text(item.lastActivityAt, 100),
          dueDay: item.dueDay === null ? null : text(item.dueDay, 10),
          weight: Number.isFinite(item.weight) ? Number(item.weight) : null,
          timeEstimateMinutes: Number.isFinite(item.timeEstimateMinutes)
            ? Math.max(0, Math.round(Number(item.timeEstimateMinutes)))
            : 0,
          timeSpentMinutes: Number.isFinite(item.timeSpentMinutes)
            ? Math.max(0, Math.round(Number(item.timeSpentMinutes)))
            : 0,
          assigneeUsernames: Array.isArray(item.assigneeUsernames)
            ? item.assigneeUsernames
                .map((username) => text(username, 200))
                .filter(Boolean)
                .slice(0, 100)
            : [],
          ownership: TASK_OWNERSHIP.has(String(item.ownership))
            ? (item.ownership as CodexPlanningTaskOwnership)
            : 'unknown',
          importedTaskId:
            item.importedTaskId === null ? null : text(item.importedTaskId, 200),
          relationships: Array.isArray(item.relationships)
            ? item.relationships
                .filter(isRecord)
                .slice(0, 50)
                .map((relationship) => ({
                  targetRef: text(relationship.targetRef, 300),
                  targetTitle: text(relationship.targetTitle, 500),
                  type: ['relates_to', 'blocks', 'is_blocked_by'].includes(
                    String(relationship.type),
                  )
                    ? (relationship.type as 'relates_to' | 'blocks' | 'is_blocked_by')
                    : 'relates_to',
                  state: text(relationship.state, 100),
                }))
            : [],
        }))
        .filter((item) => item.ref && item.title)
    : [];
  const epics = Array.isArray(portfolio.epics)
    ? portfolio.epics
        .filter(isRecord)
        .slice(0, MAX_EPICS)
        .map((epic) => ({
          ref: text(epic.ref, 300),
          title: text(epic.title, 500),
          description: text(epic.description, 2_000),
          url: text(epic.url, 2_000),
          state: text(epic.state, 100),
          labels: Array.isArray(epic.labels)
            ? epic.labels
                .map((label) => text(label, 200))
                .filter(Boolean)
                .slice(0, 100)
            : [],
          startDay: epic.startDay === null ? null : text(epic.startDay, 10),
          dueDay: epic.dueDay === null ? null : text(epic.dueDay, 10),
          createdAt: text(epic.createdAt, 100),
          updatedAt: text(epic.updatedAt, 100),
        }))
        .filter((epic) => epic.ref && epic.title)
    : [];
  return {
    refreshedAt: text(portfolio.refreshedAt, 100),
    workItems,
    epics,
    warnings: Array.isArray(portfolio.warnings)
      ? portfolio.warnings
          .map((warning) => text(warning, 600))
          .filter(Boolean)
          .slice(0, 50)
      : [],
  };
};
