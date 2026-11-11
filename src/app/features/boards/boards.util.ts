import {
  BoardPanelCfg,
  BoardPanelCfgIssueState,
  BoardPanelCfgScheduledState,
  BoardPanelCfgTaskDoneState,
  BoardPanelCfgTaskTypeFilter,
  BoardSortField,
  BoardCfg,
} from './boards.model';
import { TaskCopy, TaskPriority } from '../tasks/task.model';
import { dateStrToUtcDate } from '../../util/date-str-to-utc-date';
import { TODAY_TAG } from '../tag/tag.const';
import {
  TASK_DATE_RULES,
  TaskCriteria,
  TaskCriteriaCtx,
  TaskDateRule,
} from '../tasks/task-criteria/task-criteria.model';
import {
  addDaysToDbDateStr,
  matchesTaskCriteria,
  TaskSortKey,
} from '../tasks/task-criteria/task-criteria';
import { DEFAULT_BOARD_CFG, DEFAULT_PANEL_CFG } from './boards.const';
import { T } from '../../t.const';

const VALID_SORT_FIELDS: ReadonlySet<BoardSortField> = new Set([
  'dueDate',
  'created',
  'title',
  'timeEstimate',
]);

// Absent `projectIds` (legacy data that hasn't been sanitized yet) means
// "All Projects", same as an array containing the "" sentinel.
export const isAllProjects = (projectIds: string[] | undefined): boolean =>
  !projectIds || projectIds.includes('');

export const firstSpecificProjectId = (
  projectIds: string[] | undefined,
): string | undefined => projectIds?.find((id) => id !== '');

/**
 * Normalizes a panel cfg for persistence and hydration:
 * - Migrates legacy `sortByDue` → `sortBy`/`sortDir`.
 * - Coerces `null` values (from Formly) on optional string-union fields to absent.
 * - Drops unknown `sortBy` values (e.g. from a newer client synced down).
 * - Drops empty rule strings (`dueState`, `sortKey`, …), but keeps unknown
 *   ones: a newer client's value must survive this client's next
 *   `updateBoard`, which replaces `panels`.
 * Idempotent.
 */
export const sanitizePanelCfg = (panel: BoardPanelCfg): BoardPanelCfg => {
  const out: BoardPanelCfg = { ...panel };

  // Migrate legacy `projectId` → `projectIds`.
  // Preference given to legacy `projectId` if present (even if `projectIds`
  // exists as [""] from overlaying DEFAULT_PANEL_CFG during migration).
  // NOTE: This preference is deliberate to ensure we don't lose the user's
  // choice if they had a specific project selected in an older version.
  const legacyPanel = out as BoardPanelCfg & { projectId?: string };
  if (legacyPanel.projectId !== undefined) {
    if (
      out.projectIds === undefined ||
      (Array.isArray(out.projectIds) &&
        out.projectIds.length === 1 &&
        out.projectIds[0] === '')
    ) {
      out.projectIds = [legacyPanel.projectId || ''];
    }
    delete legacyPanel.projectId;
  }

  // Ensure `projectIds` is always an array (e.g. if loaded from older client
  // that didn't run this migration yet).
  if (!Array.isArray(out.projectIds)) {
    out.projectIds = [''];
  }

  // Canonicalize any `projectIds` containing "" back to [""] (All Projects).
  // This is lossy: if "" (All Projects) co-occurs with specific IDs, the specific IDs
  // are dropped in favor of "All Projects".
  if (isAllProjects(out.projectIds)) {
    out.projectIds = [''];
  }

  if (out.sortByDue === 'asc' || out.sortByDue === 'desc') {
    out.sortBy = 'dueDate';
    out.sortDir = out.sortByDue;
  }
  delete (out as Partial<BoardPanelCfg>).sortByDue;

  // Drop `sortBy` if null/undefined OR unknown value — prevents buildComparator
  // from getting an unhandled field and returning undefined at runtime.
  if (out.sortBy == null || !VALID_SORT_FIELDS.has(out.sortBy)) {
    delete (out as Partial<BoardPanelCfg>).sortBy;
  }
  if (out.sortDir == null) {
    delete (out as Partial<BoardPanelCfg>).sortDir;
  }
  if (out.includedTagsMatch == null) {
    delete (out as Partial<BoardPanelCfg>).includedTagsMatch;
  }
  if (out.excludedTagsMatch == null) {
    delete (out as Partial<BoardPanelCfg>).excludedTagsMatch;
  }
  for (const field of OPTIONAL_STRING_FIELDS) {
    if (typeof out[field] !== 'string' || out[field] === '') {
      delete (out as Partial<BoardPanelCfg>)[field];
    }
  }
  if (typeof out.isUntagged !== 'boolean') {
    delete (out as Partial<BoardPanelCfg>).isUntagged;
  }
  if (
    out.issueState === BoardPanelCfgIssueState.All ||
    (out.issueState !== undefined &&
      !Object.values(BoardPanelCfgIssueState).includes(out.issueState))
  )
    delete out.issueState;
  const issueStatuses = _cleanIssueStatuses(out.issueStatuses);
  if (issueStatuses) out.issueStatuses = issueStatuses;
  else delete out.issueStatuses;

  return out;
};

/** Keep only non-empty strings; return `undefined` when nothing remains. */
const _cleanIssueStatuses = (raw: unknown): string[] | undefined => {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const cleaned = raw.filter((s): s is string => typeof s === 'string' && s.length > 0);
  return cleaned.length ? cleaned : undefined;
};

/**
 * Normalize a task's due moment to a comparable millisecond timestamp, or null
 * if undated. Timezone-safe: uses `dateStrToUtcDate` for YYYY-MM-DD strings,
 * matching task.selectors.ts.
 */
const getDueTs = (task: TaskCopy): number | null => {
  if (task.dueWithTime) return task.dueWithTime;
  if (task.dueDay) {
    return dateStrToUtcDate(task.dueDay).getTime();
  }
  return null;
};

const NO_OP_COMPARATOR = (): number => 0;

/**
 * Rewrite a task's tagIds so it will match the given panel's include/exclude
 * filter after a cross-panel drop. Pure function — never mutates inputs.
 *
 * Semantics (matches the panel-filter rules):
 * - Included tags:
 *   - Default ('all'): append every required tag (caller de-dupes if needed).
 *   - 'any': append the FIRST required tag only when the task has none of them.
 * - Excluded tags:
 *   - Default ('any'): strip ALL excluded tags the task carries.
 *   - 'all': strip only the FIRST excluded tag when the task has ALL excluded
 *     tags (breaks the AND-exclude condition without over-removing).
 *
 * TODAY_TAG is virtual: membership derives from dueDay/dueWithTime and it must
 * never be written to `task.tagIds` (ARCHITECTURE-DECISIONS #2), so the result
 * never contains it. Only the INCLUDE side ignores it — dropping it from the
 * EXCLUDE side would let an AND-exclude fire here that `doesTaskMatchPanel` can
 * never hit (it only ever sees real tags), stripping a real user tag to satisfy
 * a filter that was already inert.
 *
 * Duplicates are not de-duplicated here; callers that care should pass the
 * result through `unique()`.
 */
export const rewriteTagIdsForPanel = (
  currentTagIds: readonly string[],
  panelCfg: Pick<
    BoardPanelCfg,
    'includedTagIds' | 'includedTagsMatch' | 'excludedTagIds' | 'excludedTagsMatch'
  >,
): string[] => {
  const includedTagIds = panelCfg.includedTagIds?.filter((id) => id !== TODAY_TAG.id);
  // Also heals a legacy TODAY_TAG that an older build wrote into the task.
  let next: string[] = currentTagIds.filter((id) => id !== TODAY_TAG.id);

  if (includedTagIds?.length) {
    if (panelCfg.includedTagsMatch === 'any') {
      const hasAny = includedTagIds.some((id) => next.includes(id));
      if (!hasAny) {
        next = next.concat(includedTagIds[0]);
      }
    } else {
      next = next.concat(includedTagIds);
    }
  }

  if (panelCfg.excludedTagIds?.length) {
    if (panelCfg.excludedTagsMatch === 'all') {
      const hasAll = panelCfg.excludedTagIds.every((id) => next.includes(id));
      if (hasAll) {
        const firstExcluded = panelCfg.excludedTagIds[0];
        next = next.filter((id) => id !== firstExcluded);
      }
    } else {
      const excluded = panelCfg.excludedTagIds;
      next = next.filter((id) => !excluded.includes(id));
    }
  }

  return next;
};

/**
 * Pure membership predicate: does `task` belong in a panel/column with the
 * given criteria? Companion to `rewriteTagIdsForPanel` (which rewrites a task's
 * tags TO match) — the two encode the same tag rules and must stay in sync.
 *
 * `isInBacklog` is supplied by the caller because backlog membership derives
 * from project state, not from the task itself. It is only consulted when
 * `panelCfg.backlogState` requests backlog filtering.
 */
/**
 * Match a task against a panel's linked-issue filters (state + custom
 * status). Reads the snapshots persisted on the task (`issueState` /
 * `issueStatus`) rather than the live issue, so it stays synchronous and
 * offline. A task with no linked-issue snapshot never matches an active
 * Open/Closed or status filter.
 */
export const doesTaskMatchIssueFilters = (
  task: Readonly<TaskCopy>,
  panelCfg: Pick<BoardPanelCfg, 'issueState' | 'issueStatuses'>,
): boolean => {
  if (
    panelCfg.issueState === BoardPanelCfgIssueState.Open ||
    panelCfg.issueState === BoardPanelCfgIssueState.Closed
  ) {
    // Only tasks linked to an issue carry a state.
    const isIssueTask = !!task.issueId || task.issueState !== undefined;
    if (!isIssueTask) {
      return false;
    }
    // GitLab reports state as both "open" (REST) and "opened" (GraphQL), and
    // both spellings can end up stored in the snapshot — only "closed" is
    // meaningful, so treat everything else as open. Fall back to the task's
    // done state when no snapshot has synced yet (import maps
    // `isDone = state === 'closed'`).
    const isClosed =
      task.issueState !== undefined ? task.issueState === 'closed' : !!task.isDone;
    const wantClosed = panelCfg.issueState === BoardPanelCfgIssueState.Closed;
    if (isClosed !== wantClosed) {
      return false;
    }
  }
  if (
    panelCfg.issueStatuses?.length &&
    !(task.issueStatus && panelCfg.issueStatuses.includes(task.issueStatus))
  ) {
    return false;
  }
  return true;
};

export const doesTaskMatchPanel = (
  task: Readonly<TaskCopy>,
  panelCfg: Pick<
    BoardPanelCfg,
    | 'includedTagIds'
    | 'includedTagsMatch'
    | 'excludedTagIds'
    | 'excludedTagsMatch'
    | 'isParentTasksOnly'
    | 'taskDoneState'
    | 'projectIds'
    | 'scheduledState'
    | 'backlogState'
    | 'issueState'
    | 'issueStatuses'
  >,
  isInBacklog: (task: Readonly<TaskCopy>) => boolean,
): boolean => {
  const taskTagIds = task.tagIds ?? [];

  if (panelCfg.includedTagIds?.length) {
    const matches =
      panelCfg.includedTagsMatch === 'any'
        ? panelCfg.includedTagIds.some((tagId) => taskTagIds.includes(tagId))
        : panelCfg.includedTagIds.every((tagId) => taskTagIds.includes(tagId));
    if (!matches) return false;
  }

  if (panelCfg.excludedTagIds?.length) {
    const hit =
      panelCfg.excludedTagsMatch === 'all'
        ? panelCfg.excludedTagIds.every((tagId) => taskTagIds.includes(tagId))
        : panelCfg.excludedTagIds.some((tagId) => taskTagIds.includes(tagId));
    if (hit) return false;
  }

  if (panelCfg.isParentTasksOnly && task.parentId) {
    return false;
  }

  if (panelCfg.taskDoneState === BoardPanelCfgTaskDoneState.Done && !task.isDone) {
    return false;
  }
  if (panelCfg.taskDoneState === BoardPanelCfgTaskDoneState.UnDone && task.isDone) {
    return false;
  }

  if (
    panelCfg.projectIds &&
    panelCfg.projectIds.length > 0 &&
    !isAllProjects(panelCfg.projectIds) &&
    !panelCfg.projectIds.includes(task.projectId)
  ) {
    return false;
  }

  if (
    panelCfg.scheduledState === BoardPanelCfgScheduledState.Scheduled &&
    !(task.dueWithTime || task.dueDay)
  ) {
    return false;
  }
  if (
    panelCfg.scheduledState === BoardPanelCfgScheduledState.NotScheduled &&
    (task.dueWithTime || task.dueDay)
  ) {
    return false;
  }

  if (
    panelCfg.backlogState === BoardPanelCfgTaskTypeFilter.OnlyBacklog &&
    !isInBacklog(task)
  ) {
    return false;
  }
  if (
    panelCfg.backlogState === BoardPanelCfgTaskTypeFilter.NoBacklog &&
    isInBacklog(task)
  ) {
    return false;
  }

  if (!doesTaskMatchIssueFilters(task, panelCfg)) {
    return false;
  }

  return true;
};

/**
 * Returns an ascending comparator for the given field. Callers multiply by -1
 * for descending. Returns a no-op comparator for unknown fields, so an invalid
 * persisted `sortBy` degrades to manual order instead of crashing the panel.
 */
export const buildComparator = (
  field: BoardSortField,
): ((a: TaskCopy, b: TaskCopy) => number) => {
  switch (field) {
    case 'title':
      return (a, b) => (a.title || '').localeCompare(b.title || '');
    case 'created':
      return (a, b) => (a.created || 0) - (b.created || 0);
    case 'timeEstimate':
      return (a, b) => (a.timeEstimate || 0) - (b.timeEstimate || 0);
    case 'dueDate':
      return (a, b) => {
        // Fast path: both have only dueDay (string) → lex compare (YYYY-MM-DD
        // is fixed-width, so < / > work and are faster than localeCompare).
        if (!a.dueWithTime && !b.dueWithTime && a.dueDay && b.dueDay) {
          return a.dueDay < b.dueDay ? -1 : a.dueDay > b.dueDay ? 1 : 0;
        }
        const aTs = getDueTs(a);
        const bTs = getDueTs(b);
        if (aTs === null && bTs === null) return 0;
        // Nulls last in ascending order — caller reverses for descending.
        if (aTs === null) return 1;
        if (bTs === null) return -1;
        return aTs - bTs;
      };
    default:
      return NO_OP_COMPARATOR;
  }
};

const SORT_BY_TO_KEY: Record<BoardSortField, TaskSortKey> = {
  dueDate: 'plannedDate',
  created: 'created',
  title: 'title',
  timeEstimate: 'estimate',
};

// Sort keys the persisted `sortBy` (a closed union on released clients) can't
// hold; they go into `sortKey` instead.
const NEW_SORT_KEYS: ReadonlySet<string> = new Set<TaskSortKey>([
  'deadline',
  'timeSpent',
  'priority',
  'tag',
]);

// Optional string fields Formly writes `null` into; unknown strings are kept,
// so a newer client's value survives this client's next `updateBoard`, which
// replaces `panels`.
const OPTIONAL_STRING_FIELDS = [
  'dueState',
  'deadlineState',
  'estimateRule',
  'timeSpentRule',
  'priorityRule',
  'sortKey',
] as const;

/**
 * The board editor's model of a stored board: defaults filled in (legacy data
 * may lack fields) and the panel's sort as one `sortKey`. Everything else is
 * the stored board spread, so unknown keys and values (from a newer client)
 * survive an untouched save: `normalizeBoardForSave(toEditorModel(board))`.
 */
export const toEditorModel = (board: BoardCfg): BoardCfg => ({
  ...DEFAULT_BOARD_CFG,
  ...board,
  panels: (board.panels ?? []).map((panel) =>
    withoutStaleRules({
      ...DEFAULT_PANEL_CFG,
      ...panel,
      // `normalizeBoardForSave` stores this key as `sortBy` or `sortKey`, so it
      // must hold the sort of `sortBy` too. An unknown `sortKey` is kept.
      sortKey: getPanelSortKey(panel) ?? panel.sortKey,
    }),
  ),
});

/**
 * Whether the panel's "without tags" rule applies. Released clients don't know
 * `isUntagged` and their board form can add required tags to such a panel
 * (this client never stores both). The tags win: the released client shows
 * the tagged tasks, and "untagged" plus required tags would match nothing.
 */
export const isPanelUntagged = (
  panel: Pick<BoardPanelCfg, 'isUntagged' | 'includedTagIds'>,
): boolean => panel.isUntagged === true && !panel.includedTagIds?.length;

/**
 * Whether the panel's planned-date rule is stale: released clients don't know
 * `dueState` and their board form can set "not scheduled" next to it (this
 * client stores "scheduled" with a date rule). Their later edit wins, as they
 * show it. ("All" next to a date rule is left alone: it doesn't contradict
 * the rule, the date rule keeps applying here and a save stores "scheduled".)
 */
export const hasStaleDueState = (
  panel: Pick<BoardPanelCfg, 'dueState' | 'scheduledState'>,
): boolean =>
  panel.scheduledState === BoardPanelCfgScheduledState.NotScheduled &&
  isScheduledDateRule(parseDateRule(panel.dueState));

/**
 * The panel without the rules a released client's edit made stale (see
 * `isPanelUntagged`, `hasStaleDueState`), keeping that edit.
 */
const withoutStaleRules = (panel: BoardPanelCfg): BoardPanelCfg => {
  const isStaleUntagged = panel.isUntagged === true && !isPanelUntagged(panel);
  const isStaleDue = hasStaleDueState(panel);
  if (!isStaleUntagged && !isStaleDue) {
    return panel;
  }
  const out = { ...panel };
  if (isStaleUntagged) delete out.isUntagged;
  if (isStaleDue) delete out.dueState;
  return out;
};

/**
 * Turns the board editor's model into what is stored: the form's sort select
 * becomes `sortBy`/`sortKey`, an untagged column drops its (hidden) tag lists,
 * a date rule implies "scheduled", and Formly's nulls are dropped, so no op
 * carries them to released clients.
 */
export const normalizeBoardForSave = (board: BoardCfg): BoardCfg =>
  withDueStateImpliesScheduled({
    ...board,
    panels: board.panels.map((panel) => {
      let out = withoutStaleRules(
        withPanelSortKey(panel, panel.sortKey as TaskSortKey | null | undefined),
      );
      if (out.isUntagged) {
        out = { ...out, includedTagIds: [], excludedTagIds: [] };
        delete out.includedTagsMatch;
        delete out.excludedTagsMatch;
      } else {
        delete out.isUntagged;
      }
      return sanitizePanelCfg(out);
    }),
  });

/**
 * A due rule implies "scheduled". The form hides the scheduled-state field
 * while a due rule is set, so this stores the matching value: released clients
 * that don't know `dueState` then still show only scheduled tasks there.
 */
export const withDueStateImpliesScheduled = (board: BoardCfg): BoardCfg => ({
  ...board,
  panels: board.panels.map((panel) =>
    isScheduledDateRule(parseDateRule(panel.dueState)) &&
    panel.scheduledState !== BoardPanelCfgScheduledState.Scheduled
      ? { ...panel, scheduledState: BoardPanelCfgScheduledState.Scheduled }
      : panel,
  ),
});

const parseDateRule = (value: string | undefined): TaskDateRule | undefined =>
  value && (TASK_DATE_RULES as readonly string[]).includes(value)
    ? (value as TaskDateRule)
    : undefined;

const isScheduledDateRule = (rule: TaskDateRule | undefined): boolean =>
  !!rule && rule !== 'none';

/** `none` or a minimum in ms, stored as a string. Unknown values mean "any". */
const parseAmountRule = (value: string | undefined): 'none' | number | undefined => {
  if (value === 'none') return 'none';
  const ms = value ? Number(value) : NaN;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
};

const parsePriorityRule = (
  value: string | undefined,
): 'none' | TaskPriority | undefined =>
  value === 'none'
    ? 'none'
    : value === '1' || value === '2' || value === '3'
      ? (Number(value) as TaskPriority)
      : undefined;

/**
 * A board panel's filters as task criteria. Unknown values (written by a newer
 * client) are left out, so they mean "any". A planned-date rule implies
 * "scheduled", so the scheduled state is only used without one.
 */
export const panelToCriteria = (panel: BoardPanelCfg): TaskCriteria => {
  const plannedDate = hasStaleDueState(panel) ? undefined : parseDateRule(panel.dueState);
  const criteria: TaskCriteria = {
    includedTagIds: panel.includedTagIds,
    includedTagsMatch: panel.includedTagsMatch === 'any' ? 'any' : 'all',
    excludedTagIds: panel.excludedTagIds,
    excludedTagsMatch: panel.excludedTagsMatch === 'all' ? 'all' : 'any',
  };
  if (isPanelUntagged(panel)) criteria.isUntagged = true;
  // An empty list means all projects, as it always has (and on released
  // clients); only a list of ids restricts.
  const projectIds = isAllProjects(panel.projectIds)
    ? []
    : (panel.projectIds ?? []).filter((id) => id !== '');
  if (projectIds.length) {
    criteria.projectIds = projectIds;
  }
  if (panel.taskDoneState === BoardPanelCfgTaskDoneState.Done) criteria.done = 'done';
  if (panel.taskDoneState === BoardPanelCfgTaskDoneState.UnDone) {
    criteria.done = 'undone';
  }
  if (panel.isParentTasksOnly) criteria.isParentOnly = true;
  if (plannedDate) {
    criteria.plannedDate = plannedDate;
  } else if (panel.scheduledState === BoardPanelCfgScheduledState.Scheduled) {
    criteria.scheduled = 'scheduled';
  } else if (panel.scheduledState === BoardPanelCfgScheduledState.NotScheduled) {
    criteria.scheduled = 'unscheduled';
  }
  if (panel.backlogState === BoardPanelCfgTaskTypeFilter.OnlyBacklog) {
    criteria.backlog = 'only';
  }
  if (panel.backlogState === BoardPanelCfgTaskTypeFilter.NoBacklog) {
    criteria.backlog = 'exclude';
  }
  const deadline = parseDateRule(panel.deadlineState);
  if (deadline) criteria.deadline = deadline;
  const estimate = parseAmountRule(panel.estimateRule);
  if (estimate !== undefined) criteria.estimate = estimate;
  const timeSpent = parseAmountRule(panel.timeSpentRule);
  if (timeSpent !== undefined) criteria.timeSpent = timeSpent;
  const priority = parsePriorityRule(panel.priorityRule);
  if (priority !== undefined) criteria.priority = priority;
  return criteria;
};

export type ViewLayout = 'list' | 'board';

/** A view's mode: a list for one column (or less), a board for several. */
export const getViewLayout = (board: Pick<BoardCfg, 'cols'>): ViewLayout =>
  board.cols > 1 ? 'board' : 'list';

const isBoardColCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 2;

/**
 * What switching a view to `layout` changes, for one `updateBoard`: a list is
 * `cols: 1` and remembers the board's column count in `boardCols`, so the
 * board comes back with it (the Eisenhower Matrix stays 2×2). `boardCols` is
 * left out unless it is a valid count (never `undefined` in an op), and is
 * never removed: while a board it is stale and unread. Nothing when the view
 * already has that mode.
 */
export const getLayoutChanges = (
  board: Pick<BoardCfg, 'cols' | 'panels' | 'boardCols'>,
  layout: ViewLayout,
): Partial<BoardCfg> => {
  if (getViewLayout(board) === layout) {
    return {};
  }
  if (layout === 'list') {
    return isBoardColCount(board.cols) ? { cols: 1, boardCols: board.cols } : { cols: 1 };
  }
  return {
    cols: isBoardColCount(board.boardCols)
      ? board.boardCols
      : Math.max(2, board.panels.length),
  };
};

/**
 * A view's or section's title as shown. Default views store translation keys;
 * a title that happens to name a group of keys ("PM", "G") resolves to an
 * object there and stays as typed, as does an empty one (`instant` throws).
 */
export const translateViewTitle = (
  title: string,
  instant: (key: string) => unknown,
): string => {
  if (!title) return title;
  const text = instant(title);
  return typeof text === 'string' ? text : title;
};

/** A view's icon: a list for one column, a board for several (its layout). */
export const getViewIcon = (board: Pick<BoardCfg, 'cols'>): string =>
  board.cols > 1 ? 'view_kanban' : 'view_list';

/** The List/Board switch of a view: the mode it goes to, with its icon and label. */
export interface ViewLayoutSwitch {
  layout: ViewLayout;
  icon: string;
  label: string;
}

/**
 * What the List/Board switch offers on a view (the title bar's button, or the
 * item in the view's menu on phones): the other mode.
 */
export const getViewLayoutSwitch = (board: Pick<BoardCfg, 'cols'>): ViewLayoutSwitch =>
  getViewLayout(board) === 'list'
    ? { layout: 'board', icon: 'view_kanban', label: T.F.BOARDS.V.SHOW_AS_BOARD }
    : { layout: 'list', icon: 'view_list', label: T.F.BOARDS.V.SHOW_AS_LIST };

/** The tasks a panel's rules match, in the order given (no sort). */
export const matchPanelTasks = (
  tasks: readonly TaskCopy[],
  criteria: TaskCriteria,
  ctx: TaskCriteriaCtx,
  panel?: Pick<BoardPanelCfg, 'issueState' | 'issueStatuses'>,
): TaskCopy[] =>
  tasks.filter(
    (task) =>
      matchesTaskCriteria(task, criteria, ctx) &&
      (!panel || doesTaskMatchIssueFilters(task, panel)),
  );

/**
 * Done tasks follow a panel's open ones and stay put (cards and rows alike),
 * unless the column only shows done tasks anyway.
 */
export const isPanelDoneSplit = (panel: Pick<BoardPanelCfg, 'taskDoneState'>): boolean =>
  panel.taskDoneState !== BoardPanelCfgTaskDoneState.Done;

/**
 * The list layout's top-level rows among a panel's matching tasks: a task,
 * unless its parent matches too (then it shows under the parent). An open
 * subtask of a done parent stays a row of its own among the open rows instead
 * of hiding among the done ones.
 */
export const getPanelRowIds = (
  tasks: readonly TaskCopy[],
  isDoneSplit: boolean,
): string[] => {
  const matchingById = new Map(tasks.map((task) => [task.id, task]));
  return tasks
    .filter((task) => {
      const parent = task.parentId && matchingById.get(task.parentId);
      return !parent || (isDoneSplit && parent.isDone && !task.isDone);
    })
    .map((task) => task.id);
};

export interface PanelItems {
  /** What the panel shows first (the open items; a done column's done ones). */
  main: TaskCopy[];
  /** The done ones after them (`isPanelDoneSplit`). */
  done: TaskCopy[];
}

/**
 * What a panel shows of its matching tasks, in its order: every task as a
 * card, or the list layout's top-level rows (`getPanelRowIds`), done ones
 * apart after them.
 */
export const getPanelItems = (
  tasks: readonly TaskCopy[],
  panel: Pick<BoardPanelCfg, 'taskDoneState'>,
  isListLayout: boolean,
): PanelItems => {
  const isDoneSplit = isPanelDoneSplit(panel);
  const rowIds = isListLayout ? new Set(getPanelRowIds(tasks, isDoneSplit)) : undefined;
  const items: PanelItems = { main: [], done: [] };
  for (const task of tasks) {
    if (!rowIds || rowIds.has(task.id)) {
      (isDoneSplit && task.isDone ? items.done : items.main).push(task);
    }
  }
  return items;
};

/**
 * The number a panel's header shows: its main items, cards or rows (nested
 * subtasks and the done group not counted). Shared with the view editor's
 * live count.
 */
export const getPanelHeaderCount = (
  tasks: readonly TaskCopy[],
  panel: Pick<BoardPanelCfg, 'taskDoneState'>,
  isListLayout: boolean,
): number => getPanelItems(tasks, panel, isListLayout).main.length;

/**
 * Column fields for task criteria: the counterpart of `panelToCriteria` for the
 * rules a column can hold. A column can't say "matches nothing" (`isNoMatch`):
 * callers check for it first.
 */
export const criteriaToPanelFields = (criteria: TaskCriteria): Partial<BoardPanelCfg> => {
  const fields: Partial<BoardPanelCfg> = {};
  if (criteria.includedTagIds?.length) {
    fields.includedTagIds = criteria.includedTagIds;
    fields.includedTagsMatch = criteria.includedTagsMatch ?? 'all';
  }
  if (criteria.excludedTagIds?.length) {
    fields.excludedTagIds = criteria.excludedTagIds;
    fields.excludedTagsMatch = criteria.excludedTagsMatch ?? 'any';
  }
  if (criteria.isUntagged) fields.isUntagged = true;
  if (criteria.projectIds?.length) fields.projectIds = criteria.projectIds;
  if (criteria.plannedDate === 'none') {
    fields.scheduledState = BoardPanelCfgScheduledState.NotScheduled;
  } else if (criteria.plannedDate) {
    fields.dueState = criteria.plannedDate;
  }
  if (criteria.deadline) fields.deadlineState = criteria.deadline;
  if (criteria.estimate !== undefined) fields.estimateRule = String(criteria.estimate);
  if (criteria.timeSpent !== undefined) fields.timeSpentRule = String(criteria.timeSpent);
  if (criteria.priority !== undefined) fields.priorityRule = String(criteria.priority);
  return fields;
};

/**
 * The panel's sort key, or undefined for manual order. `sortBy` wins, so a
 * sort a released client picks later (it only knows `sortBy`) takes effect;
 * `sortKey` holds the keys `sortBy` can't.
 */
export const getPanelSortKey = (
  panel: Pick<BoardPanelCfg, 'sortBy' | 'sortKey'>,
): TaskSortKey | undefined => {
  if (panel.sortBy && panel.sortBy in SORT_BY_TO_KEY) {
    return SORT_BY_TO_KEY[panel.sortBy];
  }
  return panel.sortKey && NEW_SORT_KEYS.has(panel.sortKey)
    ? (panel.sortKey as TaskSortKey)
    : undefined;
};

/**
 * Stores a sort key: in `sortBy` when it can hold it (released clients keep
 * sorting), else in `sortKey`, deleting the other field. Gap: a released
 * client clearing the sort can't clear a `sortKey`.
 */
export const withPanelSortKey = (
  panel: BoardPanelCfg,
  key: TaskSortKey | null | undefined,
): BoardPanelCfg => {
  const out: BoardPanelCfg = { ...panel };
  delete out.sortBy;
  delete out.sortKey;
  const sortBy = (Object.keys(SORT_BY_TO_KEY) as BoardSortField[]).find(
    (field) => SORT_BY_TO_KEY[field] === key,
  );
  if (sortBy) {
    out.sortBy = sortBy;
  } else if (key) {
    // A key this client doesn't know (from a newer one) is kept as is.
    out.sortKey = key;
  }
  return out;
};

/**
 * The calendar date to schedule a task for so that it lands on the logical
 * `day`. Scheduling keeps a timed task's time of day; if that time is before
 * the start of day (01:00 with a 04:00 start), it belongs to the previous
 * logical day, so the calendar date is the day after.
 */
export const getCalendarDateForDueDay = (
  task: Pick<TaskCopy, 'dueWithTime'>,
  day: string,
  startOfNextDayDiffMs: number,
): string => {
  if (!task.dueWithTime || startOfNextDayDiffMs <= 0) {
    return day;
  }
  const msIntoDay = task.dueWithTime - new Date(task.dueWithTime).setHours(0, 0, 0, 0);
  return msIntoDay < startOfNextDayDiffMs ? addDaysToDbDateStr(day, 1) : day;
};
