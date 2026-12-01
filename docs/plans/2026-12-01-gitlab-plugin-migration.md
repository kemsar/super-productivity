# GitLab plugin migration

Decision recorded 2026-12-01. The fork integrates upstream v20.2.0 while retaining
its native GitLab provider. Move functionality in small contributions and keep
the current workflows available until the plugin passes the parity checks below.

## First contribution

[Upstream PR #12174](https://github.com/super-productivity/super-productivity/pull/12174)
adds opt-in label import to the existing bundled GitLab plugin. It uses the host's
shared tag field mapping and settings, with no new public API, model fields or
dependencies. This is independent of the fork's native label handling.

## Next contributions

1. Compare the retained `pr/plugin-issue-state-status` prototype with the current
   plugin API. Propose lifecycle and custom-status snapshots as a separate change
   only if the existing API cannot express them. Keep issue lifecycle, workflow
   status and local task completion distinct.
2. Port issue assignment and discussion actions through existing plugin surfaces
   where possible. Any required host capability should be generic, optional and
   independently reviewed. Preserve additive assignment, permission errors,
   threaded replies and explicit confirmation through the Post action.
3. Put CU-specific discovery, portfolio planning and AI orchestration in a
   separate extension. Keep the single primary coordinator, per-issue worktrees,
   MCP access and Hive continuity there. General GitLab improvements can continue
   upstream without requiring those workflows. Prototype desktop access through
   the existing `executeNodeScript` permission and consent flow described in the
   [plugin guide](../plugin-development.md). Its five-minute request limit means
   long agent runs need short control requests and separately managed run state.

## Checks before enabling migration

| Area      | Required behavior                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------- |
| Identity  | Existing provider, project and task IDs survive; moved and numeric GitLab project references resolve correctly. |
| Imports   | Concurrent imports, group/project overlap and archived tasks cannot create duplicates.                          |
| Task data | Preserve notes, tracked time, subtasks, repeats, dates, priorities, local tags and label metadata.              |
| Lifecycle | Closed remote issues complete unfinished local tasks; unchanged refreshes preserve completion timestamps.       |
| UI        | Assignment, comments, scoped labels and status controls remain available in all existing detail surfaces.       |
| Portfolio | Group discovery, project mapping and assignee filters retain their current meaning.                             |
| AI        | Planning, inbox review, agent coordination and progress/cancellation keep working with linked issues.           |
| Clients   | Desktop, web and mobile import and synchronize the same task data; desktop-only AI degrades clearly.            |
| Recovery  | Migration is rehearsed on isolated exported data with a recovery copy and explicit rollback procedure.          |

Use the current production file origin and profile throughout the transition.
Provider credentials must remain in their established storage and must not be
copied into task exports or committed files. Migration needs a dedicated review
and end-to-end tests before it becomes the default.
