import { spawn, type ChildProcess } from 'node:child_process';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { dialog, type BrowserWindow } from 'electron';
import type { Feed } from '../feed';
import type { BotReply } from '../bot-api';
import { isFile } from './bot-project';

export class BridgeLauncher {
  private process?: ChildProcess;
  private launchPending = false;
  private path?: string;

  constructor(private readonly feed: () => Feed, private readonly desktopPath: string) {}

  async start(window: BrowserWindow, mode: 'demo' | 'native'): Promise<BotReply> {
    if (this.feed().connection === 'connected') return { ok: true };
    if (this.launchPending || this.process) return { ok: false, reason: '启动器正在运行，请等待连接。' };
    this.launchPending = true;
    try {
      const binary = 'ra3-agent-launcher' + (process.platform === 'win32' ? '.exe' : '');
      let path = this.path;
      for (const candidate of [
        join(process.resourcesPath, 'launcher', binary),
        join(this.desktopPath, '..', 'launcher', 'target', 'release', binary),
        join(this.desktopPath, '..', 'launcher', 'target', 'debug', binary),
      ]) {
        if (path && await isFile(path)) break;
        if (await isFile(candidate)) path = candidate;
      }
      if (!path || !await isFile(path)) {
        const answer = await dialog.showOpenDialog(window, {
          title: '选择 RA3 Agent 启动器', properties: ['openFile'],
          filters: process.platform === 'win32' ? [{ name: '启动器程序', extensions: ['exe'] }] : undefined,
        });
        if (answer.canceled || !answer.filePaths[0]) return { ok: true };
        path = answer.filePaths[0];
      }
      if (window.isDestroyed() || this.feed().connection === 'connected') return { ok: true };

      const child = spawn(path, ['--' + mode], { cwd: dirname(path), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      this.process = child;
      this.path = path;
      let output = '';
      let error: Error | undefined;
      child.stderr?.setEncoding('utf8').on('data', (data: string) => { output = (output + data).slice(-1000); });
      child.once('error', failure => { error = failure; });
      child.once('close', () => { if (this.process === child) this.process = undefined; });
      for (let attempt = 0; attempt < 40; attempt++) {
        if (error || this.process !== child) break;
        if (this.feed().connection === 'connected') return { ok: true };
        await setTimeout(150);
      }
      if (this.process === child) child.kill();
      return { ok: false, reason: output.trim() || error?.message || '未能连接启动器，请检查程序及同目录的 Bridge 动态库。' };
    } finally {
      this.launchPending = false;
    }
  }

  close() { this.process?.kill(); }
}
