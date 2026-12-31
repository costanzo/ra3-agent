import { tr } from '../i18n';
import { spawn, type ChildProcess } from 'node:child_process';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { Feed } from '../feed';
import type { BotLibrary, BotReply } from '../bot-api';
import { isFile } from './bot-project';
import { stopLauncher } from './launcher-process';

type Mode = 'demo' | 'native';
const ok = { ok: true } as const;
const failed = (reason: string) => ({ ok: false, reason }) as const;
const external = () => tr('common.anotherApplicationIsHostingThisMatch');

export class BridgeLauncher {
  private process?: ChildProcess;
  private stopping?: Promise<void>;
  private closed = false;
  private pending?: 'auto' | 'switch';
  private preferred?: Mode;
  private mode?: Mode;
  private failure?: string;
  private retryAt = 0;

  constructor(
    private readonly feed: () => Feed,
    private readonly desktopPath: string,
    private readonly changed: () => void,
  ) {}

  get switching() {
    return this.pending === 'switch';
  }

  withLauncher(state: BotLibrary): BotLibrary {
    return { ...state, ownedLauncher: this.mode, switchingMode: !!this.pending, connectionError: this.failure };
  }

  ready(mode: Mode) {
    const feed = this.feed();
    return !this.closed && !this.pending && feed.connection === 'connected' && feed.status.source === mode;
  }

  initialize(mode: Mode) {
    if (this.preferred || this.closed) return;
    this.preferred = mode;
    this.observe(this.feed());
  }

  // Wait for the first poll so an existing Bridge always gets first use. A
  // transient missed poll must never replace a live child or an external host.
  observe(feed: Feed) {
    if (!this.preferred || this.closed || this.pending || feed.connection === 'connecting') return;
    if (feed.connection === 'connected') {
      if (!this.process) this.retryAt = Date.now() + 1200;
      if (this.failure) {
        this.failure = undefined;
        this.changed();
      }
      return;
    }
    if (this.process || Date.now() < this.retryAt) return;
    void this.change(this.preferred);
  }

  async executable() {
    const binary = 'ra3-agent-launcher' + (process.platform === 'win32' ? '.exe' : '');
    for (const candidate of [
      join(process.resourcesPath, 'launcher', binary),
      join(this.desktopPath, '..', 'launcher', 'target', 'release', binary),
      join(this.desktopPath, '..', 'launcher', 'target', 'debug', binary),
    ]) {
      if (await isFile(candidate)) return candidate;
    }
  }

  async switchMode(mode: Mode, stopBot: () => Promise<BotReply>): Promise<BotReply> {
    if (this.closed || this.pending || !this.preferred || this.feed().connection === 'connecting')
      return failed(tr('native.preparingAMatchTryAgainShortly'));
    if (!this.process && this.feed().connection === 'connected') return failed(external());
    if (this.ready(mode)) return ok;
    return this.change(mode, stopBot);
  }

  private async change(mode: Mode, stopBot?: () => Promise<BotReply>): Promise<BotReply> {
    this.pending = stopBot ? 'switch' : 'auto';
    this.changed();
    try {
      return await this.connect(mode, stopBot);
    } finally {
      this.pending = undefined;
      if (!this.closed) this.changed();
    }
  }

  private async connect(mode: Mode, stopBot?: () => Promise<BotReply>): Promise<BotReply> {
    try {
      const path = await this.executable();
      if (this.closed) return failed(tr('native.theAppIsClosing'));
      if (!path) return this.unavailable(tr('native.missingComponentsExtractTheEntireRa3'));
      if (stopBot) {
        // Do not carry a running bot, recording, or control lease across modes.
        if (!this.process && this.feed().connection === 'connected') return failed(external());
        const result = await stopBot();
        if (!result.ok) return result;
        if (this.process) {
          await this.stopChild(this.process);
          // Wait for a disconnected sample to invalidate the old match and map.
          for (let n = 0; n < 40 && !this.closed; n++) {
            if (!this.process && this.feed().connection === 'disconnected') break;
            await setTimeout(100);
          }
          if (this.process || this.feed().connection === 'connected')
            return failed(tr('native.couldNotSwitchModesTryAgain'));
        }
      }
      if (this.closed) return failed(tr('native.theAppIsClosing'));
      if (this.feed().connection === 'connected') return stopBot ? failed(external()) : ok;

      if (await this.startChild(path, mode)) return ok;
      if (this.closed) return failed(tr('native.theAppIsClosing'));
      if (this.feed().connection === 'connected') return stopBot ? failed(external()) : ok;
    } catch (error) {
      console.error('Match connection error', error);
    }
    if (stopBot) {
      this.retryAt = 0;
      return failed(tr('native.switchFailedRestoringThePreviousMode'));
    }
    return this.unavailable(tr('native.couldNotPrepareTheMatchRetrying'));
  }

  private async startChild(path: string, mode: Mode) {
    const child = spawn(path, ['--desktop'], {
      cwd: dirname(path),
      env: { ...process.env, RA3_AGENT_DESKTOP_MODE: mode },
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    this.process = child;
    this.mode = mode;
    let output = '';
    child.stderr?.setEncoding('utf8').on('data', (data: string) => {
      output = (output + data).slice(-1000);
    });
    child.once('error', error => {
      output = error.message;
    });
    child.once('close', () => {
      if (this.process !== child) return;
      this.process = undefined;
      this.stopping = undefined;
      this.mode = undefined;
      if (!this.pending) this.retryAt = Date.now() + 1200;
      if (!this.closed) this.changed();
    });
    this.changed();
    for (let n = 0; n < 40 && !this.closed && this.process === child; n++) {
      const feed = this.feed();
      if (feed.connection === 'connected') {
        if (feed.status.source !== mode) break;
        this.preferred = mode;
        this.failure = undefined;
        return true;
      }
      await setTimeout(150);
    }
    await this.stopChild(child);
    if (!this.closed && this.feed().connection !== 'connected')
      console.error('Failed to start match connection', output.trim() || 'Timed out');
    return false;
  }

  private unavailable(reason: string) {
    this.failure = reason;
    this.retryAt = Date.now() + 10000;
    return failed(reason);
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
