import type { AgentStatus } from '../../agent-api';

import { productName } from '../../../../../framework/sdk/src/catalog';

export function placementHint(status?: AgentStatus) {
  const pending = status?.bot?.manualPlacement;
  if (!pending || !status?.canObserve || status.mode !== 'control' || status.bot?.error) return;
  return pending.kind === 'refinery'
    ? `第 ${pending.number} 座精炼厂已就绪，请在游戏中吸附到空闲矿点放置`
    : `第 ${pending.number} 座${productName(pending.kind)}已就绪，请在游戏中放置`;
}
