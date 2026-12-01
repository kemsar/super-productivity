import { TranslateService } from '@ngx-translate/core';
import { T } from '../../../../t.const';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { IS_ELECTRON_TOKEN } from '../../../../app.constants';
import { CodexIssueCommentDraft } from '../../../../../../electron/shared-with-frontend/codex-planning.model';
import { CodexPlanningService } from '../../../planner/codex-planning/codex-planning.service';
import { Task } from '../../../tasks/task.model';
import { getTaskPriority } from '../../../tasks/task-priority.const';
import { IssueProviderService } from '../../issue-provider.service';
import { GitlabApiService } from './gitlab-api/gitlab-api.service';

@Injectable({ providedIn: 'root' })
export class GitlabCommentDraftService {
  private readonly _translate = inject(TranslateService);
  private readonly _desktop = inject(IS_ELECTRON_TOKEN);
  private readonly _planning = inject(CodexPlanningService);
  private readonly _providers = inject(IssueProviderService);
  private readonly _api = inject(GitlabApiService);

  async draft(
    task: Task,
    existingDraft: string,
    replyTo: string | null,
    requestId: string,
    signal: AbortSignal,
  ): Promise<CodexIssueCommentDraft> {
    if (!this._desktop || !window.ea?.codexPlanning?.draftIssueComment)
      throw new Error(this._translate.instant(T.F.GITLAB.COMMENT_AI.RESTART));
    if (!task.issueId || !task.issueProviderId || task.issueType !== 'GITLAB')
      throw new Error(this._translate.instant(T.F.GITLAB.COMMENT_AI.NO_ISSUE));
    const cfg = await firstValueFrom(
      this._providers.getCfgOnce$(task.issueProviderId, 'GITLAB'),
    );
    signal.throwIfAborted();
    const warnings: string[] = [];
    const [issue, discussions, context, overview] = await Promise.all([
      firstValueFrom(this._api.getById$(task.issueId, cfg, false)),
      firstValueFrom(this._api.getIssueDiscussions$(task.issueId, cfg)).catch(() => {
        warnings.push(this._translate.instant(T.F.GITLAB.COMMENT_AI.DISCUSSION_GAP));
        return [];
      }),
      this._planning.buildRequest('week', '', false, 'today', [task.id]),
      window.ea.codexPlanning.getAgentRuns().catch(() => {
        warnings.push(this._translate.instant(T.F.GITLAB.COMMENT_AI.AGENT_GAP));
        return { runs: [], repositories: [] };
      }),
    ]);
    signal.throwIfAborted();
    const notes = discussions
      .flatMap((thread) =>
        thread.notes
          .filter((note) => !note.system)
          .map((note) => ({
            author: note.author.username,
            body: note.body.slice(0, 1800),
            createdAt: note.created_at,
            threadId: thread.id,
            internal: !!(note.internal || note.confidential),
          })),
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (notes.length > 40)
      warnings.push(this._translate.instant(T.F.GITLAB.COMMENT_AI.NOTES_TRUNCATED));
    if (issue.body.length > 16000)
      warnings.push(this._translate.instant(T.F.GITLAB.COMMENT_AI.DESCRIPTION_TRUNCATED));
    const selectedNotes =
      replyTo && notes.length > 40
        ? [
            ...notes.filter((note) => note.threadId !== replyTo).slice(-30),
            ...notes.filter((note) => note.threadId === replyTo).slice(-10),
          ].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        : notes.slice(-40);
    const workEvidence = [...overview.runs]
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .flatMap((run) =>
        run.workers
          .filter(
            (worker) => worker.taskId === task.id || worker.issueId === task.issueId,
          )
          .map((worker) =>
            JSON.stringify({
              updatedAt: run.updatedAt,
              status: worker.status,
              result: worker.result?.slice(0, 2500),
              changedFiles: worker.changedFiles.slice(0, 30),
              coordinator: run.coordinator?.summary.slice(0, 1000),
            }),
          ),
      )
      .slice(-9);
    workEvidence.unshift(
      JSON.stringify({
        type: 'Local task snapshot',
        isDone: task.isDone,
        notes: task.notes?.slice(0, 2000),
        timeSpentMinutes: Math.round(task.timeSpent / 60000),
        estimateMinutes: Math.round(task.timeEstimate / 60000),
        dueDay: task.dueDay,
        dueWithTime: task.dueWithTime,
        deadlineDay: task.deadlineDay,
        deadlineWithTime: task.deadlineWithTime,
        priority: getTaskPriority(task.priority),
      }),
    );
    return window.ea.codexPlanning.draftIssueComment({
      requestId,
      context,
      issue: {
        taskId: task.id,
        ref: task.issueId,
        url: issue.html_url,
        title: issue.title,
        description: issue.body.slice(0, 16000),
        comments: selectedNotes,
        replyTo,
      },
      existingDraft: existingDraft.slice(0, 6000),
      workEvidence,
      warnings,
    });
  }
}
