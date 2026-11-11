import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';
import { ShareService } from '../../../core/share/share.service';
import { NotificationHistoryEntry } from '../../../features/notification-history/notification-history.model';
import { NotificationHistoryService } from '../../../features/notification-history/notification-history.service';
import { NavigateToTaskService } from '../../navigate-to-task/navigate-to-task.service';
import { NotificationHistoryBtnComponent } from './notification-history-btn.component';

describe('NotificationHistoryBtnComponent', () => {
  let shareService: jasmine.SpyObj<ShareService>;

  beforeEach(() => {
    const store = jasmine.createSpyObj<Store>('Store', ['selectSignal', 'dispatch']);
    store.selectSignal.and.returnValues(signal([]), signal(0), signal(undefined));
    shareService = jasmine.createSpyObj<ShareService>('ShareService', [
      'copyToClipboard',
    ]);
    shareService.copyToClipboard.and.resolveTo({
      success: true,
      target: 'clipboard-text',
    });

    TestBed.configureTestingModule({
      providers: [
        { provide: Store, useValue: store },
        {
          provide: TranslateService,
          useValue: { instant: (value: string): string => `Translated: ${value}` },
        },
        {
          provide: NotificationHistoryService,
          useValue: jasmine.createSpyObj('NotificationHistoryService', [
            'markAllSeen',
            'clear',
          ]),
        },
        {
          provide: NavigateToTaskService,
          useValue: jasmine.createSpyObj('NavigateToTaskService', ['navigate']),
        },
        { provide: ShareService, useValue: shareService },
      ],
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  it('copies the visible translated notification without triggering its row action', async () => {
    const component = TestBed.runInInjectionContext(
      () => new NotificationHistoryBtnComponent(),
    );
    const entry: NotificationHistoryEntry = {
      id: 'notification-1',
      kind: 'ERROR',
      msg: 'SYNC.ERROR_WITH_DETAILS',
      timestamp: Date.now(),
    };
    const event = jasmine.createSpyObj<MouseEvent>('MouseEvent', ['stopPropagation']);

    await component.onCopyEntry(entry, event);

    expect(event.stopPropagation).toHaveBeenCalled();
    expect(shareService.copyToClipboard).toHaveBeenCalledOnceWith(
      'Translated: SYNC.ERROR_WITH_DETAILS',
      'Notification',
    );
  });
});
