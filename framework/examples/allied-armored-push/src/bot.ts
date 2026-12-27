import {
  Bot,
  alliedProtocols,
  propose,
  selectProtocol,
  type BotContext,
  type CommandResult,
  type Snapshot,
} from '@ra3-agent/sdk';
import { Economy } from './economy';
import { Column } from './column';

export default class AlliedArmoredPush extends Bot {
  private context?: BotContext;
  private readonly base = new Economy(line => this.context?.log(line));
  private readonly column = new Column(line => this.context?.log(line));
  private purchased = false;

  onStart(context: BotContext) {
    this.context = context;
  }

  onStep(frame: Snapshot) {
    const orders = this.base.step(frame);
    const buy = selectProtocol(frame, alliedProtocols.highTechnology);
    if (buy && !this.purchased) orders.push(propose(frame, 'high-tech', buy, { priority: 94, source: '高科技' }));
    orders.push(...this.column.step(frame, this.base.lightPush));
    return orders;
  }

  onCommandResult(result: CommandResult) {
    if (result.action.type === 'select_protocol' && (result.status !== 'skipped' || result.retryable === false)) {
      this.purchased = true;
      if (result.status === 'confirmed') this.context?.log('已确认高科技');
    }
    this.base.feedback(result);
    this.column.feedback(result);
  }
}
