import { GitlabCommentDraftComponent } from '../gitlab-comment-draft.component';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  OnChanges,
  signal,
  viewChild,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { TranslatePipe } from '@ngx-translate/core';
import { MarkdownComponent } from 'ngx-markdown';
import { firstValueFrom } from 'rxjs';
import { Task } from '../../../../tasks/task.model';
import { IssueProviderService } from '../../../issue-provider.service';
import { GitlabApiService } from '../gitlab-api/gitlab-api.service';
import { GitlabDiscussion } from '../gitlab-api/gitlab-api-responses';
import { T } from '../../../../../t.const';

@Component({
  selector: 'gitlab-issue-comments',
  templateUrl: './gitlab-issue-comments.component.html',
  styleUrl: './gitlab-issue-comments.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    GitlabCommentDraftComponent,
    DatePipe,
    FormsModule,
    MatButton,
    MatFormField,
    MatLabel,
    MatInput,
    TranslatePipe,
    MarkdownComponent,
  ],
})
export class GitlabIssueCommentsComponent implements OnChanges {
  readonly task = input.required<Task>();
  readonly T = T;
  private readonly _api = inject(GitlabApiService);
  private readonly _providers = inject(IssueProviderService);
  private readonly _injector = inject(Injector);
  private readonly _destroy = inject(DestroyRef);
  private readonly _editor = viewChild<ElementRef<HTMLTextAreaElement>>('editor');
  private readonly _drafts = new Map<string, string>();
  private _loadedKey = '';
  private _loadVersion = 0;
  readonly contextKey = computed(
    () => `${this.task().issueProviderId}|${this.task().issueId}`,
  );
  readonly threads = signal<readonly GitlabDiscussion[]>([]);
  readonly showEarlier = signal(false);
  readonly visibleThreads = computed(() =>
    this.showEarlier() ? this.threads() : this.threads().slice(-5),
  );
  readonly isLoading = signal(false);
  private readonly _postingKeys = signal<ReadonlySet<string>>(new Set());
  readonly isPosting = computed(() => this._postingKeys().has(this.contextKey()));
  readonly loadError = signal(false);
  readonly postError = signal(false);
  readonly editorOpen = signal(false);
  readonly replyTo = signal<string | null>(null);
  readonly draft = signal('');

  ngOnChanges(): void {
    if (this._loadedKey === this.contextKey()) return;
    this._loadedKey = this.contextKey();
    this.threads.set([]);
    this.editorOpen.set(false);
    this.replyTo.set(null);
    this.draft.set('');
    this.showEarlier.set(false);
    this.postError.set(false);
    void this.refresh();
  }

  async refresh(): Promise<void> {
    const task = this.task();
    const key = this.contextKey();
    const version = ++this._loadVersion;
    this.isLoading.set(true);
    this.loadError.set(false);
    try {
      if (!task.issueId || !task.issueProviderId) throw new Error('No linked issue');
      const cfg = await firstValueFrom(
        this._providers.getCfgOnce$(task.issueProviderId, 'GITLAB'),
      );
      const discussions = await firstValueFrom(
        this._api.getIssueDiscussions$(task.issueId, cfg),
      );
      if (
        this._destroy.destroyed ||
        key !== this.contextKey() ||
        version !== this._loadVersion
      )
        return;
      this.threads.set(
        discussions
          .map((thread) => ({
            ...thread,
            notes: thread.notes.filter((note) => !note.system),
          }))
          .filter((thread) => thread.notes.length)
          .sort((a, b) => a.notes[0].created_at.localeCompare(b.notes[0].created_at)),
      );
    } catch {
      if (
        !this._destroy.destroyed &&
        key === this.contextKey() &&
        version === this._loadVersion
      )
        this.loadError.set(true);
    } finally {
      if (
        !this._destroy.destroyed &&
        key === this.contextKey() &&
        version === this._loadVersion
      )
        this.isLoading.set(false);
    }
  }

  compose(discussionId: string | null = null): void {
    if (this.isPosting()) return;
    this.replyTo.set(discussionId);
    this.draft.set(this._drafts.get(this._draftKey()) ?? '');
    this.editorOpen.set(true);
    this.postError.set(false);
    afterNextRender(() => this._editor()?.nativeElement.focus(), {
      injector: this._injector,
    });
  }

  setDraft(value: string): void {
    this.draft.set(value);
    this._drafts.set(this._draftKey(), value);
  }

  async post(): Promise<void> {
    const body = this.draft().trim();
    const task = this.task();
    if (!body || this.isPosting() || !task.issueId || !task.issueProviderId) return;
    const key = this.contextKey();
    const draftKey = this._draftKey();
    const discussionId = this.replyTo();
    this._postingKeys.update((keys) => new Set([...keys, key]));
    this.postError.set(false);
    try {
      const cfg = await firstValueFrom(
        this._providers.getCfgOnce$(task.issueProviderId, 'GITLAB'),
      );
      if (this._destroy.destroyed || key !== this.contextKey()) return;
      await firstValueFrom(
        discussionId
          ? this._api.replyToIssueDiscussion$(task.issueId, discussionId, body, cfg)
          : this._api.startIssueDiscussion$(task.issueId, body, cfg),
      );
      this._drafts.delete(draftKey);
      if (!this._destroy.destroyed && key === this.contextKey()) {
        this.draft.set('');
        this.editorOpen.set(false);
        await this.refresh();
      }
    } catch {
      if (!this._destroy.destroyed && key === this.contextKey()) this.postError.set(true);
    } finally {
      this._postingKeys.update((keys) => {
        const updated = new Set(keys);
        updated.delete(key);
        return updated;
      });
    }
  }

  private _draftKey(): string {
    return `${this.contextKey()}|${this.replyTo() ?? 'new'}`;
  }
}
