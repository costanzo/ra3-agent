import { mkdir, stat, writeFile } from 'node:fs/promises';
import { basename, join, normalize } from 'node:path';
import { agentHome, appPaths, type AppPaths } from '../../../../scripts/app-paths.mjs';
import type { LocalBot } from '../bot-api';
import { AdvisorProfiles } from './advisor-profiles';
import { validSavedBot } from './bot-library';
import { ConfigFile, readOptional } from './config-file';
import { ScriptLibrary } from './strategy-scripts/library';

function parseRobots(text: string) {
  const data = JSON.parse(text);
  if (!Array.isArray(data?.items) || typeof data.selectedId !== 'string') throw new Error('Invalid robot library');
  const items: unknown[] = data.items;
  const selectedId: string = data.selectedId;
  return { items: items.filter(validSavedBot), selectedId };
}

function mergeRobots(libraries: ReturnType<typeof parseRobots>[]) {
  const paths = new Map<string, LocalBot>();
  const ids = new Set<string>();
  let selectedId = libraries[0].selectedId;
  for (const library of libraries) {
    for (const bot of library.items) {
      const path = normalize(bot.path);
      const key = process.platform === 'win32' ? path.toLowerCase() : path;
      const existing = paths.get(key);
      if (existing && library === libraries[0] && bot.id === selectedId) selectedId = existing.id;
      if (existing || ids.has(bot.id)) continue;
      paths.set(key, bot);
      ids.add(bot.id);
    }
  }
  return { items: [...paths.values()], selectedId };
}

function unique<T extends { id: string }>(rows: T[]) {
  const items = new Map<string, T>();
  for (const item of rows) if (!items.has(item.id)) items.set(item.id, item);
  return [...items.values()];
}

// Only the three legacy libraries are eligible. Credentials stay encrypted.
async function migrate(paths: AppPaths, sources: string[]) {
  const result = { warnings: [] as string[], importedAdvisor: false };
  const marker = new ConfigFile(join(paths.config, '.migrated-v1'));
  if (!sources.length || (await marker.read()) !== undefined) return result;

  async function importFile<T>(destination: string, parse: (text: string) => T, merge: (data: T[]) => unknown) {
    const file = new ConfigFile(destination);
    if ((await file.read()) !== undefined) return false;
    const candidates: { modified: number; data: T }[] = [];
    for (const source of sources) {
      const path = join(source, basename(destination));
      const text = await readOptional(path);
      if (text === undefined) continue;
      const { mtimeMs } = await stat(path);
      try {
        candidates.push({ modified: mtimeMs, data: parse(text) });
      } catch {
        result.warnings.push('无法读取旧配置，原文件已保留。' + path);
      }
    }
    if (!candidates.length) return false;
    const data = candidates.sort((a, b) => b.modified - a.modified).map(item => item.data);
    await file.write(JSON.stringify(merge(data), null, 2));
    return true;
  }

  await importFile(paths.robots, parseRobots, mergeRobots);
  await importFile(paths.strategyScripts, ScriptLibrary.parse, libraries => ({
    format: 1,
    presetId: libraries[0].presetId,
    versions: unique(libraries.flatMap(library => library.versions)).sort((a, b) => b.savedAt - a.savedAt),
  }));
  result.importedAdvisor = await importFile(paths.advisor, AdvisorProfiles.parse, profiles => {
    const rows = unique(profiles.flat());
    if (rows.length > 32) result.warnings.push('参谋最多支持 32 个模型，超出的配置保留在原文件中。');
    return rows.slice(0, 32);
  });
  await marker.write('1\n');
  return result;
}

export async function initializeHome(paths: AppPaths, sources: string[]) {
  const directories = [
    paths.config,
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
  return migrate(paths, sources);
}

export async function desktopHome(appData: string, userDataDir?: string) {
  // Explicit test profiles must not read the user's default home or AppData preferences.
  const paths = appPaths(userDataDir ?? agentHome());
  const sources = userDataDir
    ? [userDataDir]
    : process.env.RA3_AGENT_HOME
      ? []
      : [join(appData, 'RA3 Agent'), join(appData, 'ra3-agent-desktop')];
  return { paths, ...(await initializeHome(paths, sources)) };
}
