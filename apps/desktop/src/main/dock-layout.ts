import type { Display } from 'electron';
import type { Feed } from '../feed';

export function dockTarget(feed: Feed) {
  if (feed.connection !== 'connected') return;
  const { source, buildSupport, gamePhase, matchId, captureHealth } = feed.status;
  const pid = captureHealth?.pid;
  if (
    source === 'native' &&
    gamePhase === 'in_match' &&
    buildSupport === 'supported' &&
    matchId &&
    pid &&
    Number.isSafeInteger(pid) &&
    pid > 0 &&
    pid <= 0xffffffff
  )
    return { pid, matchId };
}

export function readFrame(line: string) {
  const [tag, ...args] = line.split(' ');
  if (tag !== 'window' || args.length !== 7 || !args.every(x => /^-?\d+$/.test(x) && Number.isSafeInteger(Number(x))))
    return;
  const [x, y, w, h, width, height, active] = args.map(Number);
  if (w <= 0 || h <= 0 || width <= 0 || height <= 0 || (active !== 0 && active !== 1)) return;
  return { x, y, w, h, width, height, foreground: active === 1 };
}

export function dockLayout(
  frame: NonNullable<ReturnType<typeof readFrame>>,
  display: Pick<Display, 'scaleFactor' | 'workArea'>,
) {
  const { workArea: area, scaleFactor: scale } = display;
  if (Math.abs(area.width * scale - frame.w) > 2 || Math.abs(area.height * scale - frame.h) > 2) return;
  // Chromium truncates scaled shape coordinates. Round outwards, never into the game.
  const width = Math.ceil(frame.width / scale);
  const height = Math.ceil(frame.height / scale);
  if (width < 700 || area.width - width < 364 || area.height - height < 175 || area.height < 720) return;
  return {
    width,
    height,
    shape: [
      { x: width, y: 0, width: area.width - width, height: area.height },
      { x: 0, y: height, width, height: area.height - height },
    ],
  };
}
