import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const getCodexExecutableCandidates = (
  configured: string | undefined,
  platform: NodeJS.Platform,
  arch: string,
): string[] => {
  const candidates = configured ? [configured] : [];
  if (platform === 'darwin') {
    candidates.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex');
    const archPackage = arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
    const triple = arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
    candidates.push(
      join(
        '/Applications/Kepler.app/Contents/Resources/app.asar.unpacked/node_modules',
        `@openai/codex-${archPackage}/vendor/${triple}/bin/codex`,
      ),
    );
  }
  const existingAbsolutePaths = candidates.filter(
    (candidate) => !candidate.startsWith('/') || existsSync(candidate),
  );
  return [...new Set([...existingAbsolutePaths, 'codex'])];
};
