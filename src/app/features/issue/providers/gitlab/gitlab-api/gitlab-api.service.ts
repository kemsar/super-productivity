import { Injectable, inject } from '@angular/core';
import {
  HttpClient,
  HttpEvent,
  HttpHeaders,
  HttpParams,
  HttpRequest,
} from '@angular/common/http';
import queryString from 'query-string';
import { EMPTY, Observable, of } from 'rxjs';
import { SnackService } from 'src/app/core/snack/snack.service';

import { GitlabCfg, GitlabSourceMode } from '../gitlab.model';
import {
  GitlabAwardEmoji,
  GitlabDiscussion,
  GitlabOriginalEpic,
  GitlabIssueLink,
  GitlabOriginalComment,
  GitlabOriginalGroupProject,
  GitlabOriginalIssue,
  GitlabOriginalSubgroup,
  GitlabOriginalUser,
} from './gitlab-api-responses';
import { GITLAB_API_BASE_URL } from '../gitlab.const';
import { T } from 'src/app/t.const';
import {
  catchError,
  expand,
  filter,
  map,
  mergeAll,
  mergeMap,
  reduce,
  take,
} from 'rxjs/operators';
import { GitlabIssue } from '../gitlab-issue.model';
import {
  getPartsFromGitlabIssueId,
  mapGitlabIssue,
  mapGitlabIssueToSearchResult,
} from '../gitlab-issue-map.util';
import { SearchResultItem } from '../../../issue.model';
import { GITLAB_TYPE, ISSUE_PROVIDER_HUMANIZED } from '../../../issue.const';
import { assertTruthy } from '../../../../../util/assert-truthy';
import { handleIssueProviderHttpError$ } from '../../../handle-issue-provider-http-error';

@Injectable({
  providedIn: 'root',
})
export class GitlabApiService {
  private _snackService = inject(SnackService);
  private _http = inject(HttpClient);

  getById$(id: string, cfg: GitlabCfg, includeComments = true): Observable<GitlabIssue> {
    return this._sendIssuePaginatedRequest$(
      {
        url: this._issueApiLink(cfg, id),
      },
      cfg,
    ).pipe(
      mergeAll(),
      mergeMap((issue: GitlabIssue) => {
        return includeComments ? this.getIssueWithComments$(issue, cfg) : of(issue);
      }),
    );
  }

  private _getSourceMode(cfg: GitlabCfg): GitlabSourceMode {
    return cfg.sourceMode || 'project';
  }

  private getScopeParam(cfg: GitlabCfg): string {
    // The top-level /issues endpoint always defaults scope to created_by_me
    // for authenticated users, which is the wrong default for "all issues
    // assigned to me across the instance" — force assigned_to_me instead.
    if (this._getSourceMode(cfg) === 'all-assigned') {
      return '&scope=assigned_to_me';
    }
    if (cfg.scope) {
      return `&scope=${cfg.scope}`;
    }
    return '';
  }

  private getCustomFilterParam(cfg: GitlabCfg): string {
    if (cfg.filter) {
      // The filter is a raw query fragment (`key=val&key2=val2`), so only the
      // fragment delimiter is escaped: a literal "#" (e.g. a `C#` label) would
      // otherwise cut off every parameter after it (#10151).
      return `&${cfg.filter.replace(/#/g, '%23')}`;
    } else {
      return '';
    }
  }

  // TODO more efficient to do it like this
  // getByIds$(ids: string[] | number[], cfg: GitlabCfg): Observable<GitlabIssue[]> {
  //   const queryParams = 'iids[]=' + ids.join('&iids[]=');
  //   // const PARAMS_COUNT = 59; // Can't send more than 59 issue id For some reason it returns 502 bad gateway
  //   return this._sendIssuePaginatedRequest$(
  //     {
  //       url: `${this._apiLink(cfg)}/issues?${queryParams}${this.getScopeParam(
  //         cfg,
  //       )}${this.getCustomFilterParam(cfg)}`,
  //     },
  //     cfg,
  //   ).pipe(
  //     mergeMap((issues: GitlabIssue[]) => {
  //       if (issues && issues.length) {
  //         return forkJoin([
  //           ...issues.map((issue) => this.getIssueWithComments$(issue, cfg)),
  //         ]);
  //       } else {
  //         return of([]);
  //       }
  //     }),
  //   );
  // }

  getIssueWithComments$(issue: GitlabIssue, cfg: GitlabCfg): Observable<GitlabIssue> {
    return this._getIssueComments$(issue, cfg).pipe(
      map((comments) => {
        return {
          ...issue,
          comments,
          commentsNr: comments.length,
        };
      }),
    );
  }

  searchIssueInProject$(
    searchText: string,
    cfg: GitlabCfg,
  ): Observable<SearchResultItem[]> {
    if (!this._isValidSettings(cfg)) {
      return EMPTY;
    }
    // NOTE: only the first page is fetched and issue comments are intentionally NOT
    // loaded here. The search dropdown only needs id + title (the comment count already
    // rides along via user_notes_count, and full notes are re-fetched in the detail view
    // via getById$). A broad or empty search term can match thousands of issues, so
    // paginating through all of them and then firing a /notes request per issue produced a
    // burst of thousands of requests that GitLab rate-limited with a 429 — see #9034.
    return this._sendIssueRequestFirstPage$(
      {
        url: `${this._listIssuesApiLink(cfg)}?search=${encodeURIComponent(searchText)}${this.getScopeParam(
          cfg,
        )}&order_by=updated_at${this.getExtraListParams(
          cfg,
        )}${this.getCustomFilterParam(cfg)}`,
      },
      cfg,
    ).pipe(map((issues) => issues.map(mapGitlabIssueToSearchResult)));
  }

  getProjectIssues$(cfg: GitlabCfg): Observable<GitlabIssue[]> {
    return this._sendIssuePaginatedRequest$(
      {
        url: `${this._listIssuesApiLink(
          cfg,
        )}?state=opened&order_by=updated_at${this.getScopeParam(
          cfg,
        )}${this.getExtraListParams(cfg)}${this.getCustomFilterParam(cfg)}`,
      },
      cfg,
    ).pipe(take(1));
  }

  /**
   * Portfolio planning deliberately scans the complete configured project or
   * group, independent of the provider's day-to-day import filter. Instance-
   * wide providers remain assigned-to-me to avoid downloading an entire
   * GitLab installation.
   */
  getPlanningIssues$(cfg: GitlabCfg): Observable<GitlabIssue[]> {
    const scope = this._getSourceMode(cfg) === 'all-assigned' ? 'assigned_to_me' : 'all';
    return this._sendIssuePaginatedRequest$(
      {
        url: `${this._listIssuesApiLink(cfg)}?state=opened&scope=${scope}&order_by=updated_at&sort=desc${this.getExtraListParams(cfg)}`,
      },
      cfg,
    ).pipe(take(1));
  }

  /**
   * Epics are group-scoped and unavailable on some tiers. The planning
   * collector treats errors as a capability gap and continues with issues,
   * milestones, and local tasks.
   */
  getGroupEpics$(
    groupIdOrPath: string,
    cfg: GitlabCfg,
  ): Observable<GitlabOriginalEpic[]> {
    const groupURL = assertTruthy(groupIdOrPath).toString().replace(/\//gi, '%2F');
    return this._sendPaginatedRequest$(
      {
        url: `${this._baseApiLink(cfg)}/groups/${groupURL}/epics?state=opened&include_descendant_groups=true`,
      },
      cfg,
    ).pipe(
      take(1),
      map((epics: GitlabOriginalEpic[]) => epics ?? []),
    );
  }

  /**
   * Lists direct subgroups of the configured group. Callers recurse manually
   * to build the full tree (per-level enables partial-failure tolerance —
   * we can still create SP folders for the levels that loaded successfully).
   */
  getGroupSubgroups$(
    groupIdOrPath: string,
    cfg: GitlabCfg,
  ): Observable<GitlabOriginalSubgroup[]> {
    const groupURL = assertTruthy(groupIdOrPath).toString().replace(/\//gi, '%2F');
    return this._sendPaginatedRequest$(
      {
        url: `${this._baseApiLink(cfg)}/groups/${groupURL}/subgroups?order_by=path&sort=asc`,
      },
      cfg,
    ).pipe(
      take(1),
      map((groups: GitlabOriginalSubgroup[]) => groups || []),
    );
  }

  /**
   * Lists projects directly under the given group. `include_subgroups=false`
   * because the recursive walk is driven by getGroupSubgroups$ — this keeps
   * the "which project belongs to which subgroup" information intact for the
   * SP folder-tree build (which the flat subgroup-inclusive endpoint loses).
   */
  getGroupProjects$(
    groupIdOrPath: string,
    cfg: GitlabCfg,
  ): Observable<GitlabOriginalGroupProject[]> {
    const groupURL = assertTruthy(groupIdOrPath).toString().replace(/\//gi, '%2F');
    return this._sendPaginatedRequest$(
      {
        url: `${this._baseApiLink(cfg)}/groups/${groupURL}/projects?archived=false&order_by=path&sort=asc&include_subgroups=false`,
      },
      cfg,
    ).pipe(
      take(1),
      map((projects: GitlabOriginalGroupProject[]) => projects || []),
    );
  }

  /**
   * POST /projects/:project/issues/:iid/notes — attaches a plain-text
   * comment (GitLab calls them "notes"). Used by the bulk-edit "Add
   * comment" action (issue #16 phase 4) and the comments dialog
   * (issue #19). `isInternal` maps to GitLab's `internal` note flag,
   * which flags a note as visible to project members only (formerly
   * `confidential`; both names accepted by the API for BC).
   */
  postIssueNote$(
    issueId: string,
    body: string,
    cfg: GitlabCfg,
    isInternal: boolean = false,
  ): Observable<unknown> {
    return this._sendRawRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/notes`,
        method: 'POST',
        data: isInternal ? { body, internal: true } : { body },
      },
      cfg,
    );
  }

  getIssueDiscussions$(issueId: string, cfg: GitlabCfg): Observable<GitlabDiscussion[]> {
    return this._sendPaginatedRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/discussions`,
      },
      cfg,
    ).pipe(map((discussions: GitlabDiscussion[]) => discussions ?? []));
  }

  startIssueDiscussion$(
    issueId: string,
    body: string,
    cfg: GitlabCfg,
  ): Observable<unknown> {
    return this._sendRawRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/discussions`,
        method: 'POST',
        data: { body },
      },
      cfg,
    );
  }

  replyToIssueDiscussion$(
    issueId: string,
    discussionId: string,
    body: string,
    cfg: GitlabCfg,
  ): Observable<unknown> {
    return this._sendRawRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/discussions/${discussionId}/notes`,
        method: 'POST',
        data: { body },
      },
      cfg,
    );
  }

  updateIssueDiscussionNote$(
    issueId: string,
    discussionId: string,
    noteId: number,
    body: string,
    cfg: GitlabCfg,
  ): Observable<unknown> {
    return this._sendRawRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/discussions/${discussionId}/notes/${noteId}`,
        method: 'PUT',
        data: { body },
      },
      cfg,
    );
  }

  deleteIssueDiscussionNote$(
    issueId: string,
    discussionId: string,
    noteId: number,
    cfg: GitlabCfg,
  ): Observable<unknown> {
    return this._sendRawRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/discussions/${discussionId}/notes/${noteId}`,
        method: 'DELETE',
      },
      cfg,
    );
  }

  getIssueLinks$(issueId: string, cfg: GitlabCfg): Observable<GitlabIssueLink[]> {
    return this._sendPaginatedRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/links`,
      },
      cfg,
    ).pipe(map((links: GitlabIssueLink[]) => links ?? []));
  }

  getIssueAwardEmoji$(issueId: string, cfg: GitlabCfg): Observable<GitlabAwardEmoji[]> {
    return this._sendPaginatedRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/award_emoji`,
      },
      cfg,
    ).pipe(map((emoji: GitlabAwardEmoji[]) => emoji ?? []));
  }

  getIssueNoteAwardEmoji$(
    issueId: string,
    noteId: number,
    cfg: GitlabCfg,
  ): Observable<GitlabAwardEmoji[]> {
    return this._sendPaginatedRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/notes/${noteId}/award_emoji`,
      },
      cfg,
    ).pipe(map((emoji: GitlabAwardEmoji[]) => emoji ?? []));
  }

  addIssueAwardEmoji$(
    issueId: string,
    name: string,
    cfg: GitlabCfg,
    noteId?: number,
  ): Observable<unknown> {
    const notePath = noteId == null ? '' : `/notes/${noteId}`;
    return this._sendRawRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}${notePath}/award_emoji`,
        method: 'POST',
        data: { name },
      },
      cfg,
    );
  }

  deleteIssueAwardEmoji$(
    issueId: string,
    awardId: number,
    cfg: GitlabCfg,
    noteId?: number,
  ): Observable<unknown> {
    const notePath = noteId == null ? '' : `/notes/${noteId}`;
    return this._sendRawRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}${notePath}/award_emoji/${awardId}`,
        method: 'DELETE',
      },
      cfg,
    );
  }

  getCurrentUser$(cfg: GitlabCfg): Observable<GitlabOriginalUser> {
    return this._sendRawRequest$(
      {
        url: `${this._baseApiLink(cfg)}/user`,
      },
      cfg,
    ).pipe(map((res) => (res as { body: GitlabOriginalUser }).body));
  }

  /**
   * PUT /projects/:project/issues/:iid/notes/:note_id — edits an existing
   * note's body. GitLab only allows the note's author (or a project
   * maintainer) to update; other callers get a 403. The `internal` flag
   * is immutable server-side, so this endpoint only takes `body`.
   */
  updateIssueNote$(
    issueId: string,
    noteId: number,
    body: string,
    cfg: GitlabCfg,
  ): Observable<unknown> {
    return this._sendRawRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/notes/${noteId}`,
        method: 'PUT',
        data: { body },
      },
      cfg,
    );
  }

  /**
   * POST /projects/:projectRef/issues — creates a new issue in the given
   * GitLab project. `projectRef` may be a numeric ID or a URL-encoded
   * namespace path (`group/subgroup/repo`). Returns the raw response so
   * the caller can extract `references.full` (the `<path>#<iid>` id
   * format SP uses everywhere) plus the numeric iid for the task-title
   * prefix. Used by the two-way-sync auto-create effect (issue #26).
   */
  createIssue$(
    projectRef: string,
    body: {
      title: string;
      description?: string;
      due_date?: string;
      labels?: string;
      assignee_ids?: number[];
      milestone_id?: number;
    },
    cfg: GitlabCfg,
  ): Observable<GitlabOriginalIssue> {
    const projectURL = projectRef.replace(/\//gi, '%2F');
    return this._sendRawRequest$(
      {
        url: `${this._baseApiLink(cfg)}/projects/${projectURL}/issues`,
        method: 'POST',
        data: body,
      },
      cfg,
    ).pipe(map((res) => (res as any).body as GitlabOriginalIssue));
  }

  /**
   * GET /users?search=<q> — fuzzy user search across username, name, and
   * email. Returns up to `perPage` matches, order defined by GitLab (best
   * matches typically first). Used by the quick-add overlay's `@`
   * autocomplete dropdown (#19) — the exact-match variant below is for
   * the auto-create resolver which needs a strict username match.
   */
  searchUsers$(
    query: string,
    cfg: GitlabCfg,
    perPage: number = 8,
  ): Observable<{ id: number; username: string; name?: string }[]> {
    return this._sendRawRequest$(
      {
        url: `${this._baseApiLink(cfg)}/users`,
        params: { search: query, per_page: String(perPage) },
      },
      cfg,
    ).pipe(
      map((res) => {
        const list = (res as any).body as
          | { id: number; username: string; name?: string }[]
          | null;
        return Array.isArray(list) ? list : [];
      }),
    );
  }

  /**
   * GET /users?username=<u> — resolves a GitLab username to its numeric
   * user id (needed for `assignee_ids` on POST /issues). GitLab returns
   * an array; a strict username match yields a single element. Returns
   * `null` if there's no match — the caller decides whether an unresolved
   * assignee is a hard error or a warning.
   *
   * Used by the quick-add auto-create flow (#19) so `@kevin` on a task
   * title translates into a real assignment when the issue lands.
   */
  searchUserByUsername$(
    username: string,
    cfg: GitlabCfg,
  ): Observable<{ id: number; username: string; name?: string } | null> {
    return this._sendRawRequest$(
      {
        url: `${this._baseApiLink(cfg)}/users`,
        params: { username },
      },
      cfg,
    ).pipe(
      map((res) => {
        const list = (res as any).body as
          | { id: number; username: string; name?: string }[]
          | null;
        if (!Array.isArray(list) || list.length === 0) return null;
        // The username param is an exact match on GitLab's side, but we
        // guard against a case-difference-only response by picking the
        // strictly-matching entry when one exists — otherwise fall back
        // to the first result (GitLab occasionally returns the deleted
        // "ghost" user for unknown handles, which won't match here).
        const lowered = username.toLowerCase();
        const exact = list.find((u) => u.username.toLowerCase() === lowered);
        return exact ?? list[0];
      }),
    );
  }

  /**
   * GET /projects/:ref/milestones — lists all (active + closed) milestones
   * on the given project. Used by #19's `##` autocomplete dropdown so the
   * overlay can show the whole set at open and filter client-side by the
   * user's typed prefix. Includes closed milestones deliberately —
   * retroactively attaching a task to a past release is a legitimate
   * flow (matches the reuse-existing behavior of `findMilestoneByTitle$`).
   */
  listMilestones$(
    projectRef: string,
    cfg: GitlabCfg,
  ): Observable<{ id: number; iid: number; title: string; state: string }[]> {
    const projectURL = projectRef.replace(/\//gi, '%2F');
    return this._sendRawRequest$(
      {
        url: `${this._baseApiLink(cfg)}/projects/${projectURL}/milestones`,
      },
      cfg,
    ).pipe(
      map((res) => {
        const list = (res as any).body as
          | { id: number; iid: number; title: string; state: string }[]
          | null;
        return Array.isArray(list) ? list : [];
      }),
    );
  }

  /**
   * GET /projects/:ref/labels — the labels available to the project (names
   * only). Used by the quick-add overlay's `#` autocomplete dropdown (#19).
   * `include_ancestor_groups=true` is set explicitly so group labels appear
   * (older GitLab defaults it to false, which hides everything but the few
   * project-level labels). `per_page=100` is GitLab's max; the first page is
   * ample for a prefix-typing dropdown (filtered client-side) — projects with
   * >100 labels would drop the tail, which is an acceptable cap here.
   */
  listLabels$(projectRef: string, cfg: GitlabCfg): Observable<{ name: string }[]> {
    const projectURL = projectRef.replace(/\//gi, '%2F');
    return this._sendRawRequest$(
      {
        url: `${this._baseApiLink(cfg)}/projects/${projectURL}/labels`,
        params: { per_page: '100', include_ancestor_groups: 'true' },
      },
      cfg,
    ).pipe(
      map((res) => {
        const list = (res as any).body as { name: string }[] | null;
        return Array.isArray(list) ? list : [];
      }),
    );
  }

  /**
   * GET /projects/:ref/milestones?title=<t> — finds an existing milestone
   * by exact title, or returns null. Used by #19's quick-add flow to
   * decide whether to POST a new milestone (create-if-missing) vs.
   * reuse an existing one.
   *
   * GitLab returns the milestone list including closed ones by default —
   * we don't filter to state=active because reopening a shipped
   * milestone on the SP side and dropping a task into it is a legitimate
   * flow (retro-attaching a task to a past release).
   */
  findMilestoneByTitle$(
    projectRef: string,
    title: string,
    cfg: GitlabCfg,
  ): Observable<{ id: number; iid: number; title: string; state: string } | null> {
    const projectURL = projectRef.replace(/\//gi, '%2F');
    return this._sendRawRequest$(
      {
        url: `${this._baseApiLink(cfg)}/projects/${projectURL}/milestones`,
        params: { title },
      },
      cfg,
    ).pipe(
      map((res) => {
        const list = (res as any).body as
          | { id: number; iid: number; title: string; state: string }[]
          | null;
        if (!Array.isArray(list) || list.length === 0) return null;
        // `title` is a case-sensitive exact match server-side; belt-and-
        // suspenders on our end with a case-insensitive equality check
        // so `##v2` vs `##V2` doesn't create a phantom duplicate.
        const lowered = title.toLowerCase();
        const exact = list.find((m) => m.title.toLowerCase() === lowered);
        return exact ?? list[0];
      }),
    );
  }

  /**
   * POST /projects/:ref/milestones — creates a new milestone with the
   * given title. Used by #19's create-if-missing flow when
   * `findMilestoneByTitle$` came back empty. Only `title` is populated
   * here; the user can flesh out due dates / description on the GitLab
   * side after the milestone exists.
   */
  createMilestone$(
    projectRef: string,
    title: string,
    cfg: GitlabCfg,
  ): Observable<{ id: number; iid: number; title: string }> {
    const projectURL = projectRef.replace(/\//gi, '%2F');
    return this._sendRawRequest$(
      {
        url: `${this._baseApiLink(cfg)}/projects/${projectURL}/milestones`,
        method: 'POST',
        data: { title },
      },
      cfg,
    ).pipe(map((res) => (res as any).body as { id: number; iid: number; title: string }));
  }

  /**
   * PUT /projects/:projectRef/issues/:iid — updates existing issue fields.
   * The `state_event` param is GitLab's peculiar close/reopen verb (it's
   * NOT `state`); callers translate `isDone: true` → `state_event: 'close'`
   * upstream. Any other body field (title, description, labels, due_date,
   * assignee_ids, milestone_id, etc.) is passed through unchanged.
   */
  updateIssue$(
    issueId: string,
    body: {
      state_event?: 'close' | 'reopen';
      title?: string;
      description?: string;
      due_date?: string | null;
      labels?: string;
      assignee_ids?: number[];
      milestone_id?: number | null;
    },
    cfg: GitlabCfg,
  ): Observable<GitlabOriginalIssue> {
    return this._sendRawRequest$(
      {
        url: this._issueApiLink(cfg, issueId),
        method: 'PUT',
        data: body,
      },
      cfg,
    ).pipe(map((res) => (res as any).body as GitlabOriginalIssue));
  }

  /**
   * DELETE /projects/:project/issues/:iid/notes/:note_id — removes a
   * note. Same permission rules as edit: author or maintainer only.
   */
  deleteIssueNote$(issueId: string, noteId: number, cfg: GitlabCfg): Observable<unknown> {
    return this._sendRawRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/notes/${noteId}`,
        method: 'DELETE',
      },
      cfg,
    );
  }

  addTimeSpentToIssue$(
    issueId: string,
    // NOTE: duration format is without space, e.g.: 1h23m
    duration: string,
    cfg: GitlabCfg,
  ): Observable<unknown> {
    /* {
    human_time_estimate: null | string;
    human_total_time_spent: null | string;
    time_estimate: null | number;
    total_time_spent: null | number;
  }*/

    return this._sendRawRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/add_spent_time`,
        method: 'POST',
        data: {
          duration: duration,
          summary: 'Submitted via Super Productivity on ' + new Date(),
        },
      },
      cfg,
    );
  }

  /**
   * PUT /projects/:project/issues/:iid — updates labels via GitLab's
   * `add_labels` and `remove_labels` comma-separated params. Using these
   * partial params (rather than a full `labels` replace) is safer when the
   * remote issue has labels we don't know about: we only touch the delta
   * the user made in SP. Empty arrays are omitted.
   */
  updateIssueLabels$(
    issueId: string,
    add: string[],
    remove: string[],
    cfg: GitlabCfg,
  ): Observable<unknown> {
    const data: Record<string, string> = {};
    if (add.length > 0) {
      data.add_labels = add.join(',');
    }
    if (remove.length > 0) {
      data.remove_labels = remove.join(',');
    }
    return this._sendRawRequest$(
      {
        url: this._issueApiLink(cfg, issueId),
        method: 'PUT',
        data,
      },
      cfg,
    );
  }

  getTimeTrackingStats$(
    issueId: string,
    cfg: GitlabCfg,
  ): Observable<{
    human_time_estimate: null | string;
    human_total_time_spent: null | string;
    time_estimate: null | number;
    total_time_spent: null | number;
  }> {
    return this._sendRawRequest$(
      {
        url: `${this._issueApiLink(cfg, issueId)}/time_stats`,
      },
      cfg,
    ).pipe(map((res) => (res as any).body));
  }

  private _getIssueComments$(
    issue: GitlabIssue,
    cfg: GitlabCfg,
  ): Observable<GitlabOriginalComment[]> {
    if (!this._isValidSettings(cfg)) {
      return EMPTY;
    }
    return this._sendPaginatedRequest$(
      {
        url: `${issue.links.self}/notes?sort=asc&order_by=updated_at`,
      },
      cfg,
    ).pipe(
      map((comments: GitlabOriginalComment[]) => {
        return comments ? comments : [];
      }),
    );
  }

  private _isValidSettings(cfg: GitlabCfg): boolean {
    if (cfg) {
      const mode = this._getSourceMode(cfg);
      if (mode === 'project' && cfg.project && cfg.project.length > 0) {
        return true;
      }
      if (mode === 'group' && cfg.group && cfg.group.length > 0) {
        return true;
      }
      if (mode === 'all-assigned') {
        return true;
      }
    }
    this._snackService.open({
      type: 'ERROR',
      msg: T.F.ISSUE.S.ERR_NOT_CONFIGURED,
      translateParams: {
        issueProviderName: ISSUE_PROVIDER_HUMANIZED[GITLAB_TYPE],
      },
    });
    return false;
  }

  private _sendIssuePaginatedRequest$(
    params: HttpRequest<string> | any,
    cfg: GitlabCfg,
  ): Observable<GitlabIssue[]> {
    return this._sendPaginatedRequest$(params, cfg).pipe(
      map((issues: GitlabOriginalIssue[]) =>
        issues ? issues.map((issue) => mapGitlabIssue(issue, cfg)) : [],
      ),
    );
  }

  // Fetches only the first page of issues (no x-next-page follow-up) and maps the raw
  // response body straight to GitlabIssue[]. Used for search, where fetching every page is
  // both unnecessary and a rate-limit risk on large projects (see searchIssueInProject$).
  private _sendIssueRequestFirstPage$(
    params: HttpRequest<string> | any,
    cfg: GitlabCfg,
  ): Observable<GitlabIssue[]> {
    return this._sendPaginatedRequestImpl$(params, cfg, 1).pipe(
      map((res: any) => {
        const issues: GitlabOriginalIssue[] = res && res.body ? res.body : [];
        return issues.map((issue) => mapGitlabIssue(issue, cfg));
      }),
    );
  }

  private _sendPaginatedRequest$(
    params: HttpRequest<string> | any,
    cfg: GitlabCfg,
  ): Observable<any> {
    return this._sendPaginatedRequestImpl$(params, cfg, 1).pipe(
      expand((res: any) => {
        if (res && res.body && res.headers) {
          const headers: HttpHeaders = res.headers;
          const next_page = headers.get('x-next-page');
          if (next_page) {
            return this._sendPaginatedRequestImpl$(params, cfg, Number(next_page));
          }
        }
        return EMPTY;
      }),
      reduce((acc, res) => acc.concat(res.body), []),
    );
  }

  private _sendPaginatedRequestImpl$(
    params: HttpRequest<string> | any,
    cfg: GitlabCfg,
    page: number,
  ): Observable<any> {
    const parsedUrl = queryString.parseUrl(params.url);
    params.url = queryString.stringifyUrl({
      url: parsedUrl.url,
      query: {
        ...parsedUrl.query,
        per_page: 100,
        page: page,
      },
    });
    return this._sendRawRequest$(params, cfg);
  }

  private _sendRawRequest$(
    params: HttpRequest<string> | any,
    cfg: GitlabCfg,
  ): Observable<HttpEvent<unknown>> {
    this._isValidSettings(cfg);

    const p: HttpRequest<any> | any = {
      ...params,
      method: params.method || 'GET',
      headers: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        ...(cfg.token ? { 'PRIVATE-TOKEN': cfg.token } : {}),
        ...(params.headers ? params.headers : {}),
      },
    };

    const bodyArg = params.data ? [params.data] : [];

    const allArgs = [
      ...bodyArg,
      {
        headers: new HttpHeaders(p.headers),
        params: new HttpParams({ fromObject: p.params }),
        reportProgress: false,
        observe: 'response',
        responseType: params.responseType,
      },
    ];
    // NOTE: DO NOT LOG allArgs - contains PRIVATE-TOKEN in headers

    const req = new HttpRequest(p.method, p.url, ...allArgs);

    return this._http.request(req).pipe(
      // Filter out HttpEventType.Sent (type: 0) events to only process actual responses
      filter((res) => !(res === Object(res) && res.type === 0)),
      catchError((err) =>
        handleIssueProviderHttpError$<HttpEvent<unknown>>(
          GITLAB_TYPE,
          this._snackService,
          err,
        ),
      ),
    );
  }

  private _issueApiLink(cfg: GitlabCfg, issueId: string): string {
    const { project, projectIssueId } = getPartsFromGitlabIssueId(issueId);
    return `${this._projectApiLink(cfg, project)}/issues/${projectIssueId}`;
  }

  private _projectApiLink(cfg: GitlabCfg, project: string): string {
    const projectURL = assertTruthy(project).toString().replace(/\//gi, '%2F');
    return `${this._baseApiLink(cfg)}/projects/${projectURL}`;
  }

  /**
   * Endpoint (without query string) that lists issues for the configured
   * source mode:
   *   project      → /projects/:id/issues
   *   group        → /groups/:id/issues  (include_subgroups added by callers via getExtraListParams)
   *   all-assigned → /issues             (scope forced to assigned_to_me via getScopeParam)
   */
  private _listIssuesApiLink(cfg: GitlabCfg): string {
    const mode = this._getSourceMode(cfg);
    const base = this._baseApiLink(cfg);
    if (mode === 'group') {
      const groupURL = assertTruthy(cfg.group).toString().replace(/\//gi, '%2F');
      return `${base}/groups/${groupURL}/issues`;
    }
    if (mode === 'all-assigned') {
      return `${base}/issues`;
    }
    const projectURL = assertTruthy(cfg.project).toString().replace(/\//gi, '%2F');
    return `${base}/projects/${projectURL}/issues`;
  }

  private getExtraListParams(cfg: GitlabCfg): string {
    // include_subgroups so a group config surfaces issues nested arbitrarily
    // deep — the primary use case for group scans is an org with many
    // subgroups (see issue #2). The param is a no-op for other endpoints.
    return this._getSourceMode(cfg) === 'group' ? '&include_subgroups=true' : '';
  }

  private _baseApiLink(cfg: GitlabCfg): string {
    if (cfg.gitlabBaseUrl) {
      const fixedUrl = cfg.gitlabBaseUrl.match(/.*\/$/)
        ? cfg.gitlabBaseUrl
        : `${cfg.gitlabBaseUrl}/`;
      return `${fixedUrl}api/v4`;
    }
    return GITLAB_API_BASE_URL;
  }
}
