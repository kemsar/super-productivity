import typia from 'typia';
import { IssueTask } from '../tasks/task.model';
import { IssueDataReduced } from './issue.model';
import { IssueServiceInterface } from './issue-service-interface';

export const getIssueAddTaskData = (
  service: IssueServiceInterface | undefined,
  issue: IssueDataReduced,
  cfg?: unknown,
): IssueTask => {
  if (!service?.getAddTaskData) throw new Error('Issue method not available');
  const configured = service as IssueServiceInterface & {
    getAddTaskDataForCfg?: (data: IssueDataReduced, config: unknown) => IssueTask;
  };
  const result =
    cfg && configured.getAddTaskDataForCfg
      ? configured.getAddTaskDataForCfg(issue, cfg)
      : service.getAddTaskData(issue);
  typia.assert<IssueTask>(result);
  return result;
};
