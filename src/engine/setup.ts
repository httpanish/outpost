import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import type { EngineStatus } from '../shared/types.ts';
import { withoutApiKeys } from './options.ts';

const TESTED_VERSION = '2.1.358';

export async function findClaude(env: NodeJS.ProcessEnv): Promise<string | null> {
  const folders = (env.PATH ?? '').split(delimiter).filter(isAbsolute);
  if (env.HOME) folders.push(join(env.HOME, '.local', 'bin'));
  for (const folder of folders) {
    const file = join(folder, 'claude');
    try {
      await access(file, constants.X_OK);
      if ((await stat(file)).isFile()) return file;
    } catch {
      // Not here; keep looking.
    }
  }
  return null;
}

export async function checkSetup(env: NodeJS.ProcessEnv): Promise<EngineStatus> {
  const executable = await findClaude(env);
  if (!executable) {
    return { installed: false, version: null, versionTested: false, signedIn: null, plan: null };
  }
  const [versionText, authText] = await Promise.all([
    run(executable, ['--version'], env),
    run(executable, ['auth', 'status'], env),
  ]);
  const version = /\d+\.\d+\.\d+/.exec(versionText)?.[0] ?? null;
  return {
    installed: true,
    version,
    versionTested: version !== null && !isOlder(version, TESTED_VERSION),
    ...readAuth(authText),
  };
}

/** Returns whatever was printed: `claude auth status` exits with 1 when signed out. */
function run(executable: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve) => {
    execFile(executable, args, { env: withoutApiKeys(env), timeout: 15_000 }, (_error, stdout) => resolve(stdout));
  });
}

/** The output also holds an email address, so take only these two fields and never log it. */
function readAuth(text: string): Pick<EngineStatus, 'signedIn' | 'plan'> {
  try {
    const auth = JSON.parse(text) as { loggedIn?: unknown; subscriptionType?: unknown };
    return {
      signedIn: typeof auth.loggedIn === 'boolean' ? auth.loggedIn : null,
      plan: typeof auth.subscriptionType === 'string' ? auth.subscriptionType : null,
    };
  } catch {
    return { signedIn: null, plan: null };
  }
}

function isOlder(version: string, than: string): boolean {
  return version.localeCompare(than, 'en', { numeric: true }) < 0;
}
