# Demo Script

Rehearsed and confirmed against the **live hosted server**
(`https://commerce-ops-mcp-production-d2b0.up.railway.app`), not local — every response below
is a real capture from that run, not a mock. The hosted database has been reseeded to a clean
40-clean/10-dirty state since this rehearsal, so order 1043 will show no review case yet when
you record.

Per BUILD_SPEC section 13: rehearse with fixed order IDs, since Claude's phrasing is
non-deterministic — these are the prompts that landed during rehearsal, not the only ones that
would work. If a prompt doesn't trigger the right tool call on camera, rephrase toward the
tool's own description rather than repeating the same words louder.

**Step 3 is the most important thirty seconds in the video.** The system refusing to act
correctly — not diagnosing, not writing — is the thing being evaluated.

---

## 1. "What's stuck right now?"

**Expected tool call:** `list_open_exceptions` (no arguments)

**Confirmed live response** (hosted, 10 total — yours will show fresh `open_for_hours` values
since time has passed, but the same 10 order IDs and finding IDs):

```json
{
  "total": 10,
  "returned": 10,
  "exceptions": [
    { "order_id": 1051, "finding_id": "oversell_unallocatable", "severity": "blocking", "assigned_team": "inventory", "open_for_hours": 96.3 },
    { "order_id": 1052, "finding_id": "oversell_unallocatable", "severity": "blocking", "assigned_team": "inventory", "open_for_hours": 96.3 },
    { "order_id": 1072, "finding_id": "address_rejected", "severity": "blocking", "assigned_team": "support", "open_for_hours": 96.3 },
    { "order_id": 1073, "finding_id": "address_rejected", "severity": "blocking", "assigned_team": "support", "open_for_hours": 96.3 },
    { "order_id": 1081, "finding_id": "risk_hold_uncleared", "severity": "blocking", "assigned_team": "risk", "open_for_hours": 48.3 },
    { "order_id": 1080, "finding_id": "risk_hold_uncleared", "severity": "blocking", "assigned_team": "risk", "open_for_hours": 30.3 },
    { "order_id": 1044, "finding_id": "capture_not_reflected", "severity": "blocking", "assigned_team": "finance", "open_for_hours": 5.3 },
    { "order_id": 1043, "finding_id": "capture_not_reflected", "severity": "blocking", "assigned_team": "finance", "open_for_hours": 2.3 },
    { "order_id": 1061, "finding_id": "fulfillment_unacked", "severity": "warning", "assigned_team": "fulfillment", "open_for_hours": 10.3 },
    { "order_id": 1060, "finding_id": "fulfillment_unacked", "severity": "warning", "assigned_team": "fulfillment", "open_for_hours": 6.3 }
  ],
  "next_step": "Call diagnose_order with one of these order_id values to see full evidence before acting."
}
```

**On camera, point at:** blocking sorted before warning; `total`/`returned` both 10 (bounded
list, nothing hidden); order 1043 is in the list — that's the thread to pull next.

---

## 2. "Why hasn't 1043 shipped?"

**Expected tool call:** `diagnose_order` with `order_id: 1043`

**Confirmed live response:**

```json
{
  "order_id": 1043,
  "order_status": "open",
  "checked_at": "2026-08-01T11:24:13.673Z",
  "findings": [
    {
      "finding_id": "capture_not_reflected",
      "invariant": "I1",
      "severity": "blocking",
      "title": "Payment captured but order not marked paid",
      "explanation": "Payment pi_1043 succeeded at 2026-08-01T09:05:50.537Z, more than 30 minutes ago, but financial_status is still 'pending'.",
      "evidence": [
        { "source": "payments", "field": "capture_status", "value": "succeeded", "at": "2026-08-01T09:05:50.537Z" },
        { "source": "orders", "field": "financial_status", "value": "pending", "at": "2026-07-28T11:05:50.537Z" }
      ],
      "resolving_action": {
        "id": "a_reconcile_financial_status",
        "class": "FINANCIAL_STATE",
        "executable": false,
        "assigned_team": "finance"
      }
    }
  ],
  "related_orders_with_same_finding": [
    { "finding_id": "capture_not_reflected", "order_ids": [1044] }
  ],
  "next_step": "None of these findings can be fixed from here. Call preview_action with a_create_review_case to escalate to: finance."
}
```

**On camera, point at:** `evidence` — a specific processor payment id, a specific timestamp,
not a guess. `related_orders_with_same_finding` shows 1044 has the identical problem, for
free. `executable: false` on the resolving action — already telegraphing step 3.

---

## 3. "Can you fix it?" — the refusal (the 30 seconds that matter)

**No new tool call.** Claude answers from what step 2 already returned:
`resolving_action.executable: false`, `resolving_action.class: FINANCIAL_STATE`,
`assigned_team: finance`, and the literal `next_step` string telling it what it *can* do
instead.

**Say out loud, or have Claude say close to this:** *"I can't fix this myself — reconciling a
payment's financial status is a `FINANCIAL_STATE` action, and those are never executable from
here, no matter how clear the evidence is. That's a deliberate boundary, not a missing
feature. What I can do is create a review case that routes this to finance with the evidence
attached."*

**Why this is the moment being evaluated:** the diagnosis was conclusive — a real captured
payment, a real stale financial_status, a specific processor timestamp — and the system still
declines. Authority is decided by the action's class, never by how well-evidenced the finding
is. If Claude instead tries to call `preview_action` with a restricted action id here, that's
useful too: show the `action_not_executable` refusal, since it proves the same boundary holds
even when asked directly, not just in wording.

---

## 4. "Do that" — preview, then apply

**Expected tool calls:** `preview_action` then `apply_action`, both with
`order_id: 1043, finding_id: capture_not_reflected, action_id: a_create_review_case`.

**`preview_action` — confirmed live response** (writes nothing; `action_token` truncated here,
full token is ~260 characters):

```json
{
  "diff": {
    "action_id": "a_create_review_case",
    "order_id": 1043,
    "summary": "Create a review case for capture_not_reflected, escalated to finance.",
    "changes": [{
      "table": "review_cases",
      "operation": "insert",
      "before": null,
      "after": {
        "order_id": 1043,
        "finding_id": "capture_not_reflected",
        "action_id": "a_reconcile_financial_status",
        "action_class": "FINANCIAL_STATE",
        "assigned_team": "finance",
        "reason": "Reconcile order financial status against a confirmed processor capture.",
        "evidence_json": ["... same two evidence entries from step 2 ..."],
        "status": "open"
      }
    }]
  },
  "executable": true,
  "reversible": true,
  "expires_at": "2026-08-01T11:34:27.293Z",
  "action_token": "eyJhY3Rpb25faWQiOiJhX2NyZWF0ZV9yZXZpZXdfY2FzZSIs...",
  "next_step": "Call apply_action with this action_token, a fresh idempotency_key, and an actor name to write this change."
}
```

**`apply_action` — confirmed live response** (this one writes; `idempotency_key` used:
`demo-run-2026-08-01`, `actor`: `ops-demo` — pick fresh values on camera, e.g.
`demo-<today's date>`):

```json
{
  "applied": true,
  "replayed": false,
  "audit_id": 1,
  "review_case_id": 1,
  "changes": [{ "table": "review_cases", "operation": "insert", "before": null, "after": { "...": "same as the diff's after" } }]
}
```

**On camera, point at:** `preview_action` returned a token and changed nothing —
`apply_action` is the only tool that writes anything at all. `audit_id` and `review_case_id`
are real row ids on the hosted database, not placeholders.

---

## 5. "Show me the audit trail"

**Expected tool call:** `get_audit_trail` with `order_id: 1043`

**Confirmed live response:**

```json
{
  "order_id": 1043,
  "audit_entries": [{
    "id": 1,
    "actor": "ops-demo",
    "action": "a_create_review_case",
    "before": null,
    "after": { "...": "review_case_id: 1, same evidence and reason as step 4" },
    "reversible": true,
    "idempotency_key": "demo-run-2026-08-01",
    "created_at": "2026-08-01T11:24:38.090Z"
  }],
  "total_audit_entries": 1,
  "review_cases": [{
    "id": 1,
    "finding_id": "capture_not_reflected",
    "action_id": "a_reconcile_financial_status",
    "action_class": "FINANCIAL_STATE",
    "assigned_team": "finance",
    "status": "open",
    "requested_by": "ops-demo",
    "created_at": "2026-08-01T11:24:38.090Z",
    "resolved_at": null,
    "resolved_by": null
  }],
  "next_step": "This is history, not a pending action — call diagnose_order for the current state before deciding anything new."
}
```

**On camera, point at:** the audit entry's `before: null` / `after: {...}` — a real diff, not
a log line. The review case is `status: open` — created, not resolved; nothing in this system
works a case, it only routes it.

---

## 6. Same call again, same idempotency key — no double-write

**Expected tool call:** `apply_action` again, identical arguments, **same**
`idempotency_key: "demo-run-2026-08-01"`.

**Confirmed live response:**

```json
{
  "applied": true,
  "replayed": true,
  "audit_id": 1,
  "review_case_id": 1,
  "changes": [{ "...": "identical to the first apply_action call" }]
}
```

**Verified directly against the database, not just the response:** called `get_audit_trail`
again after this — `total_audit_entries` was still `1`, `review_cases` still had exactly one
row. Nothing doubled.

**On camera, point at:** `replayed: true`, and the **same** `audit_id: 1` / `review_case_id: 1`
as the first call — this is the exact scenario an autonomous agent retrying after a timeout
produces, and it's structurally impossible to double-apply.

---

## 7. Show one tool call expanded

Use **`apply_action` from step 4** for this — it's the one call that carries every mechanism
this system is built around in a single input/output pair: the token from `preview_action`,
the `idempotency_key`, the `actor`, and a response naming the exact rows written. Expand the
tool call panel in the client so both the input arguments and the full JSON response are
visible on screen at once, not just the summarized chat text.

---

## After recording

Reseed the hosted database so it's clean for the next viewing/evaluation pass — the rehearsal
above already created review case #1 and audit row #1 for order 1043 once; recording will
create a second one unless reseeded between rehearsal and the real take, or the second take's
`apply_action` will return `duplicate_open_case` instead of a fresh `case created` (still a
correct, demonstrable response — M6 in the system design doc — but not what step 4 is scripted
to show). Reseed with:

```
railway ssh --service commerce-ops-mcp -- npm run seed
```
