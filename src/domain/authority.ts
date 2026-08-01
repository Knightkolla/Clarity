import type { ActionClass } from './actions/classes.js';
import { EXECUTABLE_CLASSES } from './actions/classes.js';

export type AuthorityErrorCode = 'action_not_executable' | 'policy_blocked';

export interface AuthorityDecision {
  authorized: boolean;
  errorCode?: AuthorityErrorCode;
  reason: string;
}

export interface AuthorityCheckParams {
  actionClass: ActionClass;
  orderTotalPaise: number;
  policyMaxOrderValuePaise: number;
}

// Class first, value second — never the other way around (CLAUDE.md). Severity is not a
// parameter here at all: whether a finding is 'blocking' or 'warning' has no path into this
// function, so it structurally cannot change the outcome.
export function checkAuthority(params: AuthorityCheckParams): AuthorityDecision {
  const { actionClass, orderTotalPaise, policyMaxOrderValuePaise } = params;

  if (!EXECUTABLE_CLASSES.has(actionClass)) {
    return {
      authorized: false,
      errorCode: 'action_not_executable',
      reason: `${actionClass} is never executable, at any order value; escalate to the assigned team instead.`,
    };
  }

  // Reached only for INTERNAL_RECORD, having already passed the class check.
  if (orderTotalPaise > policyMaxOrderValuePaise) {
    return {
      authorized: false,
      errorCode: 'policy_blocked',
      reason: `Order total (${orderTotalPaise} paise) exceeds the policy max of ${policyMaxOrderValuePaise} paise.`,
    };
  }

  return { authorized: true, reason: 'Authorized.' };
}
