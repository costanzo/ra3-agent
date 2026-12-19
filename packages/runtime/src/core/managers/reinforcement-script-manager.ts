import type {
  ProductionInputV1,
  ReinforcementGoalV1,
  ReinforcementScriptStatus,
  ScriptRef,
} from '../../strategy-script';

export interface PreparedScript {
  readonly ref: ScriptRef;
  evaluate(input: ProductionInputV1): Promise<ReinforcementGoalV1 | null>;
  preview(input: ProductionInputV1): Promise<ReinforcementGoalV1 | null>;
}

export type ScriptPlan =
  | 'script_evaluating'
  | 'script_switching'
  | {
      goal: ReinforcementGoalV1 | null;
      version: ScriptRef;
    };

export class ReinforcementScriptManager {
  private revision = 0;
  private previous: PreparedScript | null = null;
  private requested?: { target: PreparedScript | null; after: number };
  private fault: ReinforcementScriptStatus['fault'] = null;
  private evaluated?: { sequence: number; plan: Exclude<ScriptPlan, string> };

  constructor(private current: PreparedScript | null) {}

  get active() {
    return this.current;
  }

  get status(): ReinforcementScriptStatus {
    return {
      revision: this.revision,
      active: this.current?.ref ?? null,
      previous: this.previous?.ref ?? null,
      pending: this.requested ? { target: this.requested.target?.ref ?? null } : null,
      fault: this.fault,
    };
  }

  request(action: 'activate' | 'revert' | 'builtin', target: PreparedScript | null, sequence: number): void {
    const next = action === 'revert' ? (this.requested ? this.current : this.previous) : target;
    this.requested = next?.ref.id === this.current?.ref.id ? undefined : { target: next, after: sequence };
    this.evaluated = undefined;
    this.fault = null;
    this.revision++;
  }

  apply(sequence: number, busy: boolean): void {
    if (!this.requested || busy || sequence <= this.requested.after) return;
    this.previous = this.current;
    this.current = this.requested.target;
    this.requested = undefined;
    this.evaluated = undefined;
    this.revision++;
  }

  plan(sequence: number): ScriptPlan | undefined {
    if (this.requested) return 'script_switching';
    if (!this.current) return;
    return this.evaluated?.sequence === sequence ? this.evaluated.plan : 'script_evaluating';
  }

  accept(sequence: number, revision: number, goal: ReinforcementGoalV1 | null): void {
    if (!this.current || this.requested || revision !== this.revision) return;
    this.evaluated = { sequence, plan: { goal, version: this.current.ref } };
  }

  fail(revision: number, reason: string): boolean {
    if (!this.current || this.requested || revision !== this.revision) return false;
    this.fault = { version: this.current.ref, reason };
    this.current = this.previous;
    this.previous = null;
    this.evaluated = undefined;
    this.revision++;
    return true;
  }
}
