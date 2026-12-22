import {
  Bot,
  measure,
  type Action,
  type BotContext,
  type CommandResult,
  type ManagerRegistry,
  type Snapshot,
} from '@ra3-agent/sdk';
import { Barracks } from './construction';
import { Training } from './production';
import { Assault } from './squads';

export default class InfantryRush extends Bot {
  private readonly barracks = new Barracks();
  private readonly training = new Training();
  private assault!: Assault;
  private context?: BotContext;

  configureManagers(managers: ManagerRegistry) {
    this.assault = new Assault(managers, line => this.context?.log(line));
  }

  onStart(context: BotContext) {
    this.context = context;
  }

  onStep(frame: Snapshot) {
    const actions: Action[] = [];
    const build = measure(frame, 'barracks', () => this.barracks.step(frame));
    if (build) actions.push(build);
    // The first barracks can train while the yard is still building the second.
    const { action, finished } = measure(frame, 'training', () => this.training.step(frame, this.barracks.complete));
    if (action) actions.push(action);
    actions.push(...measure(frame, 'assault', () => this.assault.step(frame, finished)));
    return actions;
  }

  onCommandResult(result: CommandResult) {
    this.barracks.feedback(result);
    this.training.feedback(result);
    this.assault.feedback(result);
  }
}
