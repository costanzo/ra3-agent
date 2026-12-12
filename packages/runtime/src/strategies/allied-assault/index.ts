import type { StrategyProfile } from '../../core/contracts';
import { AssaultManager } from './assault-manager';

export const alliedAssault: StrategyProfile = {
  id: 'allied-assault',
  version: 1,
  create: () => ({ managers: [new AssaultManager()] }),
};
