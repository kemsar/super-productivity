import { generateGitlabTaskId } from './generate-gitlab-task-id';

describe('generateGitlabTaskId', () => {
  it('is deterministic for an issue', () => {
    expect(generateGitlabTaskId('provider-1', 'cu/odin-relay#42')).toBe(
      generateGitlabTaskId('provider-1', 'cu/odin-relay#42'),
    );
  });

  it('converges old and new paths for a project-scoped provider', () => {
    expect(
      generateGitlabTaskId(
        'provider-1',
        'old-group/odin-relay#42',
        'new-group/odin-relay',
      ),
    ).toBe(
      generateGitlabTaskId(
        'provider-1',
        'new-group/odin-relay#42',
        'new-group/odin-relay',
      ),
    );
  });
});
