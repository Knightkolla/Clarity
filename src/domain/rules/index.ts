import type { OrderContext } from '../context.js';
import { addressRejectedRule } from './addressRejected.js';
import { captureNotReflectedRule } from './captureNotReflected.js';
import { fulfillmentUnackedRule } from './fulfillmentUnacked.js';
import { oversellUnallocatableRule } from './oversellUnallocatable.js';
import { riskHoldUnclearedRule } from './riskHoldUncleared.js';
import type { Finding, Rule, Severity } from './types.js';

export const RULES: readonly Rule[] = [
  captureNotReflectedRule,
  oversellUnallocatableRule,
  fulfillmentUnackedRule,
  addressRejectedRule,
  riskHoldUnclearedRule,
];

const SEVERITY_ORDER: Record<Severity, number> = { blocking: 0, warning: 1 };

export function evaluateRules(ctx: OrderContext, now: Date): Finding[] {
  return RULES.map((rule) => rule.evaluate(ctx, now))
    .filter((finding): finding is Finding => finding !== null)
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

export type { Evidence, Finding, Rule, Severity } from './types.js';
