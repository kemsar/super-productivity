import * as fs from 'fs';
import { join } from 'path';

const MARKER_FILE = '.electron-runtime-version';

export type ElectronRuntimeGuardReason =
  | 'first-run'
  | 'same-version'
  | 'upgrade'
  | 'downgrade'
  | 'invalid-current-version'
  | 'invalid-marker'
  | 'marker-read-failed'
  | 'marker-write-failed';

export interface ElectronRuntimeGuardDecision {
  allowLaunch: boolean;
  reason: ElectronRuntimeGuardReason;
  currentVersion: string;
  previousVersion: string | null;
  markerPath: string;
  error?: unknown;
}

const parseVersion = (version: string): number[] | null => {
  const match = version.trim().match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  return match ? match.slice(1).map(Number) : null;
};

const compareVersions = (left: number[], right: number[]): number => {
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
};

/**
 * Prevents an older Electron/Chromium runtime from opening a userData profile
 * that a newer runtime already touched. Chromium can classify a newer
 * IndexedDB schema as corrupt and delete the backing store during recovery.
 *
 * Must run after the final app.setPath('userData', ...) call and before any
 * BrowserWindow (and therefore any renderer IndexedDB access) is created.
 */
export const evaluateElectronRuntimeVersion = (
  userDataPath: string,
  currentVersion: string,
): ElectronRuntimeGuardDecision => {
  const markerPath = join(userDataPath, MARKER_FILE);
  const current = parseVersion(currentVersion);
  if (!current) {
    return {
      allowLaunch: false,
      reason: 'invalid-current-version',
      currentVersion,
      previousVersion: null,
      markerPath,
    };
  }

  let previousVersion: string | null = null;
  try {
    previousVersion = fs.readFileSync(markerPath, 'utf8').trim();
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return {
        allowLaunch: false,
        reason: 'marker-read-failed',
        currentVersion,
        previousVersion: null,
        markerPath,
        error,
      };
    }
  }

  let reason: ElectronRuntimeGuardReason = 'first-run';
  if (previousVersion !== null) {
    const previous = parseVersion(previousVersion);
    if (!previous) {
      return {
        allowLaunch: false,
        reason: 'invalid-marker',
        currentVersion,
        previousVersion,
        markerPath,
      };
    }
    const comparison = compareVersions(current, previous);
    if (comparison < 0) {
      return {
        allowLaunch: false,
        reason: 'downgrade',
        currentVersion,
        previousVersion,
        markerPath,
      };
    }
    reason = comparison > 0 ? 'upgrade' : 'same-version';
  }

  try {
    fs.mkdirSync(userDataPath, { recursive: true });
    fs.writeFileSync(markerPath, `${currentVersion}\n`, { encoding: 'utf8' });
  } catch (error) {
    return {
      allowLaunch: false,
      reason: 'marker-write-failed',
      currentVersion,
      previousVersion,
      markerPath,
      error,
    };
  }

  return {
    allowLaunch: true,
    reason,
    currentVersion,
    previousVersion,
    markerPath,
  };
};
