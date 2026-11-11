import {
  CODEX_REPLAN_BATCH_SIZE,
  CodexPlanningProposal,
  CodexPlanningRequest,
  CodexReplanContext,
} from './shared-with-frontend/codex-planning.model';

const isDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export const validateCodexReplanContext = (
  value: unknown,
  request: Pick<CodexPlanningRequest, 'today' | 'tasks' | 'days'>,
): CodexReplanContext | undefined => {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') throw new Error('Invalid replan context');
  const context = value as CodexReplanContext;
  const taskIds = new Set(request.tasks.map((task) => task.id));
  if (
    typeof context.requestId !== 'string' ||
    !context.requestId ||
    context.requestId.length > 200 ||
    !Array.isArray(context.taskIds) ||
    !context.taskIds.length ||
    context.taskIds.length > CODEX_REPLAN_BATCH_SIZE ||
    context.taskIds.some((id) => !taskIds.has(id)) ||
    new Set(context.taskIds).size !== context.taskIds.length ||
    !isDay(context.earliestDay) ||
    context.earliestDay < request.today ||
    !request.days.some((day) => day.date === context.earliestDay) ||
    !Array.isArray(context.stagedPlans) ||
    context.stagedPlans.length > 500 ||
    context.stagedPlans.some(
      (plan) =>
        !plan || !taskIds.has(plan.taskId) || (plan.day !== null && !isDay(plan.day)),
    )
  )
    throw new Error('Invalid replan context');
  return {
    requestId: context.requestId,
    taskIds: [...context.taskIds],
    earliestDay: context.earliestDay,
    stagedPlans: context.stagedPlans.map(({ taskId, day }) => ({ taskId, day })),
  };
};

export const buildCodexReplanInstruction = (context: CodexReplanContext): string =>
  [
    'This is an unfinished-task rescheduling review. The rest of the workspace is context, not a request to change it.',
    `Propose a planned day on or after ${context.earliestDay}, or explicitly unschedule, for ONLY these local task IDs:`,
    JSON.stringify(context.taskIds),
    'Return one suggestion per target when evidence permits; otherwise explain the gap in warnings. Set scheduledStart to null.',
    'Weigh remaining effort (estimate minus tracked time), existing and pending work, priorities, deadlines, dependencies, fixed calendar commitments, realistic daily capacity and recovery/buffer time. Do not fill every available minute or assume weekends are working days. If capacity or estimates are missing, state your assumptions. A past planned date alone does not make a task urgent.',
    'Keep existing commitments fixed. Do not move other tasks to make room, change deadlines, titles, notes, estimates or repeating rules, create work, complete tasks or delete anything. For deferral without a date use only taskUpdates.scheduleAction=unschedule, with all other fields null or keep. Set taskDeletions and suggestedTasks to empty arrays.',
    'These user choices are staged but not yet applied:',
    JSON.stringify(context.stagedPlans),
    'Account for their workload as reservations; their original planned dates are superseded for this review. Never replace these choices.',
    'Give each suggestion a short, concrete reason explaining why it fits alongside the existing/pending work, including deadline or capacity tradeoffs. Keep summary to five calm lines; no Mermaid or large schedule tables. Report truncated or unavailable context as a limitation. Never mutate external systems or store unaccepted suggestions in memory.',
  ].join('\n');

export const restrictCodexReplanProposal = (
  proposal: CodexPlanningProposal,
  context: CodexReplanContext,
): CodexPlanningProposal => {
  const targets = new Set(context.taskIds);
  const recommendations = proposal.recommendations.filter(
    (item) =>
      targets.has(item.taskId) &&
      isDay(item.scheduledDay) &&
      item.scheduledDay >= context.earliestDay &&
      item.scheduledStart === null,
  );
  const scheduled = new Set(recommendations.map((item) => item.taskId));
  const taskUpdates = proposal.taskUpdates
    .filter(
      (item) =>
        targets.has(item.taskId) &&
        !scheduled.has(item.taskId) &&
        item.scheduleAction === 'unschedule',
    )
    .map((item) => ({
      ...item,
      title: null,
      notes: null,
      timeEstimateMinutes: null,
      deadlineDay: null,
      todayMembership: 'keep' as const,
    }));
  const missing = targets.size - recommendations.length - taskUpdates.length;
  return {
    ...proposal,
    recommendations,
    taskUpdates,
    taskDeletions: [],
    suggestedTasks: [],
    warnings: [
      ...proposal.warnings,
      ...(missing > 0
        ? [
            'Some tasks have no usable suggestion. Choose their new plans yourself; existing choices remain unchanged.',
          ]
        : []),
    ],
  };
};
