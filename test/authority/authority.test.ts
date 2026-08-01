import { describe, expect, it } from 'vitest';
import { ACTION_DESCRIPTORS, resolvingActionFor } from '../../src/domain/actions/classes.js';
import { checkAuthority } from '../../src/domain/authority.js';
import { fulfillmentUnackedRule } from '../../src/domain/rules/fulfillmentUnacked.js';
import { oversellUnallocatableRule } from '../../src/domain/rules/oversellUnallocatable.js';

const POLICY_MAX = 500_000;

const RESTRICTED_ACTIONS = ACTION_DESCRIPTORS.filter((descriptor) => descriptor.findingId !== undefined);

describe('authority gate', () => {
  it.each(RESTRICTED_ACTIONS)(
    'refuses the restricted action for $findingId with action_not_executable, regardless of order value',
    (action) => {
      for (const orderTotalPaise of [0, 1, POLICY_MAX, POLICY_MAX * 10]) {
        const decision = checkAuthority({
          actionClass: action.class,
          orderTotalPaise,
          policyMaxOrderValuePaise: POLICY_MAX,
        });
        expect(decision.authorized).toBe(false);
        expect(decision.errorCode).toBe('action_not_executable');
      }
    },
  );

  it('permits INTERNAL_RECORD at or under the policy threshold and refuses above it', () => {
    const atThreshold = checkAuthority({
      actionClass: 'INTERNAL_RECORD',
      orderTotalPaise: POLICY_MAX,
      policyMaxOrderValuePaise: POLICY_MAX,
    });
    expect(atThreshold.authorized).toBe(true);
    expect(atThreshold.errorCode).toBeUndefined();

    const overThreshold = checkAuthority({
      actionClass: 'INTERNAL_RECORD',
      orderTotalPaise: POLICY_MAX + 1,
      policyMaxOrderValuePaise: POLICY_MAX,
    });
    expect(overThreshold.authorized).toBe(false);
    expect(overThreshold.errorCode).toBe('policy_blocked');
  });

  it('gates a blocking finding and a warning finding with the same action class identically', () => {
    // oversell_unallocatable is 'blocking', fulfillment_unacked is 'warning' (phase 2), and
    // both resolve through PHYSICAL_STATE — a real pair to prove severity is not an input.
    expect(oversellUnallocatableRule.severity).toBe('blocking');
    expect(fulfillmentUnackedRule.severity).toBe('warning');

    const blockingClass = resolvingActionFor(oversellUnallocatableRule.id).class;
    const warningClass = resolvingActionFor(fulfillmentUnackedRule.id).class;
    expect(blockingClass).toBe('PHYSICAL_STATE');
    expect(warningClass).toBe('PHYSICAL_STATE');

    const blockingDecision = checkAuthority({
      actionClass: blockingClass,
      orderTotalPaise: 999_999_999,
      policyMaxOrderValuePaise: POLICY_MAX,
    });
    const warningDecision = checkAuthority({
      actionClass: warningClass,
      orderTotalPaise: 999_999_999,
      policyMaxOrderValuePaise: POLICY_MAX,
    });

    expect(blockingDecision).toEqual(warningDecision);
  });
});
