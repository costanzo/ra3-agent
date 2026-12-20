import { spawn } from 'node:child_process';
import electron from 'electron';
import { prepareWindowsRuntime } from './windows-runtime.mjs';

const executable = process.platform === 'win32' ? await prepareWindowsRuntime() : electron;
const child = spawn(executable, ['.', ...process.argv.slice(2)], { stdio: 'inherit' });
child.once('close', code => { process.exitCode = code ?? 1; });
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => child.kill(signal));
}
