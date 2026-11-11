import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatFormField, MatHint, MatLabel } from '@angular/material/form-field';
import { MatIcon } from '@angular/material/icon';
import { MatInput } from '@angular/material/input';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { TranslatePipe } from '@ngx-translate/core';
import { TranslateService } from '@ngx-translate/core';
import {
  CodexAgentRepositoryMapping,
  CodexAgentRunStatus,
  CodexAgentRunPlanRequest,
  CodexAgentRunState,
  CodexAgentWorkerState,
  CodexAgentWorkerStatus,
} from '../../../../../electron/shared-with-frontend/codex-planning.model';
import { T } from '../../../t.const';
import { CodexChatService } from '../codex-chat.service';
import { CodexMessageContentComponent } from '../codex-message-content/codex-message-content.component';
import { AgentRunCandidate, AgentRunCenterService } from './agent-run-center.service';

type RepositoryDraft = CodexAgentRepositoryMapping;

export interface DialogAgentRunCenterData {
  taskIds?: string[];
  source?: 'task' | 'selection';
}

@Component({
  selector: 'dialog-agent-run-center',
  templateUrl: './dialog-agent-run-center.component.html',
  styleUrl: './dialog-agent-run-center.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    MatButton,
    MatIconButton,
    MatCheckbox,
    MatFormField,
    MatHint,
    MatIcon,
    MatInput,
    MatLabel,
    MatProgressSpinner,
    TranslatePipe,
    CodexMessageContentComponent,
  ],
})
export class DialogAgentRunCenterComponent implements OnInit {
  private readonly _dialogRef = inject(MatDialogRef<DialogAgentRunCenterComponent>);
  private readonly _data = inject<DialogAgentRunCenterData>(MAT_DIALOG_DATA, {
    optional: true,
  });
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _translate = inject(TranslateService);
  readonly center = inject(AgentRunCenterService);
  readonly chat = inject(CodexChatService);
  readonly T = T;
  readonly statusKeys: Record<CodexAgentRunStatus | CodexAgentWorkerStatus, string> = {
    cancelled: T.F.PLANNER.CODEX.AGENT_RUN.STATUS.CANCELLED,
    failed: T.F.PLANNER.CODEX.AGENT_RUN.STATUS.FAILED,
    interrupted: T.F.PLANNER.CODEX.AGENT_RUN.STATUS.INTERRUPTED,
    needs_review: T.F.PLANNER.CODEX.AGENT_RUN.STATUS.NEEDS_REVIEW,
    planned: T.F.PLANNER.CODEX.AGENT_RUN.STATUS.PLANNED,
    planning: T.F.PLANNER.CODEX.AGENT_RUN.STATUS.PLANNING,
    preparing: T.F.PLANNER.CODEX.AGENT_RUN.STATUS.PREPARING,
    queued: T.F.PLANNER.CODEX.AGENT_RUN.STATUS.QUEUED,
    running: T.F.PLANNER.CODEX.AGENT_RUN.STATUS.RUNNING,
  };

  readonly selectedTaskIds = signal<ReadonlySet<string>>(new Set());
  readonly showAllIssues = signal(false);
  readonly repositories = signal<ReadonlyMap<string, RepositoryDraft>>(new Map());
  readonly activeRun = signal<CodexAgentRunState | null>(null);
  readonly isBusy = signal(false);
  readonly error = signal<string | null>(null);
  instructions = '';

  readonly selectedIssues = computed(() =>
    this.center
      .candidates()
      .filter((candidate) => this.selectedTaskIds().has(candidate.taskId)),
  );
  readonly isTargetedLaunch = computed(() => !!this._data?.taskIds?.length);
  readonly visibleCandidates = computed(() => {
    const requestedIds = new Set(this._data?.taskIds ?? []);
    if (requestedIds.size) {
      return this.center
        .candidates()
        .filter((candidate) => requestedIds.has(candidate.taskId));
    }
    return this.showAllIssues()
      ? this.center.candidates()
      : this.center.todayCandidates();
  });
  readonly selectedProjectPaths = computed(() => [
    ...new Set(this.selectedIssues().map((issue) => issue.gitlabProjectPath)),
  ]);
  readonly canCreatePlan = computed(
    () =>
      this.selectedIssues().length > 0 &&
      this.selectedIssues().length <= 8 &&
      this.selectedProjectPaths().every(
        (projectPath) => !!this.repositories().get(projectPath)?.repositoryPath,
      ),
  );
  readonly workerCounts = computed(() => {
    const workers = this.activeRun()?.workers ?? [];
    return {
      running: workers.filter((worker) =>
        ['preparing', 'running'].includes(worker.status),
      ).length,
      queued: workers.filter((worker) => worker.status === 'queued').length,
      review: workers.filter((worker) =>
        ['needs_review', 'failed', 'interrupted'].includes(worker.status),
      ).length,
    };
  });

  async ngOnInit(): Promise<void> {
    await this.center.refresh();
    if (this._data?.taskIds?.length) {
      const availableIds = new Set(
        this.center.candidates().map((candidate) => candidate.taskId),
      );
      this.selectedTaskIds.set(
        new Set(this._data.taskIds.filter((taskId) => availableIds.has(taskId))),
      );
    } else {
      this.activeRun.set(this.center.overview().runs[0] ?? null);
    }
    this._hydrateSavedRepositories();
    const poll = window.setInterval(() => void this._poll(), 2_000);
    this._destroyRef.onDestroy(() => window.clearInterval(poll));
  }

  close(): void {
    this._dialogRef.close();
  }

  toggleIssue(candidate: AgentRunCandidate, selected: boolean): void {
    const next = new Set(this.selectedTaskIds());
    if (selected) {
      next.add(candidate.taskId);
    } else {
      next.delete(candidate.taskId);
    }
    this.selectedTaskIds.set(next);
    this._hydrateSavedRepositories();
  }

  repositoryFor(projectPath: string): RepositoryDraft {
    return (
      this.repositories().get(projectPath) ?? {
        gitlabProjectPath: projectPath,
        repositoryPath: '',
        baseBranch: 'develop',
      }
    );
  }

  updateBaseBranch(projectPath: string, baseBranch: string): void {
    this._updateRepository(projectPath, {
      ...this.repositoryFor(projectPath),
      baseBranch,
    });
  }

  async pickRepository(projectPath: string): Promise<void> {
    const paths = await window.ea.showOpenDialog({
      properties: ['openDirectory'],
      title: this._translate.instant(
        T.F.PLANNER.CODEX.AGENT_RUN.CHOOSE_REPOSITORY_TITLE,
        { project: projectPath },
      ),
      defaultPath: this.repositoryFor(projectPath).repositoryPath || undefined,
    });
    const repositoryPath = paths?.[0];
    if (!repositoryPath) {
      return;
    }
    this._updateRepository(projectPath, {
      ...this.repositoryFor(projectPath),
      repositoryPath,
    });
  }

  async createPlan(): Promise<void> {
    if (!this.canCreatePlan() || this.isBusy()) {
      return;
    }
    this.isBusy.set(true);
    this.error.set(null);
    try {
      const issues = this.selectedIssues();
      const request: CodexAgentRunPlanRequest = {
        title: this._translate.instant(T.F.PLANNER.CODEX.AGENT_RUN.RUN_TITLE, {
          count: issues.length,
        }),
        instructions: this.instructions,
        issues,
        repositories: this.selectedProjectPaths().map((projectPath) =>
          this.repositoryFor(projectPath),
        ),
        model: this.chat.selectedModel(),
        reasoningEffort: this.chat.selectedReasoningEffort(),
      };
      this.activeRun.set(await this.center.createPlan(request));
    } catch (error) {
      this.error.set(this._errorText(error, 'The coordinator could not create a plan.'));
    } finally {
      this.isBusy.set(false);
    }
  }

  async launch(): Promise<void> {
    const run = this.activeRun();
    if (!run || this.isBusy()) {
      return;
    }
    this.isBusy.set(true);
    this.error.set(null);
    try {
      this.activeRun.set(await this.center.launch(run.id));
    } catch (error) {
      this.error.set(this._errorText(error, 'The agent run could not start.'));
    } finally {
      this.isBusy.set(false);
    }
  }

  async cancelRun(): Promise<void> {
    const run = this.activeRun();
    if (!run || this.isBusy()) {
      return;
    }
    this.activeRun.set(await this.center.cancelRun(run.id));
  }

  async cancelWorker(worker: CodexAgentWorkerState): Promise<void> {
    const run = this.activeRun();
    if (!run || this.isBusy()) {
      return;
    }
    this.activeRun.set(await this.center.cancelWorker(run.id, worker.id));
  }

  openWorktree(worker: CodexAgentWorkerState): void {
    if (worker.worktreePath) {
      window.ea.openPath(worker.worktreePath);
    }
  }

  async startNewRun(): Promise<void> {
    const run = this.activeRun();
    if (run?.status === 'planned') {
      try {
        await this.center.cancelRun(run.id);
      } catch (error) {
        this.error.set(this._errorText(error, 'The plan could not be discarded.'));
        return;
      }
    }
    this.activeRun.set(null);
    this.selectedTaskIds.set(new Set());
    this.instructions = '';
    this.error.set(null);
  }

  toggleAllIssues(): void {
    this.showAllIssues.update((value) => !value);
  }

  isWorkerActive(worker: CodexAgentWorkerState): boolean {
    return ['queued', 'preparing', 'running'].includes(worker.status);
  }

  private async _poll(): Promise<void> {
    const run = this.activeRun();
    if (!run || !['preparing', 'running'].includes(run.status)) {
      return;
    }
    await this.center.refresh();
    this.activeRun.set(
      this.center.overview().runs.find((candidate) => candidate.id === run.id) ?? run,
    );
  }

  private _hydrateSavedRepositories(): void {
    const next = new Map(this.repositories());
    for (const projectPath of this.selectedProjectPaths()) {
      if (!next.has(projectPath)) {
        const saved = this.center.savedRepository(projectPath);
        next.set(
          projectPath,
          saved ?? {
            gitlabProjectPath: projectPath,
            repositoryPath: '',
            baseBranch: 'develop',
          },
        );
      }
    }
    this.repositories.set(next);
  }

  private _updateRepository(projectPath: string, mapping: RepositoryDraft): void {
    const next = new Map(this.repositories());
    next.set(projectPath, mapping);
    this.repositories.set(next);
  }

  private _errorText(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
  }
}
