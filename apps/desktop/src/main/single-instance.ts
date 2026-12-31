import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { App, BaseWindow } from 'electron';
import { agentHome } from '../../../../scripts/app-paths.mjs';

// Electron keys the lock by userData. Keep the existing Electron profile for
// the default home so local preferences and saved credentials still work.
export function claimDesktop(app: App): string | null {
  const userData = app.getPath('userData');
  const explicit = app.commandLine.hasSwitch('user-data-dir');
  const home = explicit ? userData : agentHome();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  // Resolve links and Windows junctions before choosing the lock.
  const root = realpathSync.native(home);
  const standard = agentHome('');
  const isDefault = existsSync(standard) && relative(root, realpathSync.native(standard)) === '';
  if (isDefault && explicit) {
    const profile = join(app.getPath('appData'), app.getName());
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    app.setPath('userData', profile);
  } else if (!isDefault && root !== userData) {
    app.setPath('userData', root);
  }
  return app.requestSingleInstanceLock() ? root : null;
}

export function focusDesktop(window: BaseWindow | null) {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
}
