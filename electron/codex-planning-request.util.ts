import {
  CodexPlanningRequest,
  CodexPlanningFeedbackRequest,
} from './shared-with-frontend/codex-planning.model';
import { sanitizeGitlabPortfolio } from './codex-planning-portfolio-sanitize.util';
import { validateCodexReplanContext } from './codex-replan.util';

const MAX_TASKS = 500;
const MAX_DAYS = 31;
const MAX_INSTRUCTIONS_LENGTH = 2_000;
const MAX_FEEDBACK_LENGTH = 2_000;
const TASK_OWNERSHIP = new Set(['local', 'mine', 'unassigned', 'other', 'unknown']);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, maxLength: number): string =>
  typeof value === 'string' ? value.slice(0, maxLength) : '';

export const validateCodexPlanningRequest = (value: unknown): CodexPlanningRequest => {
  if (!isRecord(value)) {
    throw new Error('Invalid planning request');
  }
  if (!['day', 'week', 'month'].includes(String(value.horizon))) {
    throw new Error('Invalid planning horizon');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value.today))) {
    throw new Error('Invalid planning date');
  }
  if (!Array.isArray(value.tasks) || value.tasks.length > MAX_TASKS) {
    throw new Error(`A plan can include at most ${MAX_TASKS} tasks`);
  }
  if (!Array.isArray(value.projects) || value.projects.length > MAX_TASKS) {
    throw new Error(`A plan can include at most ${MAX_TASKS} projects`);
  }
  if (!Array.isArray(value.days) || value.days.length > MAX_DAYS) {
    throw new Error(`A plan can include at most ${MAX_DAYS} days`);
  }
  if (
    typeof value.additionalInstructions !== 'string' ||
    value.additionalInstructions.length > MAX_INSTRUCTIONS_LENGTH
  ) {
    throw new Error('Additional instructions are too long');
  }

  const request = value as unknown as CodexPlanningRequest;
  if (request.tasks.some((task) => !isRecord(task))) {
    throw new Error('Invalid planning task');
  }
  if (request.projects.some((project) => !isRecord(project))) {
    throw new Error('Invalid planning project');
  }
  if (request.days.some((day) => !isRecord(day))) {
    throw new Error('Invalid planning day');
  }
  const tasks = request.tasks.map((task) => ({
    id: text(task.id, 200),
    title: text(task.title, 500),
    projectTitle: task.projectTitle === null ? null : text(task.projectTitle, 300),
    timeEstimateMinutes: Number.isFinite(task.timeEstimateMinutes)
      ? Math.max(0, Math.round(task.timeEstimateMinutes))
      : 0,
    timeSpentMinutes: Number.isFinite(task.timeSpentMinutes)
      ? Math.max(0, Math.round(task.timeSpentMinutes))
      : 0,
    dueDay: task.dueDay === null ? null : text(task.dueDay, 10),
    dueWithTime: Number.isFinite(task.dueWithTime) ? task.dueWithTime : null,
    deadlineDay: task.deadlineDay === null ? null : text(task.deadlineDay, 10),
    deadlineWithTime: Number.isFinite(task.deadlineWithTime)
      ? task.deadlineWithTime
      : null,
    issueType: task.issueType === null ? null : text(task.issueType, 50),
    issueId: task.issueId === null ? null : text(task.issueId, 200),
    issueState: task.issueState === null ? null : text(task.issueState, 100),
    issueStatus: task.issueStatus === null ? null : text(task.issueStatus, 100),
    issuePoints: Number.isFinite(task.issuePoints) ? task.issuePoints : null,
    assigneeUsernames: Array.isArray(task.assigneeUsernames)
      ? task.assigneeUsernames.map((username) => text(username, 200)).filter(Boolean)
      : [],
    ownership: TASK_OWNERSHIP.has(task.ownership) ? task.ownership : 'unknown',
    notes: text(task.notes, 5_000),
    isOnToday: task.isOnToday === true,
    priority:
      task.priority === 1 || task.priority === 2 || task.priority === 3
        ? task.priority
        : null,
  }));
  if (tasks.some((task) => !task.id || !task.title)) {
    throw new Error('Every planning task needs an id and title');
  }

  return {
    ...(request.replan
      ? { replan: validateCodexReplanContext(request.replan, { ...request, tasks }) }
      : {}),
    mode: request.mode === 'today' ? 'today' : 'planner',
    horizon: request.horizon,
    today: request.today,
    timeZone: text(request.timeZone, 100),
    additionalInstructions: request.additionalInstructions,
    includeEmail: request.includeEmail === true,
    tasks,
    projects: request.projects
      .map((project) => ({
        id: text(project.id, 200),
        title: text(project.title, 300),
        createsGitlabIssue: project.createsGitlabIssue === true,
      }))
      .filter((project) => project.id && project.title),
    days: request.days.map((day) => ({
      date: text(day.date, 10),
      availableMinutes: Number.isFinite(day.availableMinutes)
        ? Math.max(0, Math.round(day.availableMinutes as number))
        : null,
      plannedMinutes: Number.isFinite(day.plannedMinutes)
        ? Math.max(0, Math.round(day.plannedMinutes))
        : 0,
      scheduledItems: Array.isArray(day.scheduledItems)
        ? day.scheduledItems.slice(0, 100).map((item) => ({
            title: text(item.title, 300),
            start: Number.isFinite(item.start) ? item.start : 0,
            end: Number.isFinite(item.end) ? item.end : 0,
            source: ['task', 'calendar', 'repeat'].includes(item.source)
              ? item.source
              : 'task',
          }))
        : [],
    })),
    gitlabPortfolio: sanitizeGitlabPortfolio(request.gitlabPortfolio),
  };
};

export const validateCodexPlanningFeedbackRequest = (
  value: unknown,
): CodexPlanningFeedbackRequest => {
  if (!isRecord(value)) {
    throw new Error('Invalid planning feedback');
  }
  const sessionId = text(value.sessionId, 200);
  if (!sessionId) {
    throw new Error('Invalid planning session');
  }
  if (typeof value.feedback !== 'string' || value.feedback.length > MAX_FEEDBACK_LENGTH) {
    throw new Error('Planning feedback is too long');
  }
  const feedback = value.feedback.trim();
  if (!feedback) {
    throw new Error('Enter feedback before updating the plan');
  }
  return { sessionId, feedback };
};
