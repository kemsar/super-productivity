import { Injectable, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import { TaskService } from '../../features/tasks/task.service';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import { Task, TaskWithSubTasks } from '../../features/tasks/task.model';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import { TaskArchiveService } from '../../features/archive/task-archive.service';
import { ArchiveOperationHandler } from '../../op-log/apply/archive-operation-handler.service';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import { ProjectService } from '../../features/project/project.service';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import { TagService } from '../../features/tag/tag.service';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import { TODAY_TAG } from '../../features/tag/tag.const';
import { DateService } from '../date/date.service';
import { DataInitStateService } from '../data-init/data-init-state.service';
import { isTodayWithOffset } from '../../util/is-today.util';
import { IssueLog } from '../log';
import { LOCAL_REST_API_FEATURE_BRIDGE } from './local-rest-api-feature-bridge';
import { LOCAL_REST_API_FEATURE_ROUTES } from './local-rest-api-feature-routes';
import {
  MAX_TIME_SPENT_PER_DAY_MS,
  parseTimeSpentBody,
} from './local-rest-api-task-time';

import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import { getDeadlineAutoPlanFields } from '../../features/tasks/util/get-deadline-auto-plan-fields';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import {
  selectCurrentCycle,
  selectIsBreakTimeUp,
  selectIsInOvertime,
  selectIsLongBreak,
  selectIsRunning,
  selectIsSessionCompleted,
  selectMode,
  selectTimeRemaining,
  selectTimer,
} from '../../features/focus-mode/store/focus-mode.selectors';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../electron/shared-with-frontend/local-rest-api.model';
import { parseQuickAddText } from '../../../../electron/shared-with-frontend/quick-add-parser';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- existing fork quick-add routing
import { selectEnabledIssueProviders } from '../../features/issue/store/issue-provider.selectors';
import { NavigateToTaskService } from '../../core-ui/navigate-to-task/navigate-to-task.service';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- existing fork quick-add autocomplete
import { GitlabLocalRestApiService } from '../../features/issue/providers/gitlab/gitlab-local-rest-api.service';
import {
  createErrorResponse,
  createSuccessResponse,
  getQueryParam,
  getQueryParamAsBoolean,
} from './local-rest-api-response';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Removes only the `#<label>` tokens (whitespace-delimited) the parser
 * extracted, leaving every other overlay token (`!project`, `~date`,
 * `##milestone`, ...) untouched. Tokens are whitespace-terminated so a
 * label value never contains spaces; `##milestone` is safe because its
 * token is `##milestone`, never `#<label>`.
 */
const stripQuickAddLabelTokens = (rawTitle: string, labels: string[]): string => {
  if (!labels.length) return rawTitle;
  const tokens = new Set(labels.map((l) => '#' + l));
  return rawTitle
    .split(/\s+/)
    .filter((word) => !tokens.has(word))
    .join(' ')
    .trim();
};

import {
  SUBTASK_INHERITED_FIELDS,
  pickAllowedFields,
  WritableTaskFields,
  validateWritableFields,
  DEADLINE_FIELDS,
  DeadlineChange,
  hasOwn,
  validateDeadlineFields,
  resolveDeadlineChange,
  firstRejectedField,
} from './local-rest-api-task-fields';

/**
 * `isIgnoreShortSyntax: true` in a POST/PATCH body stores the title literally:
 * `#tag`, `+project`, `30m`, `@date` and URLs are not parsed out of it. Opt-in
 * so scripts that rely on parsing keep working; returns an error message for a
 * non-boolean value.
 */
const readIsIgnoreShortSyntax = (
  body: Record<string, unknown>,
): { ok: true; value: boolean } | { ok: false; message: string } => {
  const value = body['isIgnoreShortSyntax'];
  if (value === undefined) return { ok: true, value: false };
  return typeof value === 'boolean'
    ? { ok: true, value }
    : { ok: false, message: 'isIgnoreShortSyntax must be a boolean' };
};

/** `?include=a,b` (or repeated `include=`) asks for optional response fields. */
const isIncluded = (query: Record<string, string | string[]>, field: string): boolean => {
  const value = query['include'];
  const values = value === undefined ? [] : Array.isArray(value) ? value : [value];
  return values.some((v) => v.split(',').some((part) => part.trim() === field));
};
type TaskSource = 'active' | 'archived' | 'all';

/**
 * Upper bound for building `issueUrl` on `GET /tasks/:id?include=issueUrl`. Some providers
 * (e.g. plugin providers without a derivable link) fetch the issue over the
 * network; the link is a convenience, so a slow or offline provider must not
 * eat the renderer's whole request budget (`LOCAL_REST_API_TIMEOUT_MS`).
 */
const ISSUE_URL_TIMEOUT_MS = 3000;

const isValidTimestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && new Date(value).getTime() > 0;

const isTaskInToday = (
  task: Task,
  todayStr: string,
  startOfNextDayDiffMs: number,
): boolean => {
  if (isValidTimestamp(task.dueWithTime)) {
    return isTodayWithOffset(task.dueWithTime, todayStr, startOfNextDayDiffMs);
  }
  return task.dueDay === todayStr;
};

/** Method type for exact-match routes. */
type SimpleRouteHandler = (
  requestId: string,
  body: unknown,
  query: Record<string, string | string[]>,
) => Promise<LocalRestApiResponsePayload>;

@Injectable({
  providedIn: 'root',
})
export class LocalRestApiHandlerService {
  private readonly _taskService = inject(TaskService);
  private readonly _navigateToTaskService = inject(NavigateToTaskService);
  private readonly _taskArchiveService = inject(TaskArchiveService);
  private readonly _archiveOperationHandler = inject(ArchiveOperationHandler);
  private readonly _projectService = inject(ProjectService);
  private readonly _tagService = inject(TagService);
  private readonly _dateService = inject(DateService);
  private readonly _featureBridge = inject(LOCAL_REST_API_FEATURE_BRIDGE);
  private readonly _featureRoutes =
    inject(LOCAL_REST_API_FEATURE_ROUTES, { optional: true }) ?? [];
  private readonly _store = inject(Store);
  private readonly _gitlabRestApi = inject(GitlabLocalRestApiService);

  // Exact-match route table. New endpoints add an entry here instead of
  // another `if` branch on the router — keeps _routeRequest's cognitive
  // complexity flat as we add routes.
  private readonly _simpleRoutes: ReadonlyArray<{
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    path: string;
    handle: SimpleRouteHandler;
  }> = [
    { method: 'GET', path: '/status', handle: (rid) => this._handleGetStatus(rid) },
    { method: 'GET', path: '/focus', handle: (rid) => this._handleGetFocus(rid) },
    {
      method: 'GET',
      path: '/task-control/current',
      handle: (rid) => this._handleGetCurrentTask(rid),
    },
    {
      method: 'POST',
      path: '/task-control/stop',
      handle: (rid) => this._handleStopTask(rid),
    },
    {
      method: 'POST',
      path: '/task-control/current',
      handle: (rid, body) => this._handleSetCurrentTask(rid, body),
    },
    {
      // Quick-add overlay: jump to an existing task in the main window
      // (used when the overlay's "similar existing tasks" hint is clicked).
      method: 'POST',
      path: '/task-control/focus',
      handle: (rid, body) => this._handleFocusTask(rid, body),
    },
    {
      method: 'GET',
      path: '/tasks',
      handle: (rid, _body, q) => this._handleListTasks(rid, q),
    },
    {
      method: 'POST',
      path: '/tasks',
      handle: (rid, body) => this._handleCreateTask(rid, body),
    },
    {
      method: 'GET',
      path: '/projects',
      handle: (rid, _body, q) => this._handleListProjects(rid, q),
    },
    {
      method: 'GET',
      path: '/tags',
      handle: (rid, _body, q) => this._handleListTags(rid, q),
    },
    // Quick-add overlay's autocomplete plumbing (#19). GitLab-specific for
    // now — only provider we support with structured lookups. The overlay
    // debounces these calls; each request goes end-to-end to GitLab
    // through the corresponding provider's token.
    {
      method: 'GET',
      path: '/gitlab/provider-for-project',
      handle: (rid, _body, q) => this._gitlabRestApi.providerForProject(rid, q),
    },
    {
      method: 'GET',
      path: '/gitlab/users',
      handle: (rid, _body, q) => this._gitlabRestApi.users(rid, q),
    },
    {
      method: 'GET',
      path: '/gitlab/milestones',
      handle: (rid, _body, q) => this._gitlabRestApi.milestones(rid, q),
    },
    {
      method: 'GET',
      path: '/gitlab/labels',
      handle: (rid, _body, q) => this._gitlabRestApi.labels(rid, q),
    },
    {
      method: 'GET',
      path: '/gitlab/statuses',
      handle: (rid, _body, q) => this._gitlabRestApi.statuses(rid, q),
    },
  ];
  // The main process only knows the renderer has booted, which happens before
  // the data is loaded — answering then would serve an empty task list as if it
  // were the user's data, and let a write land on top of half-hydrated state.
  private readonly _isDataLoaded = toSignal(
    inject(DataInitStateService).isAllDataLoadedInitially$,
    { initialValue: false },
  );
  private _isInitialized = false;

  private _dispatchDeadlineChange(taskId: string, change: DeadlineChange): void {
    if (change.type === 'clearReminder') {
      this._store.dispatch(TaskSharedActions.clearDeadlineReminder({ taskId }));
      return;
    }

    if (change.type === 'remove') {
      this._store.dispatch(
        TaskSharedActions.removeDeadline({ taskId, isSkipSnack: true }),
      );
      return;
    }

    this._store.dispatch(
      TaskSharedActions.setDeadline({
        taskId,
        ...change.fields,
        ...getDeadlineAutoPlanFields(
          this._dateService,
          change.fields.deadlineDay,
          change.fields.deadlineWithTime,
        ),
        isSkipSnack: true,
      }),
    );
  }

  init(): void {
    if (this._isInitialized || !window.ea?.onLocalRestApiRequest) {
      return;
    }
    this._isInitialized = true;

    window.ea.onLocalRestApiRequest((payload) => {
      void this._handleRequest(payload);
    });
  }

  private async _handleRequest(payload: LocalRestApiRequestPayload): Promise<void> {
    let response: LocalRestApiResponsePayload;

    try {
      response = await this._routeRequest(payload);
    } catch (error) {
      response = createErrorResponse(
        payload.requestId,
        500,
        'INTERNAL_ERROR',
        error instanceof Error ? error.message : 'Unknown internal error',
      );
    }

    window.ea.sendLocalRestApiResponse(response);
  }

  private async _routeRequest(
    payload: LocalRestApiRequestPayload,
  ): Promise<LocalRestApiResponsePayload> {
    const { method, path, requestId, body, query } = payload;
    const segments = path.split('/').filter(Boolean);

    if (this._isDataLoaded() !== true) {
      return createErrorResponse(
        requestId,
        503,
        'APP_NOT_READY',
        'App data is still loading',
      );
    }

    // Simple routes — exact (method, path) → handler. Kept as a table
    // instead of a big if-else chain so adding new endpoints doesn't
    // keep pushing the router's cognitive complexity up. Prefix / regex
    // routes (`/tasks/:id/...`) still need bespoke branches below.
    const simpleRoute = this._simpleRoutes.find(
      (r) => r.method === method && r.path === path,
    );
    if (simpleRoute) {
      return simpleRoute.handle(requestId, body, query);
    }

    if (segments[0] === 'tasks' && segments[1] && segments.length >= 2) {
      return this._handleTaskRoutes(method, segments, requestId, body, query);
    }

    for (const routes of this._featureRoutes) {
      const response = await routes.handle(payload);
      if (response) {
        return response;
      }
    }
    return createErrorResponse(requestId, 404, 'NOT_FOUND', 'Route not found');
  }

  private async _handleGetStatus(
    requestId: string,
  ): Promise<LocalRestApiResponsePayload> {
    const [currentTask, allTasks] = await Promise.all([
      firstValueFrom(this._taskService.currentTask$),
      firstValueFrom(this._taskService.allTasks$),
    ]);

    return createSuccessResponse(requestId, 200, {
      currentTask,
      currentTaskId: currentTask?.id ?? null,
      taskCount: allTasks.length,
    });
  }

  private async _handleGetFocus(requestId: string): Promise<LocalRestApiResponsePayload> {
    const state = await firstValueFrom(this._store);
    const timer = selectTimer(state);
    const mode = selectMode(state);
    const cycle = selectCurrentCycle(state);
    const isRunning = selectIsRunning(state);
    const isBreakTimeUp = selectIsBreakTimeUp(state);
    const isLongBreak = selectIsLongBreak(state);
    const remainingMs = selectTimeRemaining(state);
    const isSessionDone = selectIsSessionCompleted(state);
    const isOvertime = selectIsInOvertime(state);

    return createSuccessResponse(requestId, 200, {
      mode,
      cycle,
      isSessionDone,
      timer:
        timer.purpose === null
          ? null
          : {
              purpose: timer.purpose,
              status: isRunning ? 'running' : isBreakTimeUp ? 'done' : 'paused',
              isOvertime,
              isLongBreak,
              elapsedMs: timer.elapsed,
              remainingMs,
              durationMs: timer.duration,
            },
    });
  }

  private async _handleGetCurrentTask(
    requestId: string,
  ): Promise<LocalRestApiResponsePayload> {
    const currentTask = await firstValueFrom(this._taskService.currentTask$);
    return createSuccessResponse(requestId, 200, currentTask);
  }

  private async _handleStopTask(requestId: string): Promise<LocalRestApiResponsePayload> {
    this._taskService.setCurrentId(null);
    return createSuccessResponse(requestId, 200, { currentTaskId: null });
  }

  private async _handleSetCurrentTask(
    requestId: string,
    body: unknown,
  ): Promise<LocalRestApiResponsePayload> {
    if (!isRecord(body)) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'Request body must be a JSON object with taskId',
      );
    }

    const taskId = body.taskId;

    if (taskId === null) {
      this._taskService.setCurrentId(null);
      return createSuccessResponse(requestId, 200, { currentTaskId: null });
    }

    if (typeof taskId !== 'string') {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'taskId must be a string or null',
      );
    }

    const task = await this._getTaskById(taskId);
    if (!task) {
      return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
    }

    this._taskService.setCurrentId(taskId);
    return createSuccessResponse(requestId, 200, { currentTaskId: taskId });
  }

  private async _handleFocusTask(
    requestId: string,
    body: unknown,
  ): Promise<LocalRestApiResponsePayload> {
    if (!isRecord(body) || typeof body.taskId !== 'string') {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'Request body must be a JSON object with a string taskId',
      );
    }

    const task = await this._getTaskById(body.taskId);
    if (!task) {
      return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
    }

    // Navigate the app to the task (switches work context + opens it), then
    // bring the main OS window to the foreground — the overlay is a separate
    // always-on-top window, so in-app navigation alone wouldn't be visible.
    await this._navigateToTaskService.navigate(body.taskId);
    window.ea.showOrFocus();

    return createSuccessResponse(requestId, 200, { focusedTaskId: body.taskId });
  }

  private async _handleListTasks(
    requestId: string,
    query: Record<string, string | string[]>,
  ): Promise<LocalRestApiResponsePayload> {
    const queryText = getQueryParam(query, 'query');
    const projectId = getQueryParam(query, 'projectId');
    const tagId = getQueryParam(query, 'tagId');
    const includeDone = getQueryParamAsBoolean(query, 'includeDone', false);
    const VALID_SOURCES: TaskSource[] = ['active', 'archived', 'all'];
    const rawSource = getQueryParam(query, 'source') || 'active';
    const source: TaskSource = VALID_SOURCES.includes(rawSource as TaskSource)
      ? (rawSource as TaskSource)
      : 'active';

    let tasks: Task[];

    if (source === 'archived') {
      const archive = await this._taskArchiveService.load();
      tasks = archive.ids.map((id) => archive.entities[id]).filter((t): t is Task => !!t);
    } else if (source === 'all') {
      tasks = await this._taskService.getAllTasksEverywhere();
    } else {
      // Archiving a project leaves its tasks in the store; the app hides them
      // everywhere, so "active" does too.
      const [allTasks, archivedProjects] = await Promise.all([
        firstValueFrom(this._taskService.allTasks$),
        firstValueFrom(this._projectService.archived$),
      ]);
      const archivedIds = new Set(archivedProjects.map((p) => p.id));
      tasks = allTasks.filter((t) => !t.projectId || !archivedIds.has(t.projectId));
    }

    let filtered = tasks;

    if (queryText) {
      const lowerQuery = queryText.toLowerCase();
      filtered = filtered.filter((t) => t.title.toLowerCase().includes(lowerQuery));
    }

    if (projectId) {
      filtered = filtered.filter((t) => t.projectId === projectId);
    }

    if (tagId === TODAY_TAG.id) {
      const todayStr = this._dateService.todayStr();
      const startOfNextDayDiffMs = this._dateService.getStartOfNextDayDiffMs();
      filtered = filtered.filter((t) => isTaskInToday(t, todayStr, startOfNextDayDiffMs));
    } else if (tagId) {
      filtered = filtered.filter((t) => t.tagIds.includes(tagId));
    }

    if (!includeDone) {
      filtered = filtered.filter((t) => !t.isDone);
    }

    return createSuccessResponse(requestId, 200, filtered);
  }

  private async _handleCreateTask(
    requestId: string,
    body: unknown,
  ): Promise<LocalRestApiResponsePayload> {
    if (!isRecord(body) || typeof body.title !== 'string' || !body.title.trim()) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'Task title must be a non-empty string',
      );
    }

    if ('subTaskIds' in body) {
      return createErrorResponse(
        requestId,
        400,
        'UNSUPPORTED_FIELD',
        'subTaskIds cannot be set on task creation — create the parent first, then create each child with POST /tasks using parentId',
      );
    }

    const shortSyntaxFlag = readIsIgnoreShortSyntax(body);
    if (!shortSyntaxFlag.ok) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        shortSyntaxFlag.message,
      );
    }
    const isIgnoreShortSyntax = shortSyntaxFlag.value;

    const title = body.title.trim();
    const additionalFields = pickAllowedFields(body);

    const validation = validateWritableFields(additionalFields);
    if (!validation.ok) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'One or more task fields have an invalid type',
        validation.errors,
      );
    }

    const deadlineValidationError = validateDeadlineFields(additionalFields);
    if (deadlineValidationError) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        deadlineValidationError,
      );
    }

    const deadlineFields = Object.fromEntries(
      DEADLINE_FIELDS.filter((field) => hasOwn(additionalFields, field)).map((field) => [
        field,
        additionalFields[field],
      ]),
    ) as Partial<WritableTaskFields>;
    const deadlineResolution = resolveDeadlineChange(deadlineFields);
    if (!deadlineResolution.ok) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        deadlineResolution.message,
      );
    }
    for (const field of DEADLINE_FIELDS) {
      delete additionalFields[field];
    }

    if ('parentId' in body) {
      if (typeof body.parentId !== 'string' || !body.parentId) {
        return createErrorResponse(
          requestId,
          400,
          'INVALID_INPUT',
          'parentId must be a non-empty string',
        );
      }

      const inherited = SUBTASK_INHERITED_FIELDS.find((field) => field in body);
      if (inherited) {
        return createErrorResponse(
          requestId,
          400,
          'UNSUPPORTED_FIELD',
          `${inherited} cannot be set when creating a subtask — it's inherited from the parent`,
        );
      }

      const parent = await this._getTaskById(body.parentId);
      if (!parent) {
        return createErrorResponse(
          requestId,
          404,
          'PARENT_NOT_FOUND',
          `Parent task ${body.parentId} not found`,
        );
      }

      if (parent.parentId) {
        return createErrorResponse(
          requestId,
          400,
          'INVALID_PARENT',
          'Cannot nest subtasks: parent task is itself a subtask',
        );
      }

      const subTaskId = isIgnoreShortSyntax
        ? this._featureBridge.addLiteralSubTask(body.parentId, {
            title,
            ...additionalFields,
          })
        : this._taskService.addSubTaskTo(body.parentId, {
            title,
            ...additionalFields,
          });
      if (deadlineResolution.change?.type === 'set') {
        this._dispatchDeadlineChange(subTaskId, deadlineResolution.change);
      }
      const createdSubTask = await this._getTaskById(subTaskId);
      return createSuccessResponse(requestId, 201, createdSubTask);
    }

    // The overlay (the only POST /tasks creator) has its OWN token grammar
    // (!project @user #label ##milestone ~date !!priority >status), parsed by
    // the auto-create effect / handled here. SP's short-syntax
    // (#tag/@date/+project/!deadline) overlaps and corrupts it — e.g.
    // `##milestone` spawns a stray "milestone" tag, and it double-creates
    // tags on GitLab overlay tasks. So REST creates ignore short-syntax and
    // the overlay grammar is the single source of truth. See #19.
    const parsed = parseQuickAddText(title);
    const projectId =
      typeof additionalFields.projectId === 'string'
        ? additionalFields.projectId
        : undefined;
    let finalTitle = title;
    let fields: Partial<Task> = additionalFields;
    // `#label` → SP tags, but ONLY when no GitLab auto-create provider owns
    // the project. When one does, the GitLab path turns `#label` into a
    // GitLab label (which syncs back to a tag), so we must leave the raw
    // title for its effect to re-parse. Build a NEW fields object — Task's
    // tagIds is readonly.
    if (
      !isIgnoreShortSyntax &&
      parsed.labels.length &&
      !(await this._isGitlabAutoCreateProject(projectId))
    ) {
      const tagIds = this._resolveLabelsToTagIds(
        parsed.labels,
        Array.isArray(additionalFields.tagIds) ? [...additionalFields.tagIds] : [],
      );
      fields = { ...additionalFields, tagIds };
      finalTitle = stripQuickAddLabelTokens(title, parsed.labels) || title;
    }
    const taskId = this._taskService.add(finalTitle, false, fields, false, true);
    if (deadlineResolution.change?.type === 'set') {
      this._dispatchDeadlineChange(taskId, deadlineResolution.change);
    }
    const createdTask = await this._getTaskById(taskId);

    return createSuccessResponse(requestId, 201, createdTask);
  }

  /**
   * True if an enabled GitLab provider with auto-create targets `projectId`
   * (direct `defaultProjectId` or a `treeImportMapping` entry). When true,
   * the auto-create effect owns `#label` → GitLab label, so the REST handler
   * must not also resolve labels to SP tags (would double up + strip the
   * token the effect needs). Mirrors the effect's gate for GitLab.
   */
  private async _isGitlabAutoCreateProject(
    projectId: string | undefined,
  ): Promise<boolean> {
    if (!projectId) return false;
    const providers = await firstValueFrom(
      this._store.select(selectEnabledIssueProviders),
    );
    return providers.some((p) => {
      if (p.issueProviderKey !== 'GITLAB') return false;
      const g = p as unknown as {
        token?: string | null;
        isAutoCreateIssues?: boolean;
        defaultProjectId?: string | null;
        treeImportMapping?: Record<string, { spProjectId: string }>;
      };
      if (!g.token || !g.isAutoCreateIssues) return false;
      if (g.defaultProjectId === projectId) return true;
      return g.treeImportMapping
        ? Object.values(g.treeImportMapping).some((e) => e.spProjectId === projectId)
        : false;
    });
  }

  /**
   * Resolves `#label` tokens to SP tag ids for the overlay's non-GitLab
   * fallback: reuses an existing tag (case-insensitive, never the virtual
   * TODAY_TAG) or creates one, merged into any pre-existing tagIds (deduped,
   * order preserved).
   */
  private _resolveLabelsToTagIds(labels: string[], existingTagIds: string[]): string[] {
    const existing = this._tagService.tags();
    const ids = [...existingTagIds];
    for (const label of labels) {
      const trimmed = label.trim();
      if (!trimmed) continue;
      const match = existing.find(
        (t) => t.title.toLowerCase() === trimmed.toLowerCase() && t.id !== TODAY_TAG.id,
      );
      const id = match ? match.id : this._tagService.addTag({ title: trimmed });
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  private async _handleTaskRoutes(
    method: string,
    segments: string[],
    requestId: string,
    body: unknown,
    query: Record<string, string | string[]>,
  ): Promise<LocalRestApiResponsePayload> {
    const taskId = segments[1];

    if (segments.length === 2) {
      if (method === 'GET') {
        const task = await this._getTaskById(taskId);
        // `source=active` hides a task of an archived project, as the list does.
        const isHidden =
          !!task?.projectId &&
          getQueryParam(query, 'source') === 'active' &&
          (await firstValueFrom(this._projectService.archived$)).some(
            (p) => p.id === task.projectId,
          );
        if (!task || isHidden) {
          return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
        }
        // Opt-in: some providers fetch the issue over the network to build
        // the link, and most callers (e.g. frequent status polls) don't need it.
        const issueUrl = isIncluded(query, 'issueUrl')
          ? await this._getIssueUrl(task)
          : undefined;
        return createSuccessResponse(
          requestId,
          200,
          issueUrl ? { ...task, issueUrl } : task,
        );
      }

      if (method === 'PATCH') {
        if (!isRecord(body)) {
          return createErrorResponse(
            requestId,
            400,
            'INVALID_INPUT',
            'PATCH body must be a JSON object',
          );
        }

        const patchShortSyntaxFlag = readIsIgnoreShortSyntax(body);
        if (!patchShortSyntaxFlag.ok) {
          return createErrorResponse(
            requestId,
            400,
            'INVALID_INPUT',
            patchShortSyntaxFlag.message,
          );
        }

        const rejected = firstRejectedField(body);
        if (rejected) {
          return createErrorResponse(
            requestId,
            400,
            'UNSUPPORTED_FIELD',
            `${rejected} cannot be set via PATCH — re-parenting is not supported by this API`,
          );
        }

        const changes = pickAllowedFields(body);
        const validation = validateWritableFields(changes);
        if (!validation.ok) {
          return createErrorResponse(
            requestId,
            400,
            'INVALID_INPUT',
            'One or more task fields have an invalid type',
            validation.errors,
          );
        }

        const deadlineValidationError = validateDeadlineFields(changes);
        if (deadlineValidationError) {
          return createErrorResponse(
            requestId,
            400,
            'INVALID_INPUT',
            deadlineValidationError,
          );
        }

        const task = await this._getTaskById(taskId);
        if (!task) {
          return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
        }
        // An echoed `isDone: true` (GET→PATCH round trip) would only stamp a
        // new `doneOn`: it moves the completion date and turns a won't-do task
        // into a completed one.
        if (changes.isDone === true && task.isDone) {
          delete (changes as Record<string, unknown>).isDone;
        }

        const deadlineFields = Object.fromEntries(
          DEADLINE_FIELDS.filter((field) => hasOwn(changes, field)).map((field) => [
            field,
            changes[field],
          ]),
        ) as Partial<WritableTaskFields>;
        const deadlineResolution = resolveDeadlineChange(deadlineFields, task);
        if (!deadlineResolution.ok) {
          return createErrorResponse(
            requestId,
            400,
            'INVALID_INPUT',
            deadlineResolution.message,
          );
        }
        for (const field of DEADLINE_FIELDS) {
          delete changes[field];
        }

        let isMoveOnly = false;
        if (hasOwn(changes, 'projectId')) {
          const targetProjectId = changes.projectId;
          if (typeof targetProjectId !== 'string' || !targetProjectId.trim()) {
            return createErrorResponse(
              requestId,
              400,
              'INVALID_INPUT',
              'projectId must be a non-empty string',
            );
          }
          const isProjectChange = targetProjectId !== task.projectId;
          // Echoing back the unchanged projectId is allowed on subtasks so
          // GET→PATCH round-trips don't fail; only actual changes are rejected.
          if (task.parentId && isProjectChange) {
            return createErrorResponse(
              requestId,
              400,
              'UNSUPPORTED_FIELD',
              'projectId cannot be changed directly on a subtask — move its parent task instead',
            );
          }

          if (isProjectChange) {
            // list() only contains unarchived projects, and matching by iteration
            // (not entity-map lookup) keeps prototype-property names like
            // 'constructor' from resolving to a truthy non-project.
            const targetProject = this._projectService
              .list()
              .find((project) => project.id === targetProjectId && !project.isArchived);
            if (!targetProject) {
              return createErrorResponse(
                requestId,
                404,
                'PROJECT_NOT_FOUND',
                'Destination project not found or archived',
              );
            }
            // Move it like the UI does, so a recurring task's config and other
            // instances follow (#10675). A combined update below keeps projectId,
            // now unchanged, so its change set and short syntax stay as sent.
            await this._featureBridge.moveTaskToProject(taskId, targetProjectId);
            isMoveOnly = Object.keys(changes).length === 1;
          }
        }

        if (!isMoveOnly && Object.keys(changes).length > 0) {
          // Short syntax only parses a title-only change set, so that is the
          // only shape the flag changes; everything else keeps going through
          // update() and whatever bookkeeping it does.
          const isTitleOnly =
            Object.keys(changes).length === 1 && hasOwn(changes, 'title');
          if (patchShortSyntaxFlag.value && isTitleOnly) {
            this._store.dispatch(
              TaskSharedActions.updateTask({
                task: { id: taskId, changes },
                isIgnoreShortSyntax: true,
              }),
            );
          } else {
            this._taskService.update(taskId, changes);
          }
        }
        if (deadlineResolution.change) {
          this._dispatchDeadlineChange(taskId, deadlineResolution.change);
        }
        return createSuccessResponse(requestId, 200, await this._getTaskById(taskId));
      }

      if (method === 'DELETE') {
        const task = await this._getTaskWithSubTasksById(taskId);
        if (!task) {
          return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
        }

        this._taskService.remove(task);
        return createSuccessResponse(requestId, 200, { deleted: true, id: taskId });
      }
    }

    if (segments.length === 3 && segments[2] === 'start' && method === 'POST') {
      const task = await this._getTaskById(taskId);
      if (!task) {
        return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
      }

      this._taskService.setCurrentId(taskId);
      return createSuccessResponse(requestId, 200, { currentTaskId: taskId });
    }

    if (
      segments.length === 3 &&
      segments[2] === 'time' &&
      (method === 'POST' || method === 'PUT')
    ) {
      const parsed = parseTimeSpentBody(body, this._dateService.todayStr(), method);
      if ('error' in parsed) {
        return createErrorResponse(requestId, 400, parsed.code, parsed.error);
      }
      const task = await this._getTaskById(taskId);
      if (!task) {
        return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
      }
      // A parent's time is recomputed from its subtasks, so time logged on it is lost.
      if (task.subTaskIds?.length) {
        const msg = 'Task has subtasks and its time is their sum; log time on a subtask';
        return createErrorResponse(requestId, 400, 'INVALID_INPUT', msg);
      }
      if (method === 'PUT') {
        const { date, duration } = parsed;
        const previous = task.timeSpentOnDay?.[date];
        if (duration !== (previous ?? 0) || (duration === 0 && previous !== undefined)) {
          const timeSpentOnDay = { ...task.timeSpentOnDay };
          if (duration === 0) {
            delete timeSpentOnDay[date];
          } else {
            timeSpentOnDay[date] = duration;
          }
          // Same path as the time dialog: flush tracked time, then update totals.
          this._taskService.update(taskId, { timeSpentOnDay });
        }
        return createSuccessResponse(requestId, 200, await this._getTaskById(taskId));
      }
      const dayTotal = (task.timeSpentOnDay?.[parsed.date] || 0) + parsed.duration;
      if (dayTotal > MAX_TIME_SPENT_PER_DAY_MS) {
        const msg = 'Time spent on one day cannot exceed 24h';
        return createErrorResponse(requestId, 400, 'INVALID_INPUT', msg);
      }

      this._featureBridge.addTimeSpentOnDay(task, parsed.duration, parsed.date);
      return createSuccessResponse(requestId, 200, await this._getTaskById(taskId));
    }

    if (segments.length === 3 && segments[2] === 'archive' && method === 'POST') {
      return this._handleArchiveTask(requestId, taskId);
    }

    if (segments.length === 3 && segments[2] === 'restore' && method === 'POST') {
      return this._handleRestoreTask(requestId, taskId);
    }

    return createErrorResponse(requestId, 404, 'NOT_FOUND', 'Route not found');
  }

  private async _handleArchiveTask(
    requestId: string,
    taskId: string,
  ): Promise<LocalRestApiResponsePayload> {
    const task = await this._getTaskWithSubTasksById(taskId);
    if (!task) {
      return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
    }

    await this._taskService.moveToArchive(task);
    return createSuccessResponse(requestId, 200, { id: taskId, archived: true });
  }

  private async _handleRestoreTask(
    requestId: string,
    taskId: string,
  ): Promise<LocalRestApiResponsePayload> {
    const existsInArchive = await this._taskArchiveService.hasTask(taskId);
    if (!existsInArchive) {
      return createErrorResponse(
        requestId,
        404,
        'TASK_NOT_FOUND',
        'Task not found in archive',
      );
    }

    const archivedTask = await this._taskArchiveService.getById(taskId);
    const subTasks: Task[] = [];

    if (archivedTask.subTaskIds?.length) {
      const archive = await this._taskArchiveService.load();
      for (const subTaskId of archivedTask.subTaskIds) {
        if (archive.entities[subTaskId]) {
          subTasks.push(archive.entities[subTaskId]);
        }
      }
    }

    this._taskService.restoreTask(archivedTask, subTasks);
    // The dispatch adds the task to the store; removing it from the archive
    // runs afterwards as a queued side effect. Wait for it, so a 200 means the
    // task has left the archive, the same as archive's 200 means it has
    // entered it (#9952).
    await this._archiveOperationHandler.whenLocalOperationsSettled();
    const restoredTask = await this._getTaskById(taskId);
    return createSuccessResponse(requestId, 200, restoredTask);
  }

  private async _handleListProjects(
    requestId: string,
    query: Record<string, string | string[]>,
  ): Promise<LocalRestApiResponsePayload> {
    const queryText = getQueryParam(query, 'query');

    let projects = await firstValueFrom(this._projectService.list$);

    if (queryText) {
      const lowerQuery = queryText.toLowerCase();
      projects = projects.filter((p) => p.title.toLowerCase().includes(lowerQuery));
    }

    return createSuccessResponse(requestId, 200, projects);
  }

  private async _handleListTags(
    requestId: string,
    query: Record<string, string | string[]>,
  ): Promise<LocalRestApiResponsePayload> {
    const queryText = getQueryParam(query, 'query');

    let tags = await firstValueFrom(this._tagService.tags$);

    if (queryText) {
      const lowerQuery = queryText.toLowerCase();
      tags = tags.filter((t) => t.title.toLowerCase().includes(lowerQuery));
    }

    return createSuccessResponse(requestId, 200, tags);
  }

  /**
   * Best-effort link to the task's issue for `GET /tasks/:id`. Returns
   * undefined when the task has no issue, the provider can't build a link, or
   * building it fails or times out — never turns the request into an error.
   */
  private async _getIssueUrl(task: Task): Promise<string | undefined> {
    const { issueType, issueId, issueProviderId } = task;
    if (!issueType || !issueId || !issueProviderId) {
      return undefined;
    }
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const url = await Promise.race([
        this._featureBridge.issueLink(issueType, issueId, issueProviderId),
        new Promise<undefined>((resolve) => {
          timeoutId = setTimeout(() => resolve(undefined), ISSUE_URL_TIMEOUT_MS);
        }),
      ]);
      return typeof url === 'string' && url ? url : undefined;
    } catch {
      IssueLog.warn('[LocalRestApi] issueUrl omitted: link lookup failed', {
        id: task.id,
      });
      return undefined;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // The id equality checks reject prototype-property names ('constructor',
  // 'toString', …) that entity-map lookups resolve to truthy non-tasks.
  private async _getTaskById(taskId: string): Promise<Task | undefined> {
    const task = await firstValueFrom(this._taskService.getByIdOnce$(taskId));
    return task?.id === taskId ? task : undefined;
  }

  private async _getTaskWithSubTasksById(
    taskId: string,
  ): Promise<TaskWithSubTasks | undefined> {
    const task = await firstValueFrom(this._taskService.getByIdWithSubTaskData$(taskId));
    return task?.id === taskId ? task : undefined;
  }
}
