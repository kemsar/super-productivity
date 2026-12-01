import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injector,
  OnChanges,
  SimpleChanges,
  input,
  output,
  signal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { GitlabIssue } from './gitlab-issue.model';
import { Task } from '../../../tasks/task.model';
import { T } from '../../../../t.const';
import { GitlabAssignToMeService } from './gitlab-assign-to-me.service';

@Component({
  selector: 'gitlab-assign-to-me',
  imports: [MatButton, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@if (canAssign()) {
      <button
        mat-button
        type="button"
        [disabled]="pending()"
        (click)="$event.stopPropagation(); assign()"
      >
        {{
          (pending()
            ? T.F.GITLAB.ASSIGNMENT.ASSIGNING
            : T.F.GITLAB.ASSIGNMENT.ASSIGN_TO_ME
          ) | translate
        }}
      </button>
    }
    @if (message()) {
      <span role="status">{{ message() | translate }}</span>
    }`,
})
export class GitlabAssignToMeComponent implements OnChanges {
  readonly task = input.required<Task>();
  readonly issue = input<GitlabIssue | null>(null);
  readonly assigned = output<void>();
  private readonly _resolved = signal(false);
  readonly T = T;
  readonly canAssign = computed(() => {
    const issue = this.issue();
    const assignees = issue
      ? (issue.assignees ?? (issue.assignee ? [issue.assignee] : []))
      : this.task().issueAssigneeUsernames;
    return (
      this.task().issueType === 'GITLAB' && assignees?.length === 0 && !this._resolved()
    );
  });
  readonly pending = signal(false);
  readonly message = signal('');
  private readonly _injector = inject(Injector);
  private _context = '';
  ngOnChanges(changes: SimpleChanges): void {
    const context = `${this.task().id}|${this.task().issueProviderId}|${this.task().issueId}`;
    if (context !== this._context || changes['issue']) {
      this._context = context;
      this.message.set('');
      this._resolved.set(false);
    }
  }
  async assign(): Promise<void> {
    if (this.pending() || !this.canAssign()) return;
    this.pending.set(true);
    this.message.set('');
    const id = this.task().id;
    try {
      const outcome = await this._injector
        .get(GitlabAssignToMeService)
        .assign(this.task());
      if (id === this.task().id) {
        this._resolved.set(true);
        this.message.set(
          outcome === 'assigned'
            ? T.F.GITLAB.ASSIGNMENT.ASSIGNED
            : T.F.GITLAB.ASSIGNMENT.ALREADY_ASSIGNED,
        );
        this.assigned.emit();
      }
    } catch {
      if (id === this.task().id) this.message.set(T.F.GITLAB.ASSIGNMENT.ERROR);
    } finally {
      this.pending.set(false);
    }
  }
}
