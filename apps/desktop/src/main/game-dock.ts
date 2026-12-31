import { tr } from '../i18n';
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import {
  BaseWindow,
  screen,
  WebContentsView,
  type WebContents,
  type BaseWindowConstructorOptions,
  type WebPreferences,
} from 'electron';
import { feedChannels, type DockState, type Feed } from '../feed';
import { dockLayout, dockTarget, readFrame } from './dock-layout';

export type DesktopWindow = BaseWindow & { webContents: WebContents };
const unavailable = () => tr('native.cannotDockTheGameUseWindowed');

type Session = {
  pid: number;
  matchId: string;
  helper?: ChildProcess;
  attaching?: boolean;
  lastReply: number;
  lastFrame?: string;
  timer?: NodeJS.Timeout;
};

// Keep one renderer, IPC identity and React tree while switching between the
// standard resizable frame and the frameless L-shaped window.
export class GameDock {
  private readonly view: WebContentsView;
  readonly normal: DesktopWindow;
  private shell?: DesktopWindow;
  private session?: Session;
  private ending = false;
  private syncingMinimize = false;
  private readonly icon: BaseWindowConstructorOptions['icon'];
  private readonly backgroundThrottling: boolean;

  constructor(
    options: BaseWindowConstructorOptions,
    preferences: WebPreferences,
    private readonly launcher: () => Promise<string | undefined>,
    private readonly changed: (win: DesktopWindow) => void,
  ) {
    this.icon = options.icon;
    this.view = new WebContentsView({ webPreferences: preferences });
    const contents = this.view.webContents;
    this.backgroundThrottling = contents.getBackgroundThrottling();
    this.normal = Object.assign(new BaseWindow(options), { webContents: contents });
    this.mount(this.normal);
    this.normal.on('resize', () => {
      if (!this.shell) this.fit(this.normal);
    });
    this.normal.on('restore', () => {
      if (!this.shell) this.repaint(this.normal);
    });
    this.normal.on('close', () => this.close());
    this.normal.on('closed', () => {
      this.close();
      if (!contents.isDestroyed()) contents.close();
    });
    contents.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) this.detach();
    });
    contents.on('render-process-gone', () => this.detach());
  }

  private fit(win: DesktopWindow) {
    const [width, height] = win.getContentSize();
    // A hidden or minimized Windows host can report 0×0 until showInactive returns.
    if (width <= 0 || height <= 0) return;
    this.view.setBounds({ x: 0, y: 0, width, height });
  }
  private repaint(win: DesktopWindow) {
    if (this.ending || win.isDestroyed() || this.view.webContents.isDestroyed()) return;
    this.fit(win);
    this.view.webContents.invalidate();
  }
  private mount(win: DesktopWindow, show = false) {
    win.contentView.addChildView(this.view);
    this.changed(win);
    if (!show) return this.fit(win);
    win.showInactive();
    this.repaint(win);
  }
  private notify(state: DockState) {
    if (!this.ending && !this.view.webContents.isDestroyed()) this.view.webContents.send(feedChannels.layout, state);
  }
  receive(feed: Feed) {
    if (!this.session) return;
    const target = dockTarget(feed);
    if (this.session.pid !== target?.pid || this.session.matchId !== target.matchId) this.detach();
  }

  action(action: unknown, feed: Feed) {
    if (action === 'leave') return this.detach();
    if (action === 'minimize') return this.shell?.minimize();
    if (action === 'close') return this.shell?.close();
    if (action !== 'enter' || this.ending || this.session) return;
    const target = dockTarget(feed);
    if (!target) return this.notify({ error: unavailable() });
    const session = { ...target, lastReply: Date.now() };
    this.session = session;
    void this.start(session).catch(() => {
      if (this.session === session) this.detach(unavailable());
    });
  }

  private async start(session: Session) {
    const path = await this.launcher();
    if (this.session !== session) return;
    if (!path) return this.detach(tr('native.dockingComponentsMissingExtractTheFull'));
    const helper = spawn(path, ['--dock-game', String(session.pid)], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    session.helper = helper;
    let reason = unavailable();
    const failed = () => {
      if (this.session === session) this.detach(reason);
    };
    helper.once('error', failed);
    helper.stdin.on('error', failed);
    helper.stderr.setEncoding('utf8').on('data', (text: string) => {
      if (text.includes('window moved')) reason = tr('native.gameWindowMovedRestoredSeparateWindows');
      if (text.includes('dock busy')) reason = tr('native.anotherWindowIsAttachedToThe');
    });
    helper.once('close', failed);
    createInterface({ input: helper.stdout }).on('line', line => {
      if (this.session !== session) return;
      session.lastReply = Date.now();
      try {
        this.update(session, line);
      } catch {
        failed();
      }
    });
    session.timer = setInterval(() => {
      if (Date.now() - session.lastReply > 4000) return failed();
      this.send('poll');
    }, 250);
    this.send('poll');
  }

  private send(command: string) {
    const pipe = this.session?.helper?.stdin;
    if (pipe?.writable) pipe.write(command + '\n');
  }

  private update(session: Session, line: string) {
    if (line === 'minimized') {
      if (!this.shell) return this.detach(tr('native.restoreTheRedAlert3Window'));
      if (!this.shell.isMinimized()) {
        this.syncingMinimize = true;
        this.shell.minimize();
        this.syncingMinimize = false;
      }
      session.lastFrame = line;
      return;
    }
    if (line === session.lastFrame) return;
    const frame = readFrame(line);
    if (!frame) return this.detach(unavailable());
    const point = screen.screenToDipPoint({
      x: frame.x + Math.floor(frame.w / 2),
      y: frame.y + Math.floor(frame.h / 2),
    });
    const display = screen.getDisplayNearestPoint(point);
    const layout = dockLayout(frame, display);
    if (!layout) return this.detach(tr('native.notEnoughSpaceLowerGameResolution'));
    if (!session.attaching) {
      session.attaching = true;
      this.send('attach');
      return;
    }
    const { width, height, shape } = layout;
    const first = !this.shell;
    if (!this.shell) {
      const win = Object.assign(
        new BaseWindow({
          ...display.workArea,
          title: 'RA3 Agent',
          icon: this.icon,
          show: false,
          frame: false,
          thickFrame: false,
          resizable: false,
          maximizable: false,
          fullscreenable: false,
          movable: false,
          hasShadow: false,
          backgroundColor: '#111410',
        }),
        { webContents: this.view.webContents },
      );
      this.shell = win;
      win.on('close', e => {
        if (this.shell === win) {
          e.preventDefault();
          this.normal.close();
        }
      });
      win.on('minimize', () => {
        if (this.shell !== win) return;
        win.webContents.setBackgroundThrottling(this.backgroundThrottling);
        if (!this.syncingMinimize) this.send('minimize');
      });
      win.on('restore', () => {
        if (this.shell !== win) return;
        win.webContents.setBackgroundThrottling(false);
        this.repaint(win);
        if (!this.syncingMinimize) this.send('restore');
      });
      win.on('resize', () => {
        if (this.shell === win) this.fit(win);
      });
      win.on('focus', () => this.send('raise'));
      screen.on('display-metrics-changed', this.displayChanged);
      screen.on('display-removed', this.displayChanged);
    }
    const win = this.shell;
    if (win.isMinimized()) {
      this.syncingMinimize = true;
      win.restore();
      this.syncingMinimize = false;
    }
    const bounds = win.getBounds();
    const area = display.workArea;
    if (bounds.x !== area.x || bounds.y !== area.y || bounds.width !== area.width || bounds.height !== area.height)
      return this.detach(tr('native.displayAreaChangedEnableDockingAgain'));
    const previous = session.lastFrame && readFrame(session.lastFrame);
    if (!previous || previous.width !== frame.width || previous.height !== frame.height) {
      win.setShape(shape);
      if (first) {
        // RA3 keeps focus. Resume drawing even if it completely covered the old host.
        win.webContents.setBackgroundThrottling(false);
        this.normal.contentView.removeChildView(this.view);
        this.normal.hide();
        this.mount(win, true);
      }
      this.notify({ width, height });
    }
    session.lastFrame = line;
    if (!first && frame.foreground && !win.isFocused()) win.moveTop();
  }

  private displayChanged = () => this.detach(tr('native.displaySettingsChangedRestoredSeparateWindows'));

  private detach(error?: string) {
    const session = this.session;
    if (!session) return;
    this.session = undefined;
    clearInterval(session.timer);
    // EOF releases the Win32 placement guard, even if the desktop exits abruptly.
    session.helper?.stdin?.end();
    const win = this.shell;
    if (win) {
      this.shell = undefined;
      screen.removeListener('display-metrics-changed', this.displayChanged);
      screen.removeListener('display-removed', this.displayChanged);
      if (!win.isDestroyed()) {
        win.contentView.removeChildView(this.view);
        win.destroy();
      }
      if (!this.normal.isDestroyed() && !this.view.webContents.isDestroyed()) {
        this.mount(this.normal, !this.ending);
        this.view.webContents.setBackgroundThrottling(this.backgroundThrottling);
      }
    }
    this.notify({ error });
  }

  close() {
    this.ending = true;
    this.detach();
  }
}
