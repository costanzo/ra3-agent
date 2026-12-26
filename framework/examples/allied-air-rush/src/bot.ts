import {
  Bot,
  measure,
  alliedProtocols,
  selectProtocol,
  propose,
  type BotContext,
  type CommandResult,
  type ManagerRegistry,
  type Snapshot,
} from '@ra3-agent/sdk';
import { AirWing } from './air';
import { Base } from './economy';
import { Front } from './ground';
import { Threats } from './threats';

export default class AlliedAirRush extends Bot {
  private context?: BotContext;
  private readonly air = new AirWing(line => this.context?.log(line));
  private readonly threats = new Threats();
  private readonly base = new Base(line => this.context?.log(line));
  private front!: Front;
  private aviation: 'waiting' | 'submitted' | 'unconfirmed' | 'owned' = 'waiting';
  private warned = false;

  configureManagers(managers: ManagerRegistry) {
    this.front = new Front(managers, line => this.context?.log(line));
  }
  onStart(context: BotContext) {
    this.context = context;
  }

  onStep(frame: Snapshot) {
    this.threats.update(frame);
    const air = measure(frame, 'air', () => this.air.step(frame, this.threats));
    const ground = measure(frame, 'front', () => this.front.step(frame, this.air.supporting, this.air.covering));
    const production = measure(frame, 'base', () => this.base.step(frame, this.threats, this.front.regrouping));
    const actions = [...production, ...air, ...ground];
    if (frame.source === 'native' && this.aviation !== 'owned') {
      const id = alliedProtocols.advancedAeronautics;
      if (frame.protocols?.some(p => p.id === id)) {
        this.aviation = 'owned';
        this.context?.log('已确认先进航空学');
      } else if (this.aviation === 'waiting') {
        const purchase = selectProtocol(frame, id);
        if (purchase) {
          actions.push(propose(frame, 'advanced-aeronautics', purchase, { priority: 94, source: '先进航空学' }));
        } else if (
          frame.selectableProtocols === undefined &&
          frame.protocols &&
          !this.warned &&
          (frame.protocolPoints ?? 0) > 0
        ) {
          this.warned = true;
          this.context?.log('协议选择不可用，请检查配套启动器');
        }
      }
    }
    return actions;
  }

  onCommandResult(result: CommandResult) {
    if (result.action.type === 'select_protocol') {
      if (this.aviation === 'owned') return;
      if (result.status === 'submitted' || result.status === 'confirmed') this.aviation = 'submitted';
      else if (
        this.aviation !== 'unconfirmed' &&
        (result.status === 'rejected' ||
          result.status === 'unknown' ||
          (result.status === 'skipped' && result.retryable === false))
      ) {
        // A late observation can still establish ownership. Never blindly spend another point.
        this.aviation = 'unconfirmed';
        this.context?.log('先进航空学未确认，继续常规空袭');
      }
      return;
    }
    this.air.feedback(result);
    this.front.feedback(result);
    this.base.feedback(result);
  }
}
