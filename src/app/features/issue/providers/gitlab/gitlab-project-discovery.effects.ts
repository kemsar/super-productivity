import { inject, Injectable } from '@angular/core';
import { createEffect } from '@ngrx/effects';
import { Store } from '@ngrx/store';
import { exhaustMap, first, switchMap } from 'rxjs/operators';
import { from, timer } from 'rxjs';
import { SyncTriggerService } from '../../../../imex/sync/sync-trigger.service';
import { selectAll as selectAllIssueProviders } from '../../store/issue-provider.selectors';
import { GITLAB_INITIAL_POLL_DELAY } from './gitlab.const';
import { GitlabProjectDiscoveryService } from './gitlab-project-discovery.service';

export const GITLAB_PROJECT_DISCOVERY_INTERVAL = 6 * 60 * 60 * 1000;

@Injectable()
export class GitlabProjectDiscoveryEffects {
  private readonly _store = inject(Store);
  private readonly _syncTrigger = inject(SyncTriggerService);
  private readonly _discovery = inject(GitlabProjectDiscoveryService);

  readonly discoverProjects$ = createEffect(
    () =>
      this._syncTrigger.afterInitialSyncDoneAndDataLoadedInitially$.pipe(
        switchMap(() =>
          timer(GITLAB_INITIAL_POLL_DELAY, GITLAB_PROJECT_DISCOVERY_INTERVAL),
        ),
        switchMap(() => this._store.select(selectAllIssueProviders).pipe(first())),
        exhaustMap((providers) => from(this._discovery.checkProviders(providers))),
      ),
    { dispatch: false },
  );
}
