import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  Injector,
  input,
  OnChanges,
  output,
  signal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { MarkdownComponent } from 'ngx-markdown';
import { IS_ELECTRON_TOKEN } from '../../../../app.constants';
import { T } from '../../../../t.const';
import { Task } from '../../../tasks/task.model';
import { CodexIssueCommentDraft } from '../../../../../../electron/shared-with-frontend/codex-planning.model';
import { GitlabCommentDraftService } from './gitlab-comment-draft.service';

@Component({
  selector: 'gitlab-comment-draft',
  imports: [MatButton, TranslatePipe, MarkdownComponent],
  templateUrl: './gitlab-comment-draft.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [':host { display: block; overflow-wrap: anywhere; }'],
})
export class GitlabCommentDraftComponent implements OnChanges {
  readonly task = input.required<Task>();
  readonly draft = input('');
  readonly replyTo = input<string | null>(null);
  readonly disabled = input(false);
  readonly useDraft = output<string>();
  readonly desktop = inject(IS_ELECTRON_TOKEN);
  readonly T = T;
  readonly pending = signal(false);
  readonly progress = signal('');
  readonly result = signal<CodexIssueCommentDraft | null>(null);
  readonly error = signal('');
  private readonly _injector = inject(Injector);
  private readonly _translate = inject(TranslateService);
  private readonly _destroy = inject(DestroyRef);
  private _controller: AbortController | null = null;
  private _requestId: string | null = null;
  private _context = '';
  constructor() {
    this._destroy.onDestroy(() => this.cancel());
  }
  ngOnChanges(): void {
    const key = `${this.task().issueProviderId}|${this.task().issueId}|${this.replyTo()}`;
    if (key !== this._context) {
      this._context = key;
      this.cancel();
      this.result.set(null);
      this.error.set('');
    }
  }
  async generate(): Promise<void> {
    if (!this.desktop || this.pending() || this.disabled()) return;
    const controller = new AbortController();
    const requestId = crypto.randomUUID();
    this._controller = controller;
    this._requestId = requestId;
    this.pending.set(true);
    this.error.set('');
    this.result.set(null);
    this.progress.set(this._translate.instant(T.F.GITLAB.COMMENT_AI.PREPARING));
    const unsubscribe = window.ea?.codexPlanning?.onChatProgress((progress) => {
      if (controller.signal.aborted) return;
      this.progress.set(
        progress.phase === 'source'
          ? this._translate.instant(T.F.PLANNER.CODEX.CHAT_PROGRESS_SOURCE, {
              source: progress.source ?? 'connected sources',
            })
          : this._translate.instant(
              progress.phase === 'writing'
                ? T.F.GITLAB.COMMENT_AI.WRITING
                : T.F.GITLAB.COMMENT_AI.RESEARCHING,
            ),
      );
    });
    try {
      const result = await this._injector
        .get(GitlabCommentDraftService)
        .draft(this.task(), this.draft(), this.replyTo(), requestId, controller.signal);
      if (!controller.signal.aborted && !this._destroy.destroyed) this.result.set(result);
    } catch (error) {
      if (!controller.signal.aborted && !this._destroy.destroyed)
        this.error.set(
          error instanceof Error
            ? error.message
            : this._translate.instant(T.F.GITLAB.COMMENT_AI.ERROR),
        );
    } finally {
      unsubscribe?.();
      if (this._controller === controller) {
        this._controller = null;
        this._requestId = null;
        this.pending.set(false);
      }
    }
  }
  cancel(): void {
    this._controller?.abort();
    if (this._requestId && this.desktop)
      void window.ea?.codexPlanning?.cancel(this._requestId).catch(() => undefined);
    this._controller = null;
    this._requestId = null;
    this.pending.set(false);
  }
  accept(): void {
    if (!this.disabled() && !this.pending() && this.result()) {
      this.useDraft.emit(this.result()!.comment);
      this.result.set(null);
    }
  }
}
