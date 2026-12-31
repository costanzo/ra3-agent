import { tr } from '../i18n';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { installKit, offlineScripts, packages } from '../../../../framework/scripts/bot-kit.mjs';
import { apiVersion } from '../../../../framework/sdk/src';
import type { Versions } from '../bot-api';
import { describeProject, isFile } from './bot-project';

const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const legacyRunner = '@ra3-agent/runner';
const isManaged = (value: unknown): value is string =>
  typeof value === 'string' && /^file:vendor\/(?:kit-[\w-]+\/)?[\w.-]+\.tgz$/.test(value);
const exists = async (file: string) =>
  lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });

export async function versions(root: string, kit: string): Promise<Versions> {
  const { declared, dependencies, devDependencies } = await describeProject(root);
  const runner = dependencies?.[legacyRunner];
  // A manually installed Runner would compete with the SDK for the ra3-bot executable.
  const canMigrate = devDependencies?.[legacyRunner] === undefined && (runner === undefined || isManaged(runner));
  const artifacts = await json(join(kit, 'artifacts.json'));
  const compatible = declared === apiVersion;
  const rows = await Promise.all(
    packages.map(async name => {
      const installed = await json(join(root, 'node_modules', name, 'package.json')).catch(() => undefined);
      const dependency = dependencies?.[name];
      const managed = canMigrate && isManaged(dependency);
      const current = typeof installed?.version === 'string' ? installed.version : undefined;
      const archive = managed ? await readFile(join(root, dependency.slice(5))).catch(() => undefined) : undefined;
      const same = archive && createHash('sha1').update(archive).digest('hex') === artifacts[name].shasum;
      return {
        name,
        current,
        target: artifacts[name].version as string,
        managed,
        changed: runner !== undefined || !same || current !== artifacts[name].version,
      };
    }),
  );
  return {
    host: apiVersion,
    declared: String(declared),
    compatible,
    rows,
    upgradable: compatible && rows.every(row => row.managed) && rows.some(row => row.changed),
  };
}

// Only migrate unedited copies of the old template. Never follow links into a shared skill.
async function migrateSkill(root: string, kit: string, backup: string, moved: string[]) {
  const originals = {
    'scripts/replay.mjs': 'cc4ebd3e2c91860e7efe27b2750f655f70ac49b8708b2aacdb5b5218f1829d4e',
    'references/testing.md': '955742cc68c47253edcf15d17a799790a2e3508b6f32fd98a6429b3acaa8249c',
  };
  files: for (const [name, hash] of Object.entries(originals)) {
    let dir = root;
    for (const part of ['.agents', 'skills', 'ra3-bot', name.split('/')[0]]) {
      dir = join(dir, part);
      if (!(await exists(dir))?.isDirectory()) continue files;
    }
    const source = join(dir, basename(name));
    if (!(await exists(source))?.isFile()) continue;
    const text = (await readFile(source, 'utf8')).replaceAll('\r\n', '\n');
    if (createHash('sha256').update(text).digest('hex') !== hash) continue;
    await rename(source, join(backup, basename(name)));
    moved.push(relative(root, source));
    await copyFile(join(kit, 'skills/ra3-bot', name), source);
  }
}

// Preserve user source and older vendor archives. Roll back the migration together with npm's files.
export async function upgrade(root: string, kit: string, install: () => Promise<void>) {
  if (!(await versions(root, kit)).upgradable) throw new Error(tr('native.cannotUpdateAutomaticallyCheckTheApi'));
  const manifest = await json(join(root, 'package.json'));
  const migrate = isManaged(manifest.dependencies[legacyRunner]);
  if (migrate) {
    delete manifest.dependencies[legacyRunner];
    const scripts = manifest.scripts;
    if (scripts.start === 'ra3-bot dist/bot.js') delete scripts.start;
    if (scripts.dev === 'npm run build && ra3-bot dist/bot.js') delete scripts.dev;
    if (manifest.ra3Bot.entry === 'dist/bot.js') manifest.scripts = { ...offlineScripts, ...scripts };
  }
  const vendor = join(root, 'vendor');
  const info = await exists(vendor);
  if (info && !info.isDirectory()) throw new Error(tr('native.useARegularVendorFolderInside'));
  await mkdir(vendor, { recursive: true });
  const next = await mkdtemp(join(vendor, 'kit-'));
  const backup = await mkdtemp(join(root, '.ra3-backup-'));
  const moved: string[] = [];
  let installing = false;
  try {
    const deps = await installKit(kit, next);
    for (const name of packages) {
      manifest.dependencies[name] = deps[name].replace('file:vendor/', 'file:vendor/' + relative(vendor, next) + '/');
    }
    for (const name of ['package.json', 'package-lock.json', 'node_modules']) {
      if (!(await exists(join(root, name)))) continue;
      await rename(join(root, name), join(backup, name));
      moved.push(name);
    }
    installing = true;
    await writeFile(join(root, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    await install();
    if ((await versions(root, kit)).rows.some(row => row.changed))
      throw new Error(tr('native.installedVersionDiffersFromPreview'));
    if (migrate) await migrateSkill(root, kit, backup, moved);
  } catch (error) {
    try {
      if (installing) {
        for (const name of ['package.json', 'package-lock.json', 'node_modules']) {
          await rm(join(root, name), { recursive: true, force: true });
        }
      }
      for (const name of moved) await rename(join(backup, basename(name)), join(root, name));
    } catch {
      throw new Error(tr('native.recoveryFailedKeepTheBackupAnd') + ' ' + backup);
    }
    await rm(next, { recursive: true });
    await rm(backup, { recursive: true });
    throw new Error(tr('native.updateFailedRestoredTheOriginalVersion') + String(error));
  }
  await rm(backup, { recursive: true });
}

export async function openCode(root: string, command = 'code') {
  try {
    if (process.platform === 'darwin' && command === 'code') {
      await promisify(execFile)('/usr/bin/open', ['-a', 'Visual Studio Code', root]);
    } else if (process.platform === 'win32' && command === 'code') {
      const paths = [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles];
      for (const base of paths) {
        if (!base) continue;
        const exe = join(base, 'Microsoft VS Code', 'Code.exe');
        if (await isFile(exe)) {
          const child = execFile(exe, [root]);
          await new Promise<void>((resolve, reject) => child.once('spawn', resolve).once('error', reject));
          child.unref();
          return;
        }
      }
      throw new Error();
    } else await promisify(execFile)(command, [root]);
  } catch {
    throw new Error(tr('native.vsCodeNotFoundInstallIt'));
  }
}
