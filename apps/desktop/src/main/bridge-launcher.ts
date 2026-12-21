import { spawn, type ChildProcess } from 'node:child_process';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { dialog, type BrowserWindow } from 'electron';
import type { Feed } from '../feed';
import type { BotLibrary, BotReply } from '../bot-api';
import { isFile } from './bot-project';
import { stopLauncher } from './launcher-process';

export class BridgeLauncher {
  private process?: ChildProcess;
  private stopping?: Promise<void>;
  private closed = false;
  private launchPending = false;
  private path?: string;
  private mode?: 'demo' | 'native';

  constructor(
    private readonly feed: () => Feed,
    private readonly desktopPath: string,
    private readonly changed: () => void,
  ) {}

  withLauncher(state: BotLibrary): BotLibrary {
    return { ...state, ownedLauncher: this.mode, launcherPath: this.path };
  }

  private connected(mode: 'demo' | 'native'): BotReply | undefined {
    const feed = this.feed();
    if (feed.connection !== 'connected') return;
    return feed.status.source === mode
      ? { ok: true }
      : { ok: false, reason: '当前连接模式已变化，请核对实机或演示模式。' };
  }

  async start(window: BrowserWindow, mode: 'demo' | 'native'): Promise<BotReply> {
    if (this.closed) return { ok: false, reason: '应用正在退出。' };
    if (this.launchPending) return { ok: false, reason: '连接正在切换，请稍后再试。' };
    const connected = this.connected(mode);
    if (connected) return connected;
    if (this.process) return { ok: false, reason: '启动器正在运行，请等待连接。' };
    this.launchPending = true;
    try {
      const binary = 'ra3-agent-launcher' + (process.platform === 'win32' ? '.exe' : '');
      let path = this.path;
      for (const candidate of [
        join(process.resourcesPath, 'launcher', binary),
        join(this.desktopPath, '..', 'launcher', 'target', 'release', binary),
        join(this.desktopPath, '..', 'launcher', 'target', 'debug', binary),
      ]) {
        if (path && (await isFile(path))) break;
        if (await isFile(candidate)) path = candidate;
      }
      if (!path || !(await isFile(path))) {
        const answer = await dialog.showOpenDialog(window, {
          title: '选择 RA3 Agent 启动器',
          properties: ['openFile'],
          filters: process.platform === 'win32' ? [{ name: '启动器程序', extensions: ['exe'] }] : undefined,
        });
        if (answer.canceled || !answer.filePaths[0]) return { ok: false, reason: '未选择启动器，已取消连接。' };
        path = answer.filePaths[0];
      }
      if (this.closed || window.isDestroyed()) return { ok: false, reason: '窗口已关闭。' };
      const existing = this.connected(mode);
      if (existing) return existing;

      const child = spawn(path, ['--desktop'], {
        cwd: dirname(path),
        env: { ...process.env, RA3_AGENT_DESKTOP_MODE: mode },
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'pipe'],
      });
      this.process = child;
      this.path = path;
      this.mode = mode;
      let output = '';
      let error: Error | undefined;
      child.stderr?.setEncoding('utf8').on('data', (data: string) => {
        output = (output + data).slice(-1000);
      });
      child.once('error', failure => {
        error = failure;
      });
      child.once('close', () => {
        if (this.process !== child) return;
        this.process = undefined;
        this.stopping = undefined;
        this.mode = undefined;
        this.changed();
      });
      this.changed();
      for (let attempt = 0; attempt < 40; attempt++) {
        if (this.closed || error || this.process !== child) break;
        const result = this.connected(mode);
        if (result) {
          if (!result.ok) await this.stopChild(child);
          return result;
        }
        await setTimeout(150);
      }
      await this.stopChild(child);
      return {
        ok: false,
        reason: output.trim() || error?.message || '未能连接启动器，请检查启动器程序。',
      };
    } finally {
      this.launchPending = false;
    }
  }

  async stop(beforeStop: () => Promise<BotReply>): Promise<BotReply> {
    const child = this.process;
    if (!child) return { ok: false, reason: '请在外部启动器中结束连接。' };
    if (this.launchPending) return { ok: false, reason: '启动器正在连接，请稍后再试。' };
    this.launchPending = true;
    try {
      const stopped = await beforeStop();
      if (!stopped.ok) return stopped;
      await this.stopChild(child);
      // The feed can still contain the previous match until the next bridge poll.
      for (let attempt = 0; attempt < 40; attempt++) {
        if (this.process !== child && this.feed().connection !== 'connected') return { ok: true };
        await setTimeout(100);
      }
      return { ok: false, reason: '连接仍未断开，请检查是否有其他启动器正在运行。' };
    } finally {
      this.launchPending = false;
    }
  }

  private stopChild(child: ChildProcess) {
    if (this.process !== child) return;
    return (this.stopping ??= stopLauncher(child));
  }

  close() {
    this.closed = true;
    if (this.process) return this.stopChild(this.process);
  }
}
