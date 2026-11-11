import { inject, Injectable } from '@angular/core';
import { IS_ELECTRON_TOKEN } from '../../../app.constants';
import { DateService } from '../../../core/date/date.service';
import { getDbDateStr, isValidDBDateStr } from '../../../util/get-db-date-str';
import { CodexPlanningService } from '../../planner/codex-planning/codex-planning.service';
import {
  CODEX_REPLAN_BATCH_SIZE,
  CodexChatProgressUpdate,
} from '../../../../../electron/shared-with-frontend/codex-planning.model';
import { TaskReplanChoice, TaskReplanDialogData } from './task-replan.service';

export interface TaskReplanSuggestion {
  day: string | null;
  reason: string;
}
export interface TaskReplanAdvice {
  suggestions: ReadonlyMap<string, TaskReplanSuggestion>;
  summary: string;
  warnings: string[];
}

@Injectable({ providedIn: 'root' })
export class TaskReplanCodexService {
  private readonly _desktop = inject(IS_ELECTRON_TOKEN);
  private readonly _planning = inject(CodexPlanningService);
  private readonly _date = inject(DateService);

  async suggest(
    data: TaskReplanDialogData,
    choices: ReadonlyMap<string, TaskReplanChoice>,
    signal: AbortSignal,
    onProgress: (progress: CodexChatProgressUpdate) => void,
  ): Promise<TaskReplanAdvice> {
    if (!this._desktop) throw new Error('Codex suggestions require the desktop app.');
    const targets = data.tasks
      .filter((task) => !choices.has(task.id))
      .slice(0, CODEX_REPLAN_BATCH_SIZE);
    const request = await this._planning.buildRequest('week', '', false, 'today', [
      ...targets.map((task) => task.id),
      ...choices.keys(),
    ]);
    signal.throwIfAborted();
    const snapshotIds = new Set(request.tasks.map((task) => task.id));
    const taskIds = targets.map((task) => task.id).filter((id) => snapshotIds.has(id));
    if (!taskIds.length)
      throw new Error('These tasks changed. Close and reopen the review.');
    const earliestDay =
      data.scope === 'finish'
        ? getDbDateStr(this._date.getLogicalTomorrowMs())
        : this._date.todayStr();
    const requestId = crypto.randomUUID();
    const api = window.ea.codexPlanning;
    const unsubscribe = api.onChatProgress?.(onProgress);
    const cancel = (): void => {
      void api.cancel(requestId).catch(() => undefined);
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      signal.throwIfAborted();
      const result = await api.createPlan({
        ...request,
        replan: {
          requestId,
          taskIds,
          earliestDay,
          stagedPlans: [...choices.values()]
            .filter(({ task }) => snapshotIds.has(task.id))
            .map(({ task, day }) => ({ taskId: task.id, day })),
        },
      });
      signal.throwIfAborted();
      const suggestions = new Map<string, TaskReplanSuggestion>();
      const allowed = new Set(taskIds);
      const lastDay = request.days[request.days.length - 1]?.date ?? earliestDay;
      for (const item of result.proposal.recommendations) {
        if (
          allowed.has(item.taskId) &&
          isValidDBDateStr(item.scheduledDay) &&
          item.scheduledDay >= earliestDay &&
          item.scheduledDay <= lastDay &&
          item.scheduledStart === null
        )
          suggestions.set(item.taskId, { day: item.scheduledDay, reason: item.reason });
      }
      for (const item of result.proposal.taskUpdates) {
        if (
          allowed.has(item.taskId) &&
          !suggestions.has(item.taskId) &&
          item.scheduleAction === 'unschedule'
        )
          suggestions.set(item.taskId, { day: null, reason: item.reason });
      }
      return {
        suggestions,
        summary: result.proposal.summary,
        warnings: result.proposal.warnings,
      };
    } finally {
      signal.removeEventListener('abort', cancel);
      unsubscribe?.();
    }
  }
}
