// The shape approved by preview_action and re-verified by apply_action (BUILD_SPEC section
// 7). Deliberately generic across both executable actions rather than one shape per action,
// since the token only ever hashes "changes: DiffChange[]" — a single, uniform structure to
// hash consistently regardless of which action produced it.

export interface DiffChange {
  table: string;
  operation: 'insert' | 'update';
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
}

export interface Diff {
  action_id: string;
  order_id: number;
  summary: string;
  changes: DiffChange[];
}
