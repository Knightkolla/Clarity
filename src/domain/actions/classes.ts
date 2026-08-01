// The authority model, as data. Whether an action may execute is decided by its class,
// independently of how well evidenced a finding is (CLAUDE.md's second non-negotiable).
// Restricted descriptors exist as data, not code paths, so diagnose_order can name the
// correct escalation without ever implying executability (BUILD_SPEC section 6).

export type ActionClass =
  | 'EXTERNAL_EFFECT'
  | 'FINANCIAL_STATE'
  | 'PHYSICAL_STATE'
  | 'POLICY_DECISION'
  | 'INTERNAL_RECORD';

export const EXECUTABLE_CLASSES: ReadonlySet<ActionClass> = new Set(['INTERNAL_RECORD']);

export interface ActionDescriptor {
  id: string;
  class: ActionClass;
  summary: string;
  executable: boolean;
  assignedTeam?: string;
  // Set only on restricted, finding-specific descriptors — the two executable actions apply
  // to any finding uniformly, so they have none.
  findingId?: string;
}

function describeAction(params: {
  id: string;
  class: ActionClass;
  summary: string;
  assignedTeam?: string;
  findingId?: string;
}): ActionDescriptor {
  return { ...params, executable: EXECUTABLE_CLASSES.has(params.class) };
}

// Seven descriptors: the two executable INTERNAL_RECORD actions, plus one restricted
// descriptor per finding (not per class) — oversell_unallocatable and fulfillment_unacked are
// both PHYSICAL_STATE but escalate to different teams, and address_rejected /
// risk_hold_uncleared are both POLICY_DECISION with the same split, so each finding gets its
// own descriptor carrying its own team directly. Per DATA_MODEL.md section 6's mapping table.
export const ACTION_DESCRIPTORS: readonly ActionDescriptor[] = [
  describeAction({
    id: 'a_create_review_case',
    class: 'INTERNAL_RECORD',
    summary: 'Create a routed review case carrying the finding, its evidence, and the requesting actor.',
  }),
  describeAction({
    id: 'a_attach_diagnosis',
    class: 'INTERNAL_RECORD',
    summary:
      "Attach the diagnosis and evidence to the order's internal note, so the next person handling it doesn't re-investigate.",
  }),
  describeAction({
    id: 'a_reconcile_financial_status',
    class: 'FINANCIAL_STATE',
    summary: 'Reconcile order financial status against a confirmed processor capture.',
    assignedTeam: 'finance',
    findingId: 'capture_not_reflected',
  }),
  describeAction({
    id: 'a_reallocate_or_backorder',
    class: 'PHYSICAL_STATE',
    summary: 'Reallocate stock to the order or place the unallocatable line on backorder.',
    assignedTeam: 'inventory',
    findingId: 'oversell_unallocatable',
  }),
  describeAction({
    id: 'a_requeue_fulfillment_request',
    class: 'PHYSICAL_STATE',
    summary: 'Requeue the warehouse fulfillment request.',
    assignedTeam: 'fulfillment',
    findingId: 'fulfillment_unacked',
  }),
  describeAction({
    id: 'a_correct_delivery_address',
    class: 'POLICY_DECISION',
    summary: 'Correct the delivery address.',
    assignedTeam: 'support',
    findingId: 'address_rejected',
  }),
  describeAction({
    id: 'a_clear_or_cancel_hold',
    class: 'POLICY_DECISION',
    summary: 'Clear or cancel the risk hold.',
    assignedTeam: 'risk',
    findingId: 'risk_hold_uncleared',
  }),
];

export const ACTION_DESCRIPTORS_BY_ID: ReadonlyMap<string, ActionDescriptor> = new Map(
  ACTION_DESCRIPTORS.map((descriptor) => [descriptor.id, descriptor]),
);

const ACTION_DESCRIPTOR_BY_FINDING_ID: ReadonlyMap<string, ActionDescriptor> = new Map(
  ACTION_DESCRIPTORS.filter((descriptor) => descriptor.findingId !== undefined).map((descriptor) => [
    descriptor.findingId as string,
    descriptor,
  ]),
);

// The single lookup for "what resolves this finding, and what class/team does it carry" —
// there is exactly one descriptor per finding above, so this just finds it.
export function resolvingActionFor(findingId: string): ActionDescriptor {
  const descriptor = ACTION_DESCRIPTOR_BY_FINDING_ID.get(findingId);
  if (!descriptor) throw new Error(`No resolving action descriptor for finding: ${findingId}`);
  return descriptor;
}
