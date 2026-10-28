import { SnackService } from '../../core/snack/snack.service';
import { SyncLog } from '../../core/log';
import { getSyncEnvMismatch } from '../../op-log/sync-providers/sync-env-guard.util';
import { T } from '../../t.const';

/** Keep a production data store from syncing against the development folder. */
export const showSyncEnvWarning = (snack: SnackService): boolean => {
  if (!getSyncEnvMismatch()) return false;
  SyncLog.err('Sync refused: dev/prod environment mismatch');
  snack.open({ msg: T.F.SYNC.S.ENV_MISMATCH, type: 'ERROR', config: { duration: 0 } });
  return true;
};
