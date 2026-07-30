import type { OrderContext } from '../context.js';

export type Severity = 'blocking' | 'warning';

export interface Evidence {
  source: string;
  field: string;
  value: string | number | boolean | null;
  at: string | null;
}

export interface Finding {
  findingId: string;
  invariant: string;
  severity: Severity;
  title: string;
  explanation: string;
  evidence: Evidence[];
}

export interface Rule {
  id: string;
  severity: Severity;
  invariant: string;
  evaluate(ctx: OrderContext, now: Date): Finding | null;
}
