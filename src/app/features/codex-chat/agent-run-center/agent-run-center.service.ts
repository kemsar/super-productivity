import { computed, inject, Injectable, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  CodexAgentRepositoryMapping,
  CodexAgentRunIssue,
  CodexAgentRunOverview,
  CodexAgentRunPlanRequest,
  CodexAgentRunState,
} from '../../../../../electron/shared-with-frontend/codex-planning.model';
import { ProjectService } from '../../project/project.service';
import { Task } from '../../tasks/task.model';
import { TaskService } from '../../tasks/task.service';

export interface AgentRunCandidate extends CodexAgentRunIssue {
  dueDay: string | null;
}

export const isAgentRunEligibleTask = (task: Task): boolean =>
  !task.isDone &&
  !task.parentId &&
  task.issueType === 'GITLAB' &&
  !!task.issueId &&
  !!task.issueProviderId &&
  task.issueId.includes('#');

export const buildAgentRunCandidates = (
  tasks: ReadonlyArray<Task>,
  projects: ReadonlyArray<{ id: string; title: string }>,
): AgentRunCandidate[] => {
  const projectsById = new Map(projects.map((project) => [project.id, project.title]));
  const seenIssues = new Set<string>();
  return tasks
    .filter(isAgentRunEligibleTask)
    .sort((a, b) => a.title.localeCompare(b.title))
    .flatMap((task) => {
      if (seenIssues.has(task.issueId!)) {
        return [];
      }
      seenIssues.add(task.issueId!);
      const separatorIndex = task.issueId!.lastIndexOf('#');
      return [
        {
          taskId: task.id,
          taskTitle: task.title,
          taskNotes: task.notes ?? '',
          projectTitle: projectsById.get(task.projectId) ?? null,
          issueId: task.issueId!,
          issueProviderId: task.issueProviderId!,
          gitlabProjectPath: task.issueId!.slice(0, separatorIndex),
          dueDay: task.dueDay ?? null,
        },
      ];
    });
};

@Injectable({ providedIn: 'root' })
export class AgentRunCenterService {
  private readonly _taskService = inject(TaskService);
  private readonly _projectService = inject(ProjectService);

  readonly candidates = signal<ReadonlyArray<AgentRunCandidate>>([]);
  readonly todayCandidates = computed(() => {
    const todayIds = this._taskService.todayListSet();
    return this.candidates().filter((candidate) => todayIds.has(candidate.taskId));
  });
  readonly overview = signal<CodexAgentRunOverview>({ runs: [], repositories: [] });
  readonly error = signal<string | null>(null);

  async refresh(): Promise<void> {
    this.error.set(null);
    try {
      const [tasks, projects, overview] = await Promise.all([
        firstValueFrom(this._taskService.allTasks$),
        firstValueFrom(this._projectService.list$),
        window.ea.codexPlanning.getAgentRuns(),
      ]);
      this.candidates.set(buildAgentRunCandidates(tasks, projects));
      this.overview.set(overview);
    } catch (error) {
      this.error.set(this._errorText(error, 'Agent Run Center could not load.'));
    }
  }

  async createPlan(request: CodexAgentRunPlanRequest): Promise<CodexAgentRunState> {
    const run = await window.ea.codexPlanning.createAgentRunPlan(request);
    await this.refresh();
    return run;
  }

  async launch(runId: string): Promise<CodexAgentRunState> {
    const run = await window.ea.codexPlanning.launchAgentRun(runId);
    await this.refresh();
    return run;
  }

  async cancelRun(runId: string): Promise<CodexAgentRunState> {
    const run = await window.ea.codexPlanning.cancelAgentRun(runId);
    await this.refresh();
    return run;
  }

  async cancelWorker(runId: string, workerId: string): Promise<CodexAgentRunState> {
    const run = await window.ea.codexPlanning.cancelAgentWorker(runId, workerId);
    await this.refresh();
    return run;
  }

  savedRepository(projectPath: string): CodexAgentRepositoryMapping | null {
    const normalized = projectPath.toLocaleLowerCase();
    return (
      this.overview().repositories.find(
        (mapping) => mapping.gitlabProjectPath.toLocaleLowerCase() === normalized,
      ) ?? null
    );
  }

  private _errorText(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
  }
}
