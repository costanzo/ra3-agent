import { translatedLabels, tr } from '../../i18n';
import { useState } from 'react';
import type { Feed, SoundFailure, SoundStatus } from '../../feed';

type Unavailable = Extract<SoundStatus, { state: 'unavailable' }>;

const unavailable: Record<Unavailable['reason'], string> = translatedLabels({
  waiting_for_game: 'sound.waitingForGame',
  unsupported_source: 'sound.unavailableOnThisPlatform',
  unsupported_build: 'sound.unsupportedBuild',
  audio_not_ready: 'sound.audioNotReady',
  read_failed: 'sound.cannotReadAudioStatus',
});

const failures: Record<SoundFailure, string> = translatedLabels({
  busy: 'sound.tryAgainLater',
  session_changed: 'sound.gameChanged',
  unavailable: 'sound.audioNotReady',
  write_failed: 'sound.switchFailed',
  invalid_host: 'sound.switchFailed',
  invalid_request: 'sound.switchFailed',
  request_failed: 'sound.switchUnconfirmed',
});

export function BackgroundSound({ sound, connection }: { sound: SoundStatus | null; connection: Feed['connection'] }) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<SoundFailure | null>(null);
  const ready = sound?.state === 'ready' ? sound : null;
  const detail = pending
    ? tr('sound.switching')
    : failure
      ? failures[failure]
      : sound?.state === 'unavailable'
        ? unavailable[sound.reason]
        : !ready && connection === 'connected'
          ? tr('sound.audioUnavailable')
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
        {tr('sound.backgroundAudio')}
        {ready && (
          <span className="sound-setting" aria-hidden="true">
            {ready.backgroundEnabled ? tr('sound.on') : tr('sound.off')}
          </span>
        )}
      </button>
      {detail && (
        <span id="sound-detail" className="sound-detail" role="status" data-error={failure !== null}>
          {detail}
        </span>
      )}
    </div>
  );
}
