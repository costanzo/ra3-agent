import { useState } from 'react';
import type { Feed, SoundFailure, SoundStatus } from '../../feed';

type Ready = Extract<SoundStatus, { state: 'ready' }>;
type Unavailable = Extract<SoundStatus, { state: 'unavailable' }>;

const outputs: Record<Ready['output'], string> = {
  unmuted: '声音未静音',
  muted: '声音已静音',
  fading_in: '声音淡入中',
  fading_out: '声音淡出中',
};

const unavailable: Record<Unavailable['reason'], string> = {
  waiting_for_game: '等待游戏',
  unsupported_source: '当前平台不支持',
  unsupported_build: '当前构建不支持',
  audio_not_ready: '音频未就绪',
  read_failed: '音频状态读取失败',
};

const failures: Record<SoundFailure, string> = {
  busy: '启动器忙，请重试',
  session_changed: '游戏已切换',
  unavailable: '音频未就绪',
  write_failed: '切换失败',
  invalid_host: '切换失败',
  invalid_request: '切换失败',
  request_failed: '无法确认切换',
};

export function BackgroundSound({ sound, connection }: { sound: SoundStatus | null; connection: Feed['connection'] }) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<SoundFailure | null>(null);
  const ready = sound?.state === 'ready' ? sound : null;
  const detail = pending
    ? '正在切换'
    : failure
      ? failures[failure]
      : sound?.state === 'ready'
        ? outputs[sound.output]
        : sound?.state === 'unavailable'
          ? unavailable[sound.reason]
          : connection === 'connected'
            ? '音频状态不可用'
            : '';

  async function toggle() {
    if (!ready || pending) return;
    setPending(true);
    setFailure(null);
    try {
      setFailure(
        await window.ra3.setBackgroundSound({
          sessionId: ready.sessionId,
          backgroundEnabled: !ready.backgroundEnabled,
        }),
      );
    } catch {
      setFailure('request_failed');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="background-sound">
      <button
        type="button"
        className="sound-button"
        aria-pressed={ready?.backgroundEnabled}
        aria-disabled={pending || undefined}
        aria-describedby={detail ? 'sound-detail' : undefined}
        disabled={!ready}
        onClick={() => void toggle()}
      >
        后台声音
        {ready && (
          <span className="sound-setting" aria-hidden="true">
            {ready.backgroundEnabled ? '开' : '关'}
          </span>
        )}
      </button>
      <span id="sound-detail" className="sound-detail" role="status" data-error={failure !== null}>
        {detail}
      </span>
    </div>
  );
}
