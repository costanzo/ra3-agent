import type { ChildProcess } from 'node:child_process';

// Closing only our pipe lets the Bridge finish outstanding requests and release
// the listener. Keep a deadline in case a request never completes.
export function stopLauncher(child: ChildProcess, graceMs = 3000): Promise<void> {
  return new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const deadline = setTimeout(() => {
      child.kill();
      resolve();
    }, graceMs);
    child.once('close', () => {
      clearTimeout(deadline);
      resolve();
    });
    child.stdin?.end();
  });
}
