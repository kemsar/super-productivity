import { expect, test } from '../../fixtures/test.fixture';

// Keep production service-worker fetches inside Playwright's mocked routes.
test.use({ serviceWorkers: 'block' });

// Native GitLab must complete local tasks when a remote issue closes, even
// though the shared provider base deliberately leaves completion to the user.
test('closed GitLab issue completes its task and leaves the unassigned undone list', async ({
  page,
  workViewPage,
  taskPage,
}) => {
  await workViewPage.waitForTaskList();
  let closed = false;
  let closedReads = 0;
  const writes: string[] = [];
  await page.route('https://gitlab.com/**', async (route) => {
    const request = route.request();
    const url = request.url();
    if (url.endsWith('/api/graphql')) {
      await route.fulfill({
        json: { errors: [{ message: 'Use REST for this fixture' }] },
      });
      return;
    }
    if (request.method() !== 'GET') writes.push(request.method());
    const user = {
      id: 1,
      username: 'me',
      name: 'Me',
      state: 'active',
      avatar_url: '',
      web_url: 'https://gitlab.com/me',
    };
    const issue = {
      id: 417,
      iid: 417,
      project_id: 1,
      title: 'Validate closed reconciliation',
      description: 'A closed issue must leave unfinished work.',
      state: closed ? 'closed' : 'opened',
      labels: [],
      assignees: [],
      assignee: null,
      author: user,
      milestone: null,
      created_at: '2026-11-01T12:00:00Z',
      updated_at: closed ? '2026-11-11T12:00:00Z' : '2026-11-01T12:00:00Z',
      closed_at: closed ? '2026-11-11T12:00:00Z' : null,
      web_url: 'https://gitlab.com/e2e/repro/-/issues/417',
      references: { full: 'e2e/repro#417', relative: '#417', short: '#417' },
      user_notes_count: 0,
      time_stats: { time_estimate: 0, total_time_spent: 0 },
      _links: { self: 'https://gitlab.com/api/v4/projects/1/issues/417' },
    };
    if (closed && url.includes('/issues/417')) closedReads++;
    await route.fulfill({
      json: url.endsWith('/user')
        ? user
        : /\/(notes|discussions|award_emoji|links)(\?|$)/.test(url)
          ? []
          : /\/issues\/417(\?|$)/.test(url)
            ? issue
            : [issue],
    });
  });
  await page.locator('.e2e-toggle-issue-provider-panel').click();
  await page.locator('issue-panel .mat-mdc-tab').last().click();
  await page.getByRole('button', { name: 'GitLab', exact: true }).click();
  const dialog = page.locator('dialog-edit-issue-provider');
  await dialog.locator('input[id*="project"]').fill('e2e/repro');
  await dialog.locator('input[id*="token"]').fill('fixture-token');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.locator('issue-panel .mat-mdc-tab').first().click();
  await page
    .locator('issue-provider-tab input[name="search"]')
    .fill('Validate closed reconciliation');
  await page
    .locator('issue-preview-item', { hasText: 'Validate closed reconciliation' })
    .getByRole('button')
    .first()
    .click();
  await page.locator('.e2e-toggle-issue-provider-panel').click();
  await page.goto('/#/all-tasks');
  await expect(page.locator('all-tasks-view')).toHaveCount(1);
  const imported = taskPage.getTaskByText('#417 Validate closed reconciliation');
  await expect(imported).toBeVisible();
  const id = await imported.getAttribute('data-task-id');
  const filtersButton = page.getByRole('button', { name: /Filters/ });
  if ((await filtersButton.getAttribute('aria-expanded')) !== 'true')
    await filtersButton.click();
  await page.getByRole('combobox', { name: 'Assignment', exact: true }).click();
  await page.getByRole('option', { name: 'Unassigned', exact: true }).click();
  const task = page.locator(`task[data-task-id="${id}"]`).first();
  await expect(task).toBeVisible();
  await expect(page.locator('all-tasks-view gitlab-assign-to-me')).toHaveCount(0);
  // Native GitLab's chat icon opens a discussion dialog; the title opens details.
  await task.locator('task-title').click();
  const assigneeRow = page
    .locator('task-detail-panel issue-content tr')
    .filter({ has: page.locator('th', { hasText: 'Assignee' }) });
  await expect(assigneeRow).toContainText('Unassigned');
  await expect(
    assigneeRow.getByRole('button', { name: 'Assign to me', exact: true }),
  ).toBeVisible();
  await expect(page.locator('gitlab-issue-comments gitlab-assign-to-me')).toHaveCount(0);
  await task.locator('task-title').click();
  await task.hover();
  await task.locator('.show-additional-info-btn').click();
  const discussionAssignment = page.locator('dialog-gitlab-comments .assignment-row');
  await expect(discussionAssignment).toContainText('Assignee');
  await expect(
    discussionAssignment.getByRole('button', { name: 'Assign to me', exact: true }),
  ).toBeVisible();
  await page
    .locator('dialog-gitlab-comments')
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await page.goto(`/#/task/${encodeURIComponent(id!)}`);
  const workspaceAssignment = page
    .locator('task-workspace-page .metadata-list > div')
    .filter({ has: page.locator('dt', { hasText: 'Assignee' }) });
  await expect(
    workspaceAssignment.getByRole('button', { name: 'Assign to me', exact: true }),
  ).toBeVisible();
  await page.goto('/#/all-tasks');
  await expect(page.locator('all-tasks-view')).toHaveCount(1);
  if ((await filtersButton.getAttribute('aria-expanded')) !== 'true')
    await filtersButton.click();
  await page.getByRole('combobox', { name: 'Assignment', exact: true }).click();
  await page.getByRole('option', { name: 'Unassigned', exact: true }).click();
  closed = true;
  await task.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Update issue data' }).click();
  await expect.poll(() => closedReads).toBeGreaterThan(0);
  await expect(task).toBeHidden();
  await page.getByRole('combobox', { name: 'Done state', exact: true }).click();
  await page.getByRole('option', { name: 'Done', exact: true }).click();
  await expect(task).toBeVisible();
  await expect(task).toHaveClass(/isDone/);
  expect(writes).toEqual([]);
});
