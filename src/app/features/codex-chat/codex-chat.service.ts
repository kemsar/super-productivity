import { computed, inject, Injectable, signal } from '@angular/core';
import {
  CodexChatContextMode,
  CodexAccountUsage,
  CodexChatOptions,
  CodexChatProgressUpdate,
  CodexChatTokenUsage,
  CodexPlanningProjectSnapshot,
  CodexPlanningProposal,
  CodexPlanningStatus,
} from '../../../../electron/shared-with-frontend/codex-planning.model';
import { CodexPlanningService } from '../planner/codex-planning/codex-planning.service';

export interface CodexChatMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
}

@Injectable({ providedIn: 'root' })
export class CodexChatService {
  private readonly _planningService = inject(CodexPlanningService);
  private _nextMessageId = 1;
  private _lastTurnUsedWorkspace = false;

  readonly status = signal<CodexPlanningStatus | null>(null);
  readonly messages = signal<ReadonlyArray<CodexChatMessage>>([]);
  readonly proposal = signal<CodexPlanningProposal | null>(null);
  readonly proposalProjects = signal<ReadonlyArray<CodexPlanningProjectSnapshot>>([]);
  readonly isLoading = signal(false);
  readonly progress = signal<CodexChatProgressUpdate | null>(null);
  readonly activeWorkflow = signal<'work-inbox-review' | null>(null);
  readonly tokenUsage = signal<CodexChatTokenUsage | null>(null);
  readonly accountUsage = signal<CodexAccountUsage | null>(null);
  readonly error = signal<string | null>(null);
  readonly options = signal<CodexChatOptions>({ models: [], modes: [] });
  readonly selectedModel = signal<string | null>(null);
  readonly selectedMode = signal<string | null>(null);
  readonly selectedReasoningEffort = signal<string | null>(null);
  readonly contextMode = signal<CodexChatContextMode>('auto');
  readonly reasoningEfforts = computed(
    () =>
      this.options().models.find((model) => model.id === this.selectedModel())
        ?.supportedReasoningEfforts ?? [],
  );

  constructor() {
    window.ea.codexPlanning.onChatProgress((progress) => {
      if (this.isLoading()) this.progress.set(progress);
    });
    window.ea.codexPlanning.onChatTokenUsage((usage) => this.tokenUsage.set(usage));
    void this.refreshStatus();
  }

  async refreshStatus(): Promise<void> {
    this.error.set(null);
    try {
      const status = await window.ea.codexPlanning.getStatus();
      this.status.set(status);
      if (status.signedIn) {
        await this._refreshOptions();
        void this._refreshAccountUsage();
      }
    } catch (error) {
      this.error.set(this._errorText(error, 'Codex is unavailable.'));
    }
  }

  setModel(modelId: string): void {
    const model = this.options().models.find((candidate) => candidate.id === modelId);
    if (!model) {
      return;
    }
    this.selectedModel.set(model.id);
    this.selectedReasoningEffort.set(model.defaultReasoningEffort);
  }

  async login(): Promise<void> {
    if (this.isLoading()) {
      return;
    }
    this.isLoading.set(true);
    this.error.set(null);
    try {
      const result = await window.ea.codexPlanning.login();
      if (!result.success) {
        this.error.set(result.message ?? 'ChatGPT sign-in failed.');
        return;
      }
      await this.refreshStatus();
    } finally {
      this.isLoading.set(false);
    }
  }

  async send(message: string, forceWorkspace = false): Promise<void> {
    await this._send(message, forceWorkspace, false);
  }

  async reviewWorkInbox(message: string): Promise<void> {
    await this._send(message, true, true);
  }

  private async _send(
    message: string,
    forceWorkspace: boolean,
    reconcileClosedGitlabTasks: boolean,
  ): Promise<void> {
    const text = message.trim();
    if (!text || this.isLoading()) {
      return;
    }
    this.messages.update((messages) => [
      ...messages,
      { id: this._nextMessageId++, role: 'user', text },
    ]);
    this.isLoading.set(true);
    this.error.set(null);
    this.activeWorkflow.set(reconcileClosedGitlabTasks ? 'work-inbox-review' : null);
    this.progress.set({
      phase: reconcileClosedGitlabTasks ? 'reconciling' : 'preparing',
    });
    try {
      const [reconciliation, duplicateDeletions] = reconcileClosedGitlabTasks
        ? await Promise.all([
            this._planningService.reconcileClosedGitlabTasks(),
            this._planningService.findDuplicateTaskDeletions(),
          ])
        : [null, []];
      this.progress.set({ phase: 'preparing' });
      const includeWorkspace = forceWorkspace || this._shouldIncludeWorkspace(text);
      this._lastTurnUsedWorkspace = includeWorkspace;
      const [localContext, context] = await Promise.all([
        this._planningService.buildChatLocalContext(),
        includeWorkspace
          ? this._planningService.buildRequest(
              'month',
              '',
              this.status()?.emailAvailable ?? false,
              'today',
            )
          : Promise.resolve(null),
      ]);
      const requestMessage = reconciliation
        ? [
            text,
            '',
            'Super Productivity GitLab reconciliation preflight:',
            `- Checked ${reconciliation.checked} open linked local task(s).`,
            `- Marked ${reconciliation.completed} complete because GitLab reports the issue closed.`,
            `- Could not verify ${reconciliation.failed}.`,
            `- Found ${duplicateDeletions.length} safely provable duplicate task(s) for review.`,
            'Include this result in the briefing.',
          ].join('\n')
        : text;
      const result = await window.ea.codexPlanning.sendChatMessage({
        message: requestMessage,
        localContext,
        context,
        ...(reconcileClosedGitlabTasks ? { workflow: 'work-inbox-review' as const } : {}),
        settings: {
          model: this.selectedModel(),
          mode: this.selectedMode(),
          reasoningEffort: this.selectedReasoningEffort(),
          contextMode: this.contextMode(),
        },
      });
      this.messages.update((messages) => [
        ...messages,
        { id: this._nextMessageId++, role: 'assistant', text: result.message },
      ]);
      const proposal = {
        ...result.proposal,
        taskDeletions: reconcileClosedGitlabTasks
          ? duplicateDeletions
          : result.proposal.taskDeletions,
      };
      this.proposalProjects.set(context?.projects ?? []);
      this.proposal.set(this._hasActions(proposal) ? proposal : null);
    } catch (error) {
      this.error.set(this._errorText(error, 'Codex could not respond.'));
    } finally {
      void this._refreshAccountUsage();
      this.progress.set(null);
      this.activeWorkflow.set(null);
      this.isLoading.set(false);
    }
  }

  async clear(): Promise<void> {
    if (this.isLoading()) {
      return;
    }
    this.error.set(null);
    await window.ea.codexPlanning.resetChat();
    this.messages.set([]);
    this.tokenUsage.set(null);
    this._lastTurnUsedWorkspace = false;
    this.dismissProposal();
  }

  async cancel(): Promise<void> {
    if (!this.isLoading()) {
      return;
    }
    await window.ea.codexPlanning.cancel();
  }

  dismissProposal(): void {
    this.proposal.set(null);
    this.proposalProjects.set([]);
  }

  private async _refreshOptions(): Promise<void> {
    const options = await window.ea.codexPlanning.getChatOptions();
    this.options.set(options);
    const model =
      options.models.find((candidate) => candidate.isDefault) ?? options.models[0];
    if (model) {
      this.selectedModel.set(model.id);
      this.selectedReasoningEffort.set(model.defaultReasoningEffort);
    }
    this.selectedMode.set(
      options.modes.find((candidate) => candidate.id === 'default')?.id ??
        options.modes[0]?.id ??
        null,
    );
  }

  private async _refreshAccountUsage(): Promise<void> {
    this.accountUsage.set(await window.ea.codexPlanning.getAccountUsage());
  }

  private _shouldIncludeWorkspace(message: string): boolean {
    if (this.contextMode() !== 'auto') {
      return this.contextMode() === 'workspace';
    }
    const workspaceTerm =
      /\b(task|schedule|scheduled|plan|today|tomorrow|week|month|calendar|meeting|appointment|email|inbox|outlook|teams|chat|sharepoint|document|deliverable|commitment|follow-up|gitlab|issue|project|milestone|epic|dependency|release|priority|prioritize|deadline|due|estimate|hive|memory|remember|work|focus|assigned|unschedule|reschedule|delete|duplicate)\b/i.test(
        message,
      );
    const workspaceFollowUp =
      this._lastTurnUsedWorkspace &&
      /\b(it|that|this|one|ones|those|these|first|second|third|move|add|remove|update|change)\b/i.test(
        message,
      );
    return workspaceTerm || workspaceFollowUp;
  }

  private _hasActions(proposal: CodexPlanningProposal): boolean {
    return (
      proposal.recommendations.length > 0 ||
      proposal.taskUpdates.length > 0 ||
      proposal.taskDeletions.length > 0 ||
      proposal.suggestedTasks.length > 0
    );
  }

  private _errorText(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
  }
}
