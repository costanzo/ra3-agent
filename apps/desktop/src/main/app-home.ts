import { mkdir, writeFile } from 'node:fs/promises';
import { appPaths } from '../../../../scripts/app-paths.mjs';

export async function desktopHome(userDataDir?: string) {
  const paths = appPaths(userDataDir);
  const directories = [
    paths.config,
    paths.history,
    paths.bots,
    paths.recordings,
    paths.reports,
    paths.diagnostics,
    paths.logs,
    paths.cache,
  ];
  await Promise.all(directories.map(path => mkdir(path, { recursive: true, mode: 0o700 })));
  await writeFile(paths.settings, '{}\n', { flag: 'wx', mode: 0o600 }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  return paths;
}
