import { tr } from '../i18n';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { installKit, packages } from '../../../../framework/scripts/bot-kit.mjs';
import { apiVersion } from '../../../../framework/sdk/src';
import type { Versions } from '../bot-api';
import { describeProject, isFile } from './bot-project';

const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const exists = async (file: string) =>
  lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });

export async function versions(root: string, kit: string): Promise<Versions> {
  const { declared, dependencies } = await describeProject(root);
  const artifacts = await json(join(kit, 'artifacts.json'));
  const compatible = declared === apiVersion;
  const rows = await Promise.all(
    packages.map(async name => {
      const installed = await json(join(root, 'node_modules', name, 'package.json')).catch(() => undefined);
      const dependency = dependencies?.[name];
      const managed = typeof dependency === 'string' && /^file:vendor\/(?:kit-[\w-]+\/)?[\w.-]+\.tgz$/.test(dependency);
      const current = typeof installed?.version === 'string' ? installed.version : undefined;
      const archive = managed ? await readFile(join(root, dependency.slice(5))).catch(() => undefined) : undefined;
      const same = archive && createHash('sha1').update(archive).digest('hex') === artifacts[name].shasum;
      return {
        name,
        current,
        target: artifacts[name].version as string,
        managed,
        changed: !same || current !== artifacts[name].version,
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

// Preserve user source and older vendor archives. Swap only package metadata and installed dependencies.
export async function upgrade(root: string, kit: string, install: () => Promise<void>) {
  if (!(await versions(root, kit)).upgradable) throw new Error(tr('native.cannotUpdateAutomaticallyCheckTheApi'));
  const manifest = await json(join(root, 'package.json'));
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
  } catch (error) {
    try {
      if (installing) {
        for (const name of ['package.json', 'package-lock.json', 'node_modules']) {
          await rm(join(root, name), { recursive: true, force: true });
        }
      }
      for (const name of moved) await rename(join(backup, name), join(root, name));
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
