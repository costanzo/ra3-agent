import type { PreviewProps } from '@/studio/route';
import { BattleScreen } from './BattleScreen';
import { battleState, bots, scenes } from './model';

export default function Preview({ scene, version, params, change }: PreviewProps) {
  const active = scenes.find(entry => entry.id === scene) ?? scenes[0];
  const bot = bots.find(item => item.id === params.bot) ?? bots[0];
  return (
    <BattleScreen
      layout={version === 'units' ? 'units' : 'map'}
      state={battleState(active.id)}
      scene={active.id}
      bot={bot}
      bots={bots}
      selectBot={bot => change({ params: { bot } })}
      act={scene => change({ scene })}
    />
  );
}
