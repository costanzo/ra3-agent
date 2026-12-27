import { gameObject } from './catalog';

export interface ProductionRequirements {
  /** null means readiness could not be read. */
  readonly producerReady: boolean | null;
  readonly missingStructures: readonly string[];
  readonly upgrade: 'not_required' | 'missing' | 'met' | 'unknown';
}

export interface ProductionOption {
  readonly typeId: string;
  readonly name: string;
  readonly cost: number;
  readonly structure?: boolean;
  readonly disabledReason?: string;
  /** Omitted by older feeds and sources that do not observe technology. */
  readonly requirements?: ProductionRequirements;
}

/** Match the native producer check even when its display message is missing. */
export function productionReason(option: ProductionOption): string | undefined {
  if (option.disabledReason) return option.disabledReason;
  const info = option.requirements;
  if (info === undefined) return;
  if (info?.producerReady === false) return '生产建筑尚未就绪';
  if (info?.producerReady !== true) return '生产建筑状态暂不可读';
  if (info.upgrade === 'missing') return gameObject(option.typeId)?.upgrade?.label ?? '需要科技升级';
  if ((info.upgrade !== 'not_required' && info.upgrade !== 'met') || !Array.isArray(info.missingStructures))
    return '科技状态暂不可读';
  if (info.missingStructures.length) return '需要' + (gameObject(info.missingStructures[0])?.name ?? '前置建筑');
}

export function findProductionOption(options: readonly ProductionOption[] | undefined, type: string) {
  if (!options) return;
  const exact = options.find(option => option.typeId === type);
  if (exact) return exact;
  const product = gameObject(type);
  if (!product) return;
  // Ground and naval producers use different IDs for the same Riptide kind.
  if (type !== product.kind) {
    const canonical = options.find(option => gameObject(option.typeId) === product);
    if (canonical) return canonical;
  }
  const matches = options.filter(option => gameObject(option.typeId)?.kind === product.kind);
  return matches.find(option => !productionReason(option)) ?? matches[0];
}
