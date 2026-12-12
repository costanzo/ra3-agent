import type { StrategyProfile } from '../../core/contracts';
import { scoutPolicy } from '../allied-baseline/scout';
import { SentryManager } from './sentry-manager';

export const alliedSentry: StrategyProfile = {
  id: 'allied-sentry',
  version: 1,
  create: () => ({ scout: scoutPolicy, managers: ['scout', new SentryManager()] }),
};
