import { useEffect, useState } from 'react';
import type { NativeMoveFailure, Snapshot } from '../../feed';

const errors: Record<NativeMoveFailure, string> = {
  not_ready: '等待当前对局的最新快照后再试。',
  shortcut_unavailable: 'F8 或 F9 已被占用，无法开始取点。',
  cancelled: '已取消移动。',
  timed_out: '取点已超时，请重新开始。',
  invalid_host: '无法连接本地移动接口。',
  invalid_request: 'Launcher 无法处理移动请求。请确认它已更新。',
  unsupported_source: '当前 Launcher 无法发送原生移动。',
  match_changed: '对局已切换，请重新取点。',
  game_not_foreground: '请在红警 3 窗口处于前台时取点。',
  invalid_point: '请在游戏画面内分别选取单位和目标位置。',
  input_busy: '已有操作正在处理，请稍后再试。',
  input_unavailable: '游戏输入暂时不可用。',
  input_failed: 'Windows 未能发送鼠标输入。',
  request_failed: '移动结果未确认，请查看游戏画面。',
};

export function NativeMovePanel({ snapshot }: { snapshot: Snapshot }) {
  const { matchId, freshness } = snapshot;
  const [picking, setPicking] = useState(false);
  const [feedback, setFeedback] = useState('');

  useEffect(() => () => {
    void window.ra3.cancelNativeMove(matchId).catch(() => {});
  }, [matchId]);

  async function start(): Promise<void> {
    setPicking(true);
    setFeedback('');
    try {
      const result = await window.ra3.pickNativeMove(matchId);
      if (result.ok) {
        setFeedback('移动指令已发送，请查看游戏中的单位。');
      } else {
        const prefix = result.clicksSent ? '单位选取已发送，移动未完成。' : '';
        setFeedback(prefix + errors[result.reason]);
      }
    } catch {
      setFeedback(errors.request_failed);
    } finally {
      setPicking(false);
    }
  }

  return (
    <div className="native-move">
      {picking ? (
        <button className="unit-action-button" type="button"
          onClick={() => void window.ra3.cancelNativeMove(matchId).catch(() => {})}>取消取点</button>
      ) : (
        <button className="unit-action-button" type="button" disabled={freshness !== 'fresh'}
          onClick={() => void start()}>移动单位</button>
      )}
      <span className="native-move-feedback" role="status">
        {picking ? <>切回游戏并保持镜头不动。指向自己的单位按 <kbd>F8</kbd>，指向目标落点按 <kbd>F9</kbd>。</> : feedback}
      </span>
    </div>
  );
}
