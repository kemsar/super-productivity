import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Task } from '../../../tasks/task.model';
import { TaskService } from '../../../tasks/task.service';
import { IssueProviderService } from '../../issue-provider.service';
import { GitlabApiService } from './gitlab-api/gitlab-api.service';
import { GitlabGraphqlApiService } from './gitlab-api/gitlab-graphql-api.service';

@Injectable({ providedIn: 'root' })
export class GitlabAssignToMeService {
  private readonly _providers = inject(IssueProviderService);
  private readonly _api = inject(GitlabApiService);
  private readonly _graphql = inject(GitlabGraphqlApiService);
  private readonly _tasks = inject(TaskService);
  private readonly _pending = new Set<string>();

  async assign(task: Task): Promise<'assigned' | 'already-assigned'> {
    if (task.issueType !== 'GITLAB' || !task.issueId || !task.issueProviderId)
      throw new Error('No GitLab issue');
    const key = `${task.issueProviderId}|${task.issueId}`;
    if (this._pending.has(key)) throw new Error('Assignment already in progress');
    this._pending.add(key);
    try {
      const cfg = await firstValueFrom(
        this._providers.getCfgOnce$(task.issueProviderId, 'GITLAB'),
      );
      const issue = await firstValueFrom(this._api.getById$(task.issueId, cfg, false));
      const assignees = issue.assignees ?? (issue.assignee ? [issue.assignee] : []);
      if (assignees.length) {
        this._tasks.update(task.id, {
          issueAssigneeUsernames: assignees.map((user) => user.username),
        });
        return 'already-assigned';
      }
      const user = await firstValueFrom(this._api.getCurrentUser$(cfg));
      if (!user.username) throw new Error('No authenticated GitLab user');
      // Use the freshly resolved URL, including moved projects and numeric providers.
      const match = new URL(issue.html_url).pathname.match(
        /^\/(.+)\/-\/(?:issues|work_items)\/(\d+)\/?$/,
      );
      if (!match) throw new Error('Could not resolve GitLab project');
      const usernames = await firstValueFrom(
        this._graphql.appendAssignee$(
          decodeURIComponent(match[1]),
          match[2],
          user.username,
          cfg,
        ),
      );
      this._tasks.update(task.id, { issueAssigneeUsernames: usernames });
      if (!usernames.includes(user.username))
        throw new Error('Assignment not confirmed by GitLab');
      return 'assigned';
    } finally {
      this._pending.delete(key);
    }
  }
}
