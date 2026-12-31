import { describeAgent, describeManual } from '@runtime/command-labels';
import type { CommandDraft } from '../command-history';
import { orders } from '../i18n/orders';
import { englishCallsign, englishGameName } from '../i18n/game';

export { describeAgent, describeManual };

type UnitLabel = NonNullable<Parameters<typeof describeManual>[2]>;
function englishLabel(label: UnitLabel): UnitLabel {
  return (match, id) => {
    const name = label(match, id);
    if (!name) return;
    const [alias, type] = name.split(' · ');
    return type ? englishCallsign(alias) + ' · ' + englishGameName(type) : name;
  };
}

// The journal outlives the source snapshot. Keep the short display strings,
// never the snapshot or a reference to the original command.
function translated(original: CommandDraft, { target, action, details }: CommandDraft) {
  return { ...original, translations: { 'en-US': { target, action, details } } };
}
export function manualEntry(
  order: Parameters<typeof describeManual>[0],
  snapshot: Parameters<typeof describeManual>[1],
  label: UnitLabel,
) {
  return translated(
    describeManual(order, snapshot, label),
    orders('en-US').describeManual(order, snapshot, englishLabel(label)),
  );
}
export function agentEntry(
  intent: Parameters<typeof describeAgent>[0],
  snapshot: Parameters<typeof describeAgent>[1],
  label: UnitLabel,
) {
  return translated(
    describeAgent(intent, snapshot, label),
    orders('en-US').describeAgent(intent, snapshot, englishLabel(label)),
  );
}
