import { GitlabAssignToMeComponent } from '../../features/issue/providers/gitlab/gitlab-assign-to-me.component';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { DatePipe, Location } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { distinctUntilChanged, map, switchMap } from 'rxjs/operators';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatDialog } from '@angular/material/dialog';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatIcon } from '@angular/material/icon';
import { MatInput } from '@angular/material/input';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatOption } from '@angular/material/core';
import { MatSelect } from '@angular/material/select';
import { MatTooltip } from '@angular/material/tooltip';
import { MarkdownComponent } from 'ngx-markdown';
import { TranslatePipe } from '@ngx-translate/core';

import { IS_ELECTRON } from '../../app.constants';
import { SnackService } from '../../core/snack/snack.service';
import { IssueLog } from '../../core/log';
import { Task } from '../../features/tasks/task.model';
import { TaskService } from '../../features/tasks/task.service';
import { IssueProviderService } from '../../features/issue/issue-provider.service';
import { GITLAB_TYPE } from '../../features/issue/issue.const';
import { GitlabApiService } from '../../features/issue/providers/gitlab/gitlab-api/gitlab-api.service';
import { GitlabGraphqlApiService } from '../../features/issue/providers/gitlab/gitlab-api/gitlab-graphql-api.service';
import {
  GitlabAwardEmoji,
  GitlabDiscussion,
  GitlabIssueLinkType,
  GitlabOriginalComment,
} from '../../features/issue/providers/gitlab/gitlab-api/gitlab-api-responses';
import {
  GitlabGqlLinkedWorkItem,
  GitlabGqlWorkItemSummary,
} from '../../features/issue/providers/gitlab/gitlab-api/gitlab-graphql-responses';
import { GitlabIssue } from '../../features/issue/providers/gitlab/gitlab-issue.model';
import { GitlabCfg } from '../../features/issue/providers/gitlab/gitlab.model';
import { DialogConfirmComponent } from '../../ui/dialog-confirm/dialog-confirm.component';
import { MsToStringPipe } from '../../ui/duration/ms-to-string.pipe';
import { T } from '../../t.const';

interface WorkspaceLinkedItem {
  readonly key: string;
  readonly title: string;
  readonly reference: string;
  readonly state: string;
  readonly url: string;
  readonly typeName: string;
  readonly linkType: GitlabIssueLinkType;
}

interface ReactionGroup {
  readonly name: string;
  readonly glyph: string;
  readonly count: number;
  readonly currentUserAwardId: number | null;
}

const EMOJI_OPTIONS: ReadonlyArray<{ name: string; glyph: string }> = [
  { name: 'thumbsup', glyph: '👍' },
  { name: 'thumbsdown', glyph: '👎' },
  { name: 'heart', glyph: '❤️' },
  { name: 'tada', glyph: '🎉' },
  { name: 'smile', glyph: '😄' },
  { name: 'rocket', glyph: '🚀' },
  { name: 'eyes', glyph: '👀' },
];

const DESCRIPTION_PREVIEW_MAX_LINES = 6;
const DESCRIPTION_PREVIEW_MIN_LENGTH = 500;

@Component({
  selector: 'task-workspace-page',
  templateUrl: './task-workspace-page.component.html',
  styleUrls: ['./task-workspace-page.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [
    GitlabAssignToMeComponent,
    DatePipe,
    FormsModule,
    MarkdownComponent,
    MatButton,
    MatCheckbox,
    MatFormField,
    MatIcon,
    MatIconButton,
    MatInput,
    MatLabel,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
    MatOption,
    MatSelect,
    MatTooltip,
    MsToStringPipe,
    TranslatePipe,
  ],
})
export class TaskWorkspacePageComponent implements OnInit {
  private readonly _route = inject(ActivatedRoute);
  private readonly _location = inject(Location);
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _taskService = inject(TaskService);
  private readonly _issueProviderService = inject(IssueProviderService);
  private readonly _gitlabApi = inject(GitlabApiService);
  private readonly _gitlabGraphqlApi = inject(GitlabGraphqlApiService);
  private readonly _snackService = inject(SnackService);
  private readonly _matDialog = inject(MatDialog);

  readonly T = T;
  readonly emojiOptions = EMOJI_OPTIONS;
  readonly task = signal<Task | null>(null);
  readonly issue = signal<GitlabIssue | null>(null);
  readonly childItems = signal<readonly GitlabGqlWorkItemSummary[]>([]);
  readonly linkedItems = signal<readonly WorkspaceLinkedItem[]>([]);
  readonly discussions = signal<readonly GitlabDiscussion[]>([]);
  readonly issueReactions = signal<readonly GitlabAwardEmoji[]>([]);
  readonly noteReactions = signal<Readonly<Record<number, readonly GitlabAwardEmoji[]>>>(
    {},
  );
  readonly isLoading = signal(true);
  readonly loadError = signal<string | null>(null);
  readonly areChildItemsUnavailable = signal(false);
  readonly areLinkedItemsUnavailable = signal(false);
  readonly isSaving = signal(false);
  readonly isEditingTitle = signal(false);
  readonly titleDraft = signal('');
  readonly isEditingDescription = signal(false);
  readonly isDescriptionExpanded = signal(false);
  readonly descriptionDraft = signal('');
  readonly newDiscussionDraft = signal('');
  readonly isInternalDiscussion = signal(false);
  readonly replyingToDiscussionId = signal<string | null>(null);
  readonly replyDraft = signal('');
  readonly editingNoteId = signal<number | null>(null);
  readonly editingDiscussionId = signal<string | null>(null);
  readonly editNoteDraft = signal('');
  readonly childReferenceDraft = signal('');
  readonly linkedReferenceDraft = signal('');
  readonly linkedItemType = signal<GitlabIssueLinkType>('relates_to');
  readonly reactionInFlight = signal<string | null>(null);

  readonly isTaskRunning = computed(
    () => this.task()?.id === this._taskService.currentTaskId(),
  );
  readonly visibleDiscussions = computed(() =>
    this.discussions()
      .map((discussion) => ({
        ...discussion,
        notes: discussion.notes.filter((note) => !note.system),
      }))
      .filter((discussion) => discussion.notes.length > 0),
  );
  readonly completedChildItemCount = computed(
    () => this.childItems().filter((child) => child.state === 'CLOSED').length,
  );
  readonly childProgressPercent = computed(() => {
    const total = this.childItems().length;
    return total ? Math.round((this.completedChildItemCount() / total) * 100) : 0;
  });
  readonly isDescriptionCollapsible = computed(() => {
    const description = this.issue()?.body.trim() ?? '';
    if (!description) return false;
    const lineCount = description.split(/\r?\n/).length;
    return (
      lineCount > DESCRIPTION_PREVIEW_MAX_LINES ||
      description.length > DESCRIPTION_PREVIEW_MIN_LENGTH
    );
  });

  private _cfg: GitlabCfg | null = null;
  private _currentUsername: string | null = null;
  private _loadedTaskKey: string | null = null;
  private _loadGeneration = 0;

  ngOnInit(): void {
    this._route.paramMap
      .pipe(
        map((params) => params.get('id') ?? ''),
        distinctUntilChanged(),
        switchMap((taskId) => this._taskService.getByIdLive$(taskId)),
        takeUntilDestroyed(this._destroyRef),
      )
      .subscribe((task) => {
        this.task.set(task ?? null);
        const taskKey =
          task?.issueProviderId && task.issueId
            ? `${task.issueProviderId}:${task.issueId}`
            : null;
        if (taskKey && taskKey !== this._loadedTaskKey) {
          this._loadedTaskKey = taskKey;
          this._loadWorkspace(task).catch((err) =>
            IssueLog.err('GitLab task workspace load failed', err),
          );
        } else if (!taskKey) {
          this.isLoading.set(false);
          this.loadError.set(T.F.GITLAB.WORKSPACE.WORKSPACE_ONLY_GITLAB);
        }
      });
  }

  goBack(): void {
    this._location.back();
  }

  toggleTaskTimer(): void {
    const task = this.task();
    if (!task) return;
    if (this.isTaskRunning()) {
      this._taskService.pauseCurrent();
    } else {
      this._taskService.setCurrentId(task.id);
    }
  }

  openInGitlab(url?: string): void {
    const candidate = url ?? this.issue()?.html_url;
    if (!candidate || !/^https?:\/\//i.test(candidate)) return;
    if (IS_ELECTRON && window.ea) {
      window.ea.openExternalUrl(candidate);
    } else {
      window.open(candidate, '_blank', 'noopener,noreferrer');
    }
  }

  async refresh(): Promise<void> {
    const task = this.task();
    if (task) await this._loadWorkspace(task);
  }

  startTitleEdit(): void {
    const issue = this.issue();
    if (!issue) return;
    this.titleDraft.set(issue.title);
    this.isEditingTitle.set(true);
  }

  cancelTitleEdit(): void {
    this.isEditingTitle.set(false);
    this.titleDraft.set('');
  }

  async saveTitle(): Promise<void> {
    const title = this.titleDraft().trim();
    if (!title) return;
    await this._updateIssue({ title });
    this.cancelTitleEdit();
  }

  startDescriptionEdit(): void {
    const issue = this.issue();
    if (!issue) return;
    this.descriptionDraft.set(issue.body ?? '');
    this.isEditingDescription.set(true);
  }

  cancelDescriptionEdit(): void {
    this.isEditingDescription.set(false);
    this.descriptionDraft.set('');
  }

  async saveDescription(): Promise<void> {
    await this._updateIssue({ description: this.descriptionDraft() });
    this.isDescriptionExpanded.set(false);
    this.cancelDescriptionEdit();
  }

  toggleDescriptionExpanded(): void {
    this.isDescriptionExpanded.update((isExpanded) => !isExpanded);
  }

  async toggleIssueState(): Promise<void> {
    const issue = this.issue();
    if (!issue) return;
    await this._updateIssue({
      state_event: issue.state === 'closed' ? 'reopen' : 'close',
    });
  }

  async addChildItem(): Promise<void> {
    const reference = this.childReferenceDraft().trim();
    if (!reference) return;
    if (await this._runQuickAction(`/add_child ${reference}`)) {
      this.childReferenceDraft.set('');
      await this._reloadChildItems();
      await this._reloadDiscussions();
    }
  }

  async removeChildItem(child: GitlabGqlWorkItemSummary): Promise<void> {
    if (await this._runQuickAction(`/remove_child ${child.reference}`)) {
      await this._reloadChildItems();
      await this._reloadDiscussions();
    }
  }

  async addLinkedItem(): Promise<void> {
    const reference = this.linkedReferenceDraft().trim();
    if (!reference) return;
    const command: Record<GitlabIssueLinkType, string> = {
      relates_to: '/relate',
      blocks: '/blocks',
      is_blocked_by: '/blocked_by',
    };
    if (await this._runQuickAction(`${command[this.linkedItemType()]} ${reference}`)) {
      this.linkedReferenceDraft.set('');
      await this._reloadLinkedItems();
      await this._reloadDiscussions();
    }
  }

  async removeLinkedItem(item: WorkspaceLinkedItem): Promise<void> {
    if (await this._runQuickAction(`/unlink ${item.reference}`)) {
      await this._reloadLinkedItems();
      await this._reloadDiscussions();
    }
  }

  async postDiscussion(): Promise<void> {
    const body = this.newDiscussionDraft().trim();
    const issueId = this.task()?.issueId;
    if (!body || !issueId || !this._cfg || this.isSaving()) return;
    this.isSaving.set(true);
    try {
      await firstValueFrom(
        this.isInternalDiscussion()
          ? this._gitlabApi.postIssueNote$(issueId, body, this._cfg, true)
          : this._gitlabApi.startIssueDiscussion$(issueId, body, this._cfg),
      );
      this.newDiscussionDraft.set('');
      this.isInternalDiscussion.set(false);
      await this._reloadDiscussions();
    } catch (err) {
      this._showUpdateError(err);
    } finally {
      this.isSaving.set(false);
    }
  }

  startReply(discussionId: string): void {
    this.replyingToDiscussionId.set(discussionId);
    this.replyDraft.set('');
  }

  cancelReply(): void {
    this.replyingToDiscussionId.set(null);
    this.replyDraft.set('');
  }

  async postReply(discussionId: string): Promise<void> {
    const body = this.replyDraft().trim();
    const issueId = this.task()?.issueId;
    if (!body || !issueId || !this._cfg || this.isSaving()) return;
    this.isSaving.set(true);
    try {
      await firstValueFrom(
        this._gitlabApi.replyToIssueDiscussion$(issueId, discussionId, body, this._cfg),
      );
      this.cancelReply();
      await this._reloadDiscussions();
    } catch (err) {
      this._showUpdateError(err);
    } finally {
      this.isSaving.set(false);
    }
  }

  startNoteEdit(discussionId: string, note: GitlabOriginalComment): void {
    this.editingDiscussionId.set(discussionId);
    this.editingNoteId.set(note.id);
    this.editNoteDraft.set(note.body);
  }

  cancelNoteEdit(): void {
    this.editingDiscussionId.set(null);
    this.editingNoteId.set(null);
    this.editNoteDraft.set('');
  }

  async saveNoteEdit(): Promise<void> {
    const issueId = this.task()?.issueId;
    const discussionId = this.editingDiscussionId();
    const noteId = this.editingNoteId();
    const body = this.editNoteDraft().trim();
    if (!issueId || !discussionId || noteId == null || !body || !this._cfg) return;
    this.isSaving.set(true);
    try {
      await firstValueFrom(
        this._gitlabApi.updateIssueDiscussionNote$(
          issueId,
          discussionId,
          noteId,
          body,
          this._cfg,
        ),
      );
      this.cancelNoteEdit();
      await this._reloadDiscussions();
    } catch (err) {
      this._showUpdateError(err);
    } finally {
      this.isSaving.set(false);
    }
  }

  async deleteNote(discussionId: string, note: GitlabOriginalComment): Promise<void> {
    const confirmed = await firstValueFrom(
      this._matDialog
        .open(DialogConfirmComponent, {
          data: { message: T.F.GITLAB.WORKSPACE.DELETE_COMMENT_CONFIRM },
          restoreFocus: true,
        })
        .afterClosed(),
    );
    const issueId = this.task()?.issueId;
    if (!confirmed || !issueId || !this._cfg) return;
    try {
      await firstValueFrom(
        this._gitlabApi.deleteIssueDiscussionNote$(
          issueId,
          discussionId,
          note.id,
          this._cfg,
        ),
      );
      await this._reloadDiscussions();
    } catch (err) {
      this._showUpdateError(err);
    }
  }

  isNoteInternal(note: GitlabOriginalComment): boolean {
    return !!(note.internal || note.confidential);
  }

  reactionGroups(noteId?: number): readonly ReactionGroup[] {
    const reactions =
      noteId == null ? this.issueReactions() : (this.noteReactions()[noteId] ?? []);
    const grouped = new Map<string, GitlabAwardEmoji[]>();
    for (const reaction of reactions) {
      const entries = grouped.get(reaction.name) ?? [];
      entries.push(reaction);
      grouped.set(reaction.name, entries);
    }
    return [...grouped.entries()].map(([name, entries]) => ({
      name,
      glyph: this.emojiGlyph(name),
      count: entries.length,
      currentUserAwardId:
        entries.find((entry) => entry.user.username === this._currentUsername)?.id ??
        null,
    }));
  }

  emojiGlyph(name: string): string {
    return EMOJI_OPTIONS.find((emoji) => emoji.name === name)?.glyph ?? `:${name}:`;
  }

  async toggleReaction(name: string, noteId?: number): Promise<void> {
    const issueId = this.task()?.issueId;
    if (!issueId || !this._cfg) return;
    const targetKey = `${noteId ?? 'issue'}:${name}`;
    if (this.reactionInFlight()) return;
    const current = this.reactionGroups(noteId).find((group) => group.name === name);
    this.reactionInFlight.set(targetKey);
    try {
      if (current?.currentUserAwardId != null) {
        await firstValueFrom(
          this._gitlabApi.deleteIssueAwardEmoji$(
            issueId,
            current.currentUserAwardId,
            this._cfg,
            noteId,
          ),
        );
      } else {
        await firstValueFrom(
          this._gitlabApi.addIssueAwardEmoji$(issueId, name, this._cfg, noteId),
        );
      }
      await this._reloadReactions(noteId);
    } catch (err) {
      IssueLog.err('GitLab emoji reaction failed', err);
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.GITLAB.WORKSPACE.REACTION_FAILED,
      });
    } finally {
      this.reactionInFlight.set(null);
    }
  }

  relationLabel(linkType: GitlabIssueLinkType): string {
    if (linkType === 'blocks') return T.F.GITLAB.WORKSPACE.BLOCKS;
    if (linkType === 'is_blocked_by') return T.F.GITLAB.WORKSPACE.BLOCKED_BY;
    return T.F.GITLAB.WORKSPACE.RELATES_TO;
  }

  private async _loadWorkspace(task: Task): Promise<void> {
    const generation = ++this._loadGeneration;
    this.isLoading.set(true);
    this.loadError.set(null);
    if (task.issueType !== GITLAB_TYPE || !task.issueProviderId || !task.issueId) {
      this.loadError.set(T.F.GITLAB.WORKSPACE.WORKSPACE_ONLY_GITLAB);
      this.isLoading.set(false);
      return;
    }

    try {
      this._cfg = await firstValueFrom(
        this._issueProviderService.getCfgOnce$(task.issueProviderId, 'GITLAB'),
      );
      const [issueResult, userResult] = await Promise.allSettled([
        this._getWorkspaceIssue(task.issueId, this._cfg),
        firstValueFrom(this._gitlabApi.getCurrentUser$(this._cfg)),
      ]);
      if (generation !== this._loadGeneration) return;
      if (issueResult.status === 'rejected') throw issueResult.reason;
      this.issue.set(issueResult.value);
      this.isDescriptionExpanded.set(false);
      this.titleDraft.set(issueResult.value.title);
      this.descriptionDraft.set(issueResult.value.body ?? '');
      this._currentUsername =
        userResult.status === 'fulfilled' ? userResult.value.username : null;

      await Promise.all([
        this._reloadChildItems(),
        this._reloadLinkedItems(),
        this._reloadDiscussions(),
        this._reloadReactions(),
      ]);
    } catch (err) {
      IssueLog.err('GitLab task workspace load failed', err);
      this.loadError.set(T.F.GITLAB.WORKSPACE.LOAD_ERROR);
    } finally {
      if (generation === this._loadGeneration) this.isLoading.set(false);
    }
  }

  private async _updateIssue(
    changes: Parameters<GitlabApiService['updateIssue$']>[1],
  ): Promise<void> {
    const issueId = this.task()?.issueId;
    if (!issueId || !this._cfg || this.isSaving()) return;
    this.isSaving.set(true);
    try {
      await firstValueFrom(this._gitlabApi.updateIssue$(issueId, changes, this._cfg));
      this.issue.set(await this._getWorkspaceIssue(issueId, this._cfg));
    } catch (err) {
      this._showUpdateError(err);
    } finally {
      this.isSaving.set(false);
    }
  }

  private async _runQuickAction(command: string): Promise<boolean> {
    const issueId = this.task()?.issueId;
    if (!issueId || !this._cfg || this.isSaving()) return false;
    this.isSaving.set(true);
    try {
      await firstValueFrom(this._gitlabApi.postIssueNote$(issueId, command, this._cfg));
      return true;
    } catch (err) {
      this._showUpdateError(err);
      return false;
    } finally {
      this.isSaving.set(false);
    }
  }

  private async _getWorkspaceIssue(
    issueId: string,
    cfg: GitlabCfg,
  ): Promise<GitlabIssue> {
    const [restResult, graphqlResult] = await Promise.allSettled([
      firstValueFrom(this._gitlabApi.getById$(issueId, cfg)),
      firstValueFrom(this._gitlabGraphqlApi.getById$(issueId, cfg)),
    ]);
    if (restResult.status === 'rejected') throw restResult.reason;
    if (graphqlResult.status === 'rejected') {
      IssueLog.warn('GitLab custom status is unavailable', graphqlResult.reason);
      return restResult.value;
    }
    return {
      ...restResult.value,
      status: graphqlResult.value.status,
      workItemGid: graphqlResult.value.workItemGid,
    };
  }

  private async _reloadChildItems(): Promise<void> {
    const issueId = this.task()?.issueId;
    if (!issueId || !this._cfg) return;
    try {
      this.childItems.set(
        await firstValueFrom(this._gitlabGraphqlApi.getChildItems$(issueId, this._cfg)),
      );
      this.areChildItemsUnavailable.set(false);
    } catch (err) {
      IssueLog.warn('GitLab child items are unavailable', err);
      this.childItems.set([]);
      this.areChildItemsUnavailable.set(true);
    }
  }

  private async _reloadLinkedItems(): Promise<void> {
    const issueId = this.task()?.issueId;
    if (!issueId || !this._cfg) return;
    try {
      const items = await firstValueFrom(
        this._gitlabGraphqlApi.getLinkedWorkItems$(issueId, this._cfg),
      );
      this.linkedItems.set(items.map((item) => this._mapGqlLinkedItem(item)));
      this.areLinkedItemsUnavailable.set(false);
      return;
    } catch (err) {
      IssueLog.warn('GitLab linked work-item query unavailable; trying REST', err);
    }
    try {
      const links = await firstValueFrom(
        this._gitlabApi.getIssueLinks$(issueId, this._cfg),
      );
      this.linkedItems.set(
        links.map((link) => ({
          key: String(link.issue_link_id),
          title: link.title,
          reference: this._referenceFromIssueUrl(link.web_url, link.iid),
          state: link.state,
          url: link.web_url,
          typeName: 'Issue',
          linkType: link.link_type,
        })),
      );
      this.areLinkedItemsUnavailable.set(false);
    } catch (err) {
      IssueLog.warn('GitLab linked items are unavailable', err);
      this.linkedItems.set([]);
      this.areLinkedItemsUnavailable.set(true);
    }
  }

  private async _reloadDiscussions(): Promise<void> {
    const issueId = this.task()?.issueId;
    if (!issueId || !this._cfg) return;
    try {
      const discussions = await firstValueFrom(
        this._gitlabApi.getIssueDiscussions$(issueId, this._cfg),
      );
      this.discussions.set(discussions);
      await this._reloadAllNoteReactions();
    } catch (err) {
      IssueLog.warn('GitLab discussions are unavailable', err);
      this.discussions.set([]);
    }
  }

  private async _reloadAllNoteReactions(): Promise<void> {
    const noteIds = this.visibleDiscussions().flatMap((discussion) =>
      discussion.notes.map((note) => note.id),
    );
    const next: Record<number, readonly GitlabAwardEmoji[]> = {};
    for (let index = 0; index < noteIds.length; index += 4) {
      const batch = noteIds.slice(index, index + 4);
      const results = await Promise.all(
        batch.map(async (noteId) => {
          try {
            const reactions = await this._fetchReactions(noteId);
            return { noteId, reactions };
          } catch {
            return { noteId, reactions: [] };
          }
        }),
      );
      for (const result of results) next[result.noteId] = result.reactions;
    }
    this.noteReactions.set(next);
  }

  private async _reloadReactions(noteId?: number): Promise<void> {
    const reactions = await this._fetchReactions(noteId);
    if (noteId == null) {
      this.issueReactions.set(reactions);
    } else {
      this.noteReactions.update((current) => ({ ...current, [noteId]: reactions }));
    }
  }

  private async _fetchReactions(noteId?: number): Promise<GitlabAwardEmoji[]> {
    const issueId = this.task()?.issueId;
    if (!issueId || !this._cfg) return [];
    return firstValueFrom(
      noteId == null
        ? this._gitlabApi.getIssueAwardEmoji$(issueId, this._cfg)
        : this._gitlabApi.getIssueNoteAwardEmoji$(issueId, noteId, this._cfg),
    );
  }

  private _mapGqlLinkedItem(item: GitlabGqlLinkedWorkItem): WorkspaceLinkedItem {
    const linkType = item.linkType.toLowerCase();
    const normalizedLinkType: GitlabIssueLinkType =
      linkType === 'blocks'
        ? 'blocks'
        : linkType === 'blocked_by' || linkType === 'is_blocked_by'
          ? 'is_blocked_by'
          : 'relates_to';
    return {
      key: item.linkId,
      title: item.workItem.title,
      reference: item.workItem.reference,
      state: item.workItem.state,
      url: item.workItem.webUrl,
      typeName: item.workItem.workItemType?.name ?? 'Work item',
      linkType: normalizedLinkType,
    };
  }

  private _referenceFromIssueUrl(url: string, iid: number): string {
    try {
      const path = new URL(url).pathname;
      const marker = '/-/issues/';
      const markerIndex = path.indexOf(marker);
      const project = markerIndex >= 0 ? path.slice(1, markerIndex) : '';
      return project ? `${project}#${iid}` : `#${iid}`;
    } catch {
      return `#${iid}`;
    }
  }

  private _showUpdateError(err: unknown): void {
    IssueLog.err('GitLab task workspace update failed', err);
    this._snackService.open({
      type: 'ERROR',
      msg: T.F.GITLAB.WORKSPACE.UPDATE_FAILED,
    });
  }
}
