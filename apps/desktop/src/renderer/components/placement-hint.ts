import type { AgentStatus } from '../../agent-api';

const names = {
  power_plant: '发电厂',
  barracks: '训练营',
  refinery: '精炼厂',
  war_factory: '装甲工厂',
  airfield: '空军基地',
};

export function placementHint(status?: AgentStatus) {
  const pending = status?.bot?.manualPlacement;
  if (!pending || !status?.canObserve || status.mode !== 'control' || status.bot?.error) return;
  return pending.kind === 'refinery'
    ? `第 ${pending.number} 座精炼厂已就绪，请在游戏中吸附到空闲矿点放置`
    : `第 ${pending.number} 座${names[pending.kind]}已就绪，请在游戏中放置`;
}
