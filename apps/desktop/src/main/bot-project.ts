import { tr } from '../i18n';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { readProjectMetadata } from '../../../../framework/scripts/bot-metadata.mjs';

const extensions = new Set(['.js', '.cjs', '.mjs']);

export async function isFile(path: string) {
  return (await stat(path).catch(() => undefined))?.isFile() === true;
}

export function isBotScript(path: string) {
  return extensions.has(extname(path).toLowerCase());
}

export async function describeProject(root: string) {
  let data: {
    scripts?: { build?: unknown };
    dependencies?: Record<string, unknown>;
    devDependencies?: Record<string, unknown>;
    ra3Bot?: { entry?: unknown };
  };
  try {
    data = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  } catch {
    throw new Error(tr('native.couldNotReadPackageJsonChoose'));
  }
  if (typeof data?.scripts?.build !== 'string' || !data.scripts.build.trim()) {
    throw new Error(tr('native.missingBuildScriptInPackageJson'));
  }

  const configured = data.ra3Bot?.entry;
  if (typeof configured !== 'string' || !configured.trim())
    throw new Error(tr('native.declareRa3botEntryInPackageJson'));
  const entry = resolve(root, configured);
  const path = relative(root, entry);
  if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path) || !isBotScript(entry)) {
    throw new Error(tr('native.useAJsCjsOrMjs'));
  }
  const metadata = await readProjectMetadata(root);
  return {
    entry,
    name: metadata.name,
    metadata,
    declared: metadata.apiVersion,
    dependencies: data.dependencies,
    devDependencies: data.devDependencies,
  };
}

export async function projectEntry(root: string, project?: Awaited<ReturnType<typeof describeProject>>) {
  const { entry } = project ?? (await describeProject(root));
  if (await isFile(entry)) return entry;
  throw new Error(tr('native.entryNotFoundAfterBuildCheck'));
}

export function runNpm(root: string, task: 'build' | 'install', onOutput: (line: string) => void) {
  const windows = process.platform === 'win32';
  const args = task === 'build' ? ['run', 'build'] : ['install', '--no-audit', '--no-fund'];
  // All command arguments are fixed. The chosen path is passed as the working directory.
  const child = windows
    ? spawn('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], {
        cwd: root,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    : spawn('npm', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const result = new Promise<void>((resolve, reject) => {
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder();
      let line = '';
      stream?.on('data', (chunk: Buffer) => {
        const parts = (line + decoder.write(chunk)).split(/[\r\n]+/);
        line = parts.pop()?.slice(-8000) ?? '';
        for (const part of parts) if (part) onOutput(part.slice(0, 8000));
      });
      stream?.on('end', () => {
        if (line) onOutput(line + decoder.end());
      });
    }
    child.once('error', error => reject(new Error(tr('native.couldNotStartNpmCheckYour') + error.message)));
    child.once('close', code =>
      code === 0
        ? resolve()
        : reject(
            new Error(
              task === 'install'
                ? tr('native.installationFailedCheckTheErrorLog')
                : tr('native.buildFailedCheckTheErrorLog'),
            ),
          ),
    );
  });
  return { child, result };
}

export function stopBuild(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.once('error', () => child.kill());
  } else {
    child.kill();
  }
}
