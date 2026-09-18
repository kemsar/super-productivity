import { provideLocationMocks } from '@angular/common/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { TranslateModule } from '@ngx-translate/core';
import { MarkdownModule } from 'ngx-markdown';
import { EMPTY } from 'rxjs';

import { SnackService } from '../../core/snack/snack.service';
import { IssueProviderService } from '../../features/issue/issue-provider.service';
import { GitlabApiService } from '../../features/issue/providers/gitlab/gitlab-api/gitlab-api.service';
import { GitlabGraphqlApiService } from '../../features/issue/providers/gitlab/gitlab-api/gitlab-graphql-api.service';
import {
  GitlabAwardEmoji,
  GitlabDiscussion,
} from '../../features/issue/providers/gitlab/gitlab-api/gitlab-api-responses';
import { GitlabIssue } from '../../features/issue/providers/gitlab/gitlab-issue.model';
import { TaskService } from '../../features/tasks/task.service';
import { TaskWorkspacePageComponent } from './task-workspace-page.component';

const ISSUE = {
  id: 'group/repo#42',
  number: 42,
  title: 'Workspace issue',
  body: 'Description',
  state: 'open',
  html_url: 'https://gitlab.com/group/repo/-/issues/42',
  user: { username: 'alice', name: 'Alice' },
  assignee: null,
  milestone: null,
  labels: [],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  closed_at: '',
  wasUpdated: false,
  commentsNr: 0,
  comments: [],
  url: '',
  links: { self: '', notes: '', award_emoji: '', project: '' },
} as unknown as GitlabIssue;

describe('TaskWorkspacePageComponent', () => {
  let fixture: ComponentFixture<TaskWorkspacePageComponent>;
  let component: TaskWorkspacePageComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        TaskWorkspacePageComponent,
        TranslateModule.forRoot(),
        MarkdownModule.forRoot(),
      ],
      providers: [
        provideNoopAnimations(),
        provideLocationMocks(),
        { provide: ActivatedRoute, useValue: { paramMap: EMPTY } },
        {
          provide: TaskService,
          useValue: jasmine.createSpyObj('TaskService', [
            'getByIdLive$',
            'currentTaskId',
            'pauseCurrent',
            'setCurrentId',
          ]),
        },
        {
          provide: IssueProviderService,
          useValue: jasmine.createSpyObj('IssueProviderService', ['getCfgOnce$']),
        },
        {
          provide: GitlabApiService,
          useValue: jasmine.createSpyObj('GitlabApiService', [
            'getById$',
            'getCurrentUser$',
          ]),
        },
        {
          provide: GitlabGraphqlApiService,
          useValue: jasmine.createSpyObj('GitlabGraphqlApiService', [
            'getChildItems$',
            'getLinkedWorkItems$',
          ]),
        },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
        {
          provide: MatDialog,
          useValue: jasmine.createSpyObj('MatDialog', ['open']),
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TaskWorkspacePageComponent);
    component = fixture.componentInstance;
    component.issue.set(ISSUE);
    component.isLoading.set(false);
    fixture.detectChanges();
  });

  it('renders child and linked item sections collapsed by default', () => {
    const nativeElement = fixture.nativeElement as HTMLElement;
    const sections = Array.from(
      nativeElement.querySelectorAll<HTMLDetailsElement>('details.collapsible-section'),
    );

    expect(sections.length).toBe(2);
    expect(sections.every(({ open }) => !open)).toBe(true);
  });

  it('groups GitLab emoji reactions and uses a readable glyph', () => {
    component.issueReactions.set([
      makeReaction(1, 'rocket', 'alice'),
      makeReaction(2, 'rocket', 'bob'),
    ]);

    expect(component.reactionGroups()).toEqual([
      jasmine.objectContaining({ name: 'rocket', glyph: '🚀', count: 2 }),
    ]);
  });

  it('preserves replies while filtering system notes from discussions', () => {
    component.discussions.set([
      {
        id: 'thread-1',
        individual_note: false,
        notes: [
          { id: 1, body: 'Root', system: false },
          { id: 2, body: 'System update', system: true },
          { id: 3, body: 'Reply', system: false },
        ],
      } as unknown as GitlabDiscussion,
    ]);

    expect(component.visibleDiscussions()[0].notes.map(({ body }) => body)).toEqual([
      'Root',
      'Reply',
    ]);
  });

  it('shows GitLab state and custom status together', () => {
    component.issue.set({
      ...ISSUE,
      status: { name: 'In progress', category: 'IN_PROGRESS' },
    });
    fixture.detectChanges();

    const metadata = fixture.nativeElement.querySelector('.metadata-list')?.textContent;
    expect(metadata).toContain('open');
    expect(metadata).toContain('In progress');
  });

  it('collapses a long description until the user expands it', () => {
    component.issue.set({ ...ISSUE, body: 'Long description '.repeat(40) });
    fixture.detectChanges();

    const nativeElement = fixture.nativeElement as HTMLElement;
    expect(nativeElement.querySelector('.description-preview')?.classList).toContain(
      'is-collapsed',
    );

    component.toggleDescriptionExpanded();
    fixture.detectChanges();

    expect(nativeElement.querySelector('.description-preview')?.classList).not.toContain(
      'is-collapsed',
    );
  });
});

const makeReaction = (id: number, name: string, username: string): GitlabAwardEmoji =>
  ({
    id,
    name,
    user: { username },
  }) as GitlabAwardEmoji;
