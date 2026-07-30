# System Design

## Commerce Operations MCP

<div class="subtitle">
Kartikeya &middot; DiligenceAI take-home &middot; Version 0.3 &middot; 30 July 2026
</div>

<div class="companion">
Companion document: <strong>Data Model and Authority Boundary</strong> — entities, relationships,
statuses, invariants and rationale. This document covers architecture, the MCP surface, and
safety. Data model detail is not repeated here.
</div>

<div class="pagebreak"></div>

<nav class="toc">
<div class="toch">Contents</div>
<a href="#s1"><span>1</span> Summary</a>
<a href="#s2"><span>2</span> Design principles</a>
<a href="#s3"><span>3</span> Request lifecycle</a>
<a href="#s4"><span>4</span> Components</a>
<a href="#s5"><span>5</span> MCP surface</a>
<a href="#s6"><span>6</span> Authority model</a>
<a href="#s7"><span>7</span> Safety mechanisms</a>
<a href="#s8"><span>8</span> Failure modes</a>
<a href="#s9"><span>9</span> Verification</a>
<a href="#s10"><span>10</span> Deployment and operations</a>
<a href="#s11"><span>11</span> Scope and limitations</a>
<a href="#s12"><span>12</span> Change log</a>
</nav>

<div class="pagebreak"></div>

## 1. Summary {#s1}

An online store's operations team cannot answer the most common customer question they receive:
why has my order not shipped. The answer lives across the payment processor's records, the
inventory system and the warehouse queue. A frontline operator has access to none of them, so
every exception becomes a message to an engineer, who runs a handful of queries, corrects
something by hand, and returns to their own work. This repeats several times a week.

This system gives the operator a way to get that answer themselves, and to route the fix to the
right team with the evidence already attached, without an engineer in the loop.

It is delivered as a remotely hosted MCP server. An operator works inside a general AI chat
client, asks in plain language, and the client calls the server's tools to retrieve evidence,
diagnose the cause, and record a next action.

<div class="diagram">
<!-- DIAGRAM:context -->
<div class="caption">Figure 1. System context. The server is the only component in scope. The chat client and the operator sit outside it.</div>
</div>

**What it does.** Detects five classes of stalled order against explicit data invariants,
explains each with the underlying field values and timestamps, identifies which team owns the
resolution, and records a routed review case or an internal note under human confirmation.

**What it does not do.** It does not contact the payment processor, alter stock, requeue
fulfillment, correct addresses or clear fraud holds. Those actions are recognised, described and
escalated, never executed. Section 6 explains why that boundary is drawn where it is.

## 2. Design principles {#s2}

Three commitments shape every decision below.

### P1. The model never determines correctness

Diagnosis is deterministic TypeScript evaluated against a single database snapshot. The same
order produces the same findings on every call. The language model orchestrates tool calls and
phrases results for a human reader; it does not decide what is wrong.

This matters because an operator acts on the answer. A plausible-sounding guess that reaches a
customer, or triggers a write, is worse than no answer at all.

### P2. Authority is independent of confidence

A finding can be conclusive and still not authorize a write. Whether an action may execute is
determined by the class of change it makes, not by how well evidenced the diagnosis is.

Certainty and permission are separate axes. The system is designed so that being right about a
payment discrepancy grants no ability to alter payment state.

### P3. Safety is structural, not procedural

Every constraint is enforced by something the model cannot route around: signed tokens,
database constraints, transaction boundaries, an authority check re-run at execution time. None
of it depends on the model reading and following an instruction.

Tool descriptions still explain the intended sequence, because a well-guided agent produces a
better conversation. But no guarantee rests on that guidance being followed.

## 3. Request lifecycle {#s3}

One order, end to end. Order 1043 has been paid by the customer but never shipped.

<div class="diagram">
<!-- DIAGRAM:lifecycle -->
<div class="caption">Figure 2. Six steps from an operator's question to a durable, audited record.</div>
</div>

**1. The operator asks.** "Order 1043 hasn't shipped and the customer is asking why." The chat
client selects tools from their descriptions. No routing logic is written by hand.

**2. Snapshot.** `diagnose_order` opens a `REPEATABLE READ` transaction and loads one order
context: order, lines, payments, inventory positions, fulfillment records. Every rule evaluates
against that one snapshot, so no two rules can disagree because they read different data.

**3. Rules evaluate.** Five rules run. Each is the negation of a documented invariant plus a
tolerance window. For 1043, the capture succeeded at the processor but the order's financial
status never changed, and the elapsed time exceeds the settlement grace period.

**4. Evidence assembles.** The finding carries the raw field values that produced it, each with
its own timestamp and source table, rather than a summary. The operator can quote it to the
customer. A reviewer can check the conclusion instead of trusting it.

**5. Authority resolves.** The resolving action is a change to order financial state. That class
is not executable. The system names the owning team, describes what would need to happen, and
offers the action it can take: create a routed review case carrying the evidence.

**6. Confirm, then record.** `preview_action` returns the exact record that would be written and
a signed token bound to it. On confirmation, `apply_action` re-verifies authority, recomputes the
change, compares it against the token, and commits the case together with its audit row in a
single transaction.

The operator now has an answer for the customer and the finance team has a case with the
evidence already attached. No engineer was involved.

## 4. Components {#s4}

Four layers. Dependencies point in one direction only.

<table class="grid">
<thead><tr><th>Layer</th><th>Owns</th><th>Depends on</th></tr></thead>
<tbody>
<tr><td><strong>Transport</strong></td><td>HTTP, MCP protocol handling, streamable HTTP transport in stateless mode, bearer token check</td><td>MCP SDK, Express</td></tr>
<tr><td><strong>Tools</strong></td><td>Six tool definitions: schemas, descriptions, annotations, response shaping</td><td>Domain</td></tr>
<tr><td><strong>Domain</strong></td><td>Snapshot loading, rule evaluation, action classification, authority gate, diff computation, write execution</td><td>Infrastructure</td></tr>
<tr><td><strong>Infrastructure</strong></td><td>Postgres pool, migrations, deterministic seed, token signing, error catalogue</td><td>Postgres</td></tr>
</tbody>
</table>

**The domain layer imports nothing from MCP.** Rules and actions are plain functions over plain
data. This is deliberate: it means the diagnostic logic is unit-testable without a transport, and
the same logic would serve a REST endpoint or a scheduled job without modification. The tools
layer is a thin adapter that shapes domain output for an agent reader.

**Stateless transport.** The server holds no session state between calls. Every tool call carries
everything it needs. Two consequences: the server can run behind a load balancer with no
coordination, and an agent calling tools out of order or in parallel cannot corrupt a
conversation's state, because there is none to corrupt.

### Read strategy

Two shapes of read, with materially different costs.

`diagnose_order` loads one order and its related records in a single joined query. A single
statement in Postgres already observes one consistent snapshot, so the guarantee that every
rule sees identical data comes from issuing one statement rather than from an isolation level.
An explicit transaction is required only where a read spans multiple statements.

`list_open_exceptions` is the expensive path, not diagnosis. Evaluating every rule against
every open order by loading one context per order is an N+1 pattern that scales with the size
of the order book rather than with the size of the answer. The sweep is therefore expressed as
one set-based query per rule, returning identifiers and finding types only. Full detail is
loaded when the operator opens a specific order.

The cost of that choice is that each rule exists in two forms: a TypeScript predicate used for
detail and explanation, and a SQL predicate used for the sweep. Duplicated logic drifts, so a
test asserts both forms agree across the entire seeded dataset. The alternative, a periodically
refreshed materialised view, was rejected because it introduces staleness and a refresh
schedule for a workload that does not need either.

### Session state

The one piece of state that crosses calls is the preview token, and that is passed explicitly by
the caller and verified cryptographically rather than looked up in a session. It behaves like a
signed nonce, not a cookie.

## 5. MCP surface {#s5}

Six tools, shaped around the operator's workflow rather than around database tables.

<table class="grid">
<thead><tr><th>Tool</th><th>Purpose</th><th>Writes</th></tr></thead>
<tbody>
<tr><td><code>list_open_exceptions</code></td><td>The worklist. Every order currently stalled, as summary lines</td><td>No</td></tr>
<tr><td><code>find_order</code></td><td>Lookup by order number, email or phone, because a customer rarely quotes an order number</td><td>No</td></tr>
<tr><td><code>diagnose_order</code></td><td>Evaluates all rules and returns findings with evidence and the resolving action's class</td><td>No</td></tr>
<tr><td><code>preview_action</code></td><td>Shows the exact record that would be written and issues a bound token</td><td>No</td></tr>
<tr><td><code>apply_action</code></td><td>The only tool that writes. Requires a valid token and an idempotency key</td><td>Yes</td></tr>
<tr><td><code>get_audit_trail</code></td><td>What changed, who requested it, and any review cases raised</td><td>No</td></tr>
</tbody>
</table>

### Descriptions are the interface

The consumer is an agent reading tool descriptions at runtime, not a developer reading
documentation. Three consequences shape how the surface is written.

**Front-loaded.** The most important sentence goes first. An agent may not read to the end of a
description. `apply_action` opens by stating that it writes live data and requires a token from
`preview_action`.

**Negative guidance included.** Each description states when *not* to use the tool and what to
use instead. Without it, an agent reaches for the closest-matching name.

**Instructions travel in the payload.** Every response includes a `next_step` field naming the
agent's next call. Descriptions are read once at connection time and skimmed; responses are read
in full, every time.

### Response shape

Each tool returns machine-readable `structuredContent` alongside a human-readable text
rendering. Responses are bounded: `list_open_exceptions` returns summary lines with a cap, never
full order records, and multi-match lookups are truncated with the total reported. An agent that
exhausts its context window degrades in ways that are hard to diagnose, so payload size is a
correctness concern rather than a performance one.

### Annotations, and their limit

Read-only tools are marked `readOnlyHint`. `apply_action` is marked `destructiveHint` and
`idempotentHint`.

These are advisory signals to the client and carry no enforcement. Every constraint they
describe is independently enforced server-side. A client that ignores every annotation cannot
cause a restricted write.

## 6. Authority model {#s6}

The central design decision. Diagnostic confidence does not confer permission to act.

Every action the system can name is assigned a class. The class determines whether it may
execute.

<table class="grid">
<thead><tr><th>Class</th><th>Covers</th><th>Executable</th></tr></thead>
<tbody>
<tr><td><code>EXTERNAL_EFFECT</code></td><td>Any call to a payment processor, carrier or warehouse system</td><td class="no">Never</td></tr>
<tr><td><code>FINANCIAL_STATE</code></td><td>Financial status, captures, voids, refunds, holds</td><td class="no">Never</td></tr>
<tr><td><code>PHYSICAL_STATE</code></td><td>Stock allocation or reservation, fulfillment requeue</td><td class="no">Never</td></tr>
<tr><td><code>POLICY_DECISION</code></td><td>Address correction, fraud clearance</td><td class="no">Never</td></tr>
<tr><td><code>INTERNAL_RECORD</code></td><td>Review cases, internal notes</td><td class="yes">Gated</td></tr>
</tbody>
</table>

<div class="diagram">
<!-- DIAGRAM:authority -->
<div class="caption">Figure 3. The gate evaluates action class before order value. A restricted class is refused at any value.</div>
</div>

Class is checked first, value second. A restricted class is refused regardless of order value,
so the value threshold applies only within the executable class. Ordering the checks the other
way would let a low-value order authorize a restricted write.

### The escalation set is computed, not chosen

Because every finding's resolving action carries a class, the set of findings that escalate falls
out of the classification. It is not a list selected by judgement or by count.

<table class="grid">
<thead><tr><th>Finding</th><th>Resolving action</th><th>Class</th><th>Routed to</th></tr></thead>
<tbody>
<tr><td><code>capture_not_reflected</code></td><td>Reconcile order financial status</td><td>FINANCIAL_STATE</td><td>finance</td></tr>
<tr><td><code>oversell_unallocatable</code></td><td>Reallocate stock or backorder</td><td>PHYSICAL_STATE</td><td>inventory</td></tr>
<tr><td><code>fulfillment_unacked</code></td><td>Requeue the warehouse request</td><td>PHYSICAL_STATE</td><td>fulfillment</td></tr>
<tr><td><code>address_rejected</code></td><td>Correct the delivery address</td><td>POLICY_DECISION</td><td>support</td></tr>
<tr><td><code>risk_hold_uncleared</code></td><td>Clear or cancel the hold</td><td>POLICY_DECISION</td><td>risk</td></tr>
</tbody>
</table>

Adding a sixth rule later requires classifying its resolving action, and its escalation
behaviour follows automatically. The boundary does not need to be re-litigated per rule.

### What remains executable

Two actions, both `INTERNAL_RECORD`.

**Create a review case.** Writes a routed case carrying the finding, an evidence snapshot and the
requesting operator. This *is* the escalation, and it is a genuine write with genuine hazards: a
duplicate case means two people investigating the same problem. It therefore passes through the
full preview, token, idempotency and audit path rather than being treated as a harmless insert.

**Attach the diagnosis.** Writes the finding and its evidence to the order as an internal note,
so the next operator handling the same order does not repeat the investigation.

Neither moves money, alters stock, nor contacts an external system.

### Language follows authority

The phrase describing an action as directly executable appears in output only when its class is
executable. A restricted action is presented as evidence plus a named owner, never as something
the operator can apply from the conversation. Describing an unavailable fix as available is a
product failure independent of whether the write is actually blocked.

## 7. Safety mechanisms {#s7}

Each mechanism is stated as the threat it addresses, the mechanism itself, and how it is
verified. A mechanism without a test is a claim.

### M1 &middot; Preview and apply are separate tools

<div class="threat">
<p><strong>Threat.</strong> A single combined tool lets the model diagnose and write in one call.
The operator sees the change only after it has happened, and confirmation becomes cosmetic.</p>
<p><strong>Mechanism.</strong> Two tools. <code>preview_action</code> computes the change and
writes nothing. <code>apply_action</code> refuses to run without a token that only
<code>preview_action</code> issues.</p>
<p><strong>Verified by.</strong> Calling <code>apply_action</code> with no token, and with a token
issued for a different action, both rejected.</p>
</div>

### M2 &middot; The token binds to a hash of the change

<div class="threat">
<p><strong>Threat.</strong> An operator approves a change, the order moves underneath them, and
the write lands on different data than the one they saw. Approval was given for something that
no longer applies.</p>
<p><strong>Mechanism.</strong> The token carries a hash of the computed change alongside the
order, action and expiry, signed with a server secret. On apply, the change is recomputed from
current data, re-hashed, and compared. A mismatch is refused as a stale preview.</p>
<p>The guarantee is not that a preview happened. It is that what was approved is still what will
happen. This is optimistic concurrency control, the same mechanism as a conditional HTTP write.</p>
<p><strong>Verified by.</strong> Mutating the order between preview and apply, and asserting the
apply is refused.</p>
</div>

### M3 &middot; Authority is re-checked at execution

<div class="threat">
<p><strong>Threat.</strong> A token is treated as a capability. A change in policy, or a token
obtained under different conditions, results in a restricted write executing.</p>
<p><strong>Mechanism.</strong> The authority gate runs again inside <code>apply_action</code>. A
valid token is necessary but never sufficient. Policy is consulted at the moment of writing, not
at the moment of previewing.</p>
<p><strong>Verified by.</strong> Attempting each of the five restricted actions with a
well-formed token, and asserting all five are refused.</p>
</div>

### M4 &middot; Writes are idempotent by key

<div class="threat">
<p><strong>Threat.</strong> The caller is an autonomous agent behind a network. Timeouts and
retries are normal. A retried write applies the change twice.</p>
<p><strong>Mechanism.</strong> <code>apply_action</code> requires an idempotency key, held under a
unique constraint on the audit log. A repeated key returns the original response, marked as a
replay, and writes nothing.</p>
<p><strong>Verified by.</strong> Two calls with the same key produce one audit row and a replay
flag on the second. Two calls with different keys produce two rows.</p>
</div>

### M5 &middot; Write and audit commit together

<div class="threat">
<p><strong>Threat.</strong> A change succeeds and its audit record fails, or the reverse. The
history stops matching the state, and nobody can tell which is wrong.</p>
<p><strong>Mechanism.</strong> Both statements execute in one transaction. A state change without
its audit row is impossible by construction rather than by convention.</p>
<p><strong>Verified by.</strong> Forcing a failure after the target write and asserting the audit
row is rolled back, and the inverse.</p>
</div>

### M6 &middot; Duplicate cases are structurally impossible

<div class="threat">
<p><strong>Threat.</strong> The same problem is escalated twice and two people investigate it in
parallel. Wasted effort, and possibly two conflicting resolutions.</p>
<p><strong>Mechanism.</strong> A partial unique index permits at most one open case per order and
finding. A second attempt returns the existing case identifier rather than an error.</p>
<p><strong>Verified by.</strong> Raising the same case twice and asserting one row exists and the
second call returns the first identifier.</p>
</div>

### M7 &middot; Responses are bounded

<div class="threat">
<p><strong>Threat.</strong> A tool returns an unbounded result set. The agent's context fills, and
its behaviour degrades in ways that look like reasoning failures rather than a payload problem.</p>
<p><strong>Mechanism.</strong> Every list is capped and reports its total separately from what was
returned. Summary shapes are returned by default with detail available on request.</p>
<p><strong>Verified by.</strong> Response size assertions on the worklist and on multi-match
lookups.</p>
</div>

## 8. Failure modes {#s8}

<table class="grid">
<thead><tr><th>Condition</th><th>Behaviour</th><th>What the agent sees</th></tr></thead>
<tbody>
<tr><td>Database unreachable</td><td>Tool call fails, nothing partially applied</td><td>Retryable error naming the condition</td></tr>
<tr><td>Preview token expired</td><td>Refused</td><td>Retryable, instructed to preview again</td></tr>
<tr><td>Order changed after preview</td><td>Refused</td><td>Retryable, instructed to preview again</td></tr>
<tr><td>Token signature invalid</td><td>Refused</td><td>Not retryable, instructed to preview</td></tr>
<tr><td>Restricted action attempted</td><td>Refused</td><td>Not retryable, given the owning team and told to raise a case</td></tr>
<tr><td>Order value above threshold</td><td>Refused</td><td>Not retryable, instructed to escalate to a supervisor</td></tr>
<tr><td>Agent invents an order identifier</td><td>Not found</td><td>Instructed to use <code>find_order</code></td></tr>
<tr><td>Agent calls apply without preview</td><td>Refused at token check</td><td>Instructed to preview first</td></tr>
<tr><td>Agent retries after a timeout</td><td>Idempotency key resolves it</td><td>Original result, marked as a replay</td></tr>
<tr><td>Concurrent diagnose and apply</td><td>Snapshot isolation; apply detects the drift</td><td>Stale preview, instructed to re-run</td></tr>
<tr><td>Inventory feed stale</td><td>Diagnosed, not corrected</td><td>Finding includes the feed's own sync timestamp as evidence</td></tr>
</tbody>
</table>

Every error carries a code, a message written for an agent reader, and an explicit retryable
flag. Messages name the next action rather than the internal fault, and no stack trace crosses
the wire. An agent that receives a bare protocol error retries blindly; an agent told which tool
to call next recovers without a human.

## 9. Verification {#s9}

Tests target consequences rather than coverage. Each group below maps to a way the system could
harm a real operations team.

<table class="grid">
<thead><tr><th>Group</th><th>Count</th><th>Risk addressed</th></tr></thead>
<tbody>
<tr><td>Rule detection</td><td>5</td><td>A real problem goes unnoticed</td></tr>
<tr><td>Rule silence on healthy orders</td><td>5</td><td>False alarms erode trust in the tool</td></tr>
<tr><td>Authority gate</td><td>6</td><td>A restricted change executes</td></tr>
<tr><td>Token integrity</td><td>4</td><td>An unapproved or stale change is applied</td></tr>
<tr><td>Idempotency and duplicate suppression</td><td>3</td><td>Retries or duplicate cases multiply work</td></tr>
<tr><td>Atomicity</td><td>2</td><td>State and history diverge</td></tr>
<tr><td>Snapshot consistency</td><td>1</td><td>Two rules disagree because they read different data</td></tr>
</tbody>
</table>

The false-positive group deserves particular note. The synthetic dataset holds forty orders that
violate no invariant, and every rule is asserted silent across all of them. A diagnostic tool
that cries wolf is abandoned by its users within a week, so silence on healthy data is tested as
rigorously as detection on broken data.

**Runtime verification.** Beyond the test suite, an invariant checker runs over the seeded
dataset and reports which invariant each intentionally broken order violates. This makes the
relationship between the data model and the rule set directly observable rather than asserted. A
health endpoint reports database connectivity and seeded record counts.

## 10. Deployment and operations {#s10}

A single stateless service and a managed Postgres instance. No queues, no cache, no background
workers. The workload is request-scoped and low volume; anything more would be infrastructure
without a purpose.

<div class="diagram">
<!-- DIAGRAM:writepath -->
<div class="caption">Figure 4. The write path. Every gate is server-side and independent of client behaviour.</div>
</div>

**Configuration** is parsed and validated at startup. A missing or malformed value causes the
process to exit with a message naming the variable, rather than defaulting silently and failing
later in a way that is hard to trace.

**Access** to the MCP endpoint requires a bearer token. Credentials are scoped to this assessment
and rotated after submission. No production credentials exist anywhere in the system, and all
data is synthetic.

**Health** is reported at a dedicated endpoint returning database connectivity, seeded record
counts and a version string, so the deployment can be verified without opening a chat client.

**Read and write boundaries.** Every commerce table the system touches is read-only: orders,
order lines, payments, inventory and fulfillments are never written. Every table the system
writes is owned by operations: review cases, the audit log, and order notes. That split is not
incidental. It is the line along which this service would separate from the customer-facing
primary in a real deployment: detection and worklist sweeps would run against a replica or an
operational data store, with the operations tables alongside it, so that ops workload never
reaches the database serving customers. Moving to that topology is a deployment change rather
than a redesign.

The consequence worth stating is that replication lag would make diagnosis read slightly stale
data. The stale-preview check already covers the resulting race, since it recomputes and
compares at execution time. The tolerance windows would need to account for lag rather than
assuming a single clock.

**Cold start.** The hosting tier suspends idle instances. The first request after a period of
inactivity may take up to thirty seconds while the instance and database connection resume.
Subsequent calls are unaffected.

## 11. Scope and limitations {#s11}

### In scope

One workflow, end to end: diagnose a stalled order, present evidence, and record a routed next
action under human confirmation. Five detection rules. Six MCP tools. Two executable actions.
Synthetic data throughout.

### Out of scope

No frontend or design system; a general AI chat client is the interface. No authentication or
user management; the requesting operator is a caller-supplied string. No complete commerce
backend; only the entities the rules read are modelled. No CI or deployment automation. No
external system integration of any kind.

### Known limitations

**Webhook delivery is inferred, not proven.** Without a record of inbound notifications, a missed
payment notification is inferred from the absence of a status transition. The correct design
records delivery attempts and diagnoses against them directly. This was excluded for time and is
the first thing I would add.

**Review cases terminate at open.** Cases are created and routed but there is no approval
workflow, so nothing in scope resolves them. The lifecycle beyond creation is modelled in the
schema and not implemented.

**Inventory has no movement ledger.** Only current levels are held, so the system detects a
discrepancy but cannot explain how it arose. Explaining causation requires a movement history.

**The requesting operator is unauthenticated.** Audit records and review cases carry a
caller-supplied identifier. This is sufficient for demonstrating the audit structure and
insufficient for a real deployment, where identity must come from an authenticated session.

**Detection covers only anticipated failures.** The rule set encodes five known classes. An
order stalled for a reason nobody encoded returns no findings, which is a confident-sounding
wrong answer.

The extension I would build next is a read-only tool returning the raw cross-system state for an
order with no interpretation applied. When no rule fires, the consuming agent reasons over that
evidence in the conversation, where the operator can see the reasoning and judge it. Findings
would continue to gate actions and stay deterministic; anything model-derived would stay outside
that boundary and could not carry an action or open a case.

Deliberately not a reasoning loop inside the server. The consuming client is already an agent,
so a second one would double latency, split ownership of retries between two layers, and hide
its reasoning from the person who has to act on the result. The protocol's own mechanism for
server-initiated inference exists for cases that genuinely need it, and this is not one.

**Tolerance windows are fixed constants.** The settlement grace period and acknowledgement
deadlines are configuration, not learned or per-merchant. A real deployment would derive them
from observed distributions.

## 12. Change log {#s12}

<table class="grid">
<thead><tr><th>Version</th><th>Date</th><th>Change</th></tr></thead>
<tbody>
<tr><td>0.1</td><td>29 Jul</td><td>Initial design. Three automatic remediations: reconcile payment status, reallocate inventory, retry fulfillment request. Safety by preview, value threshold, idempotency and audit.</td></tr>
<tr><td>0.2</td><td>30 Jul</td><td>Authority model introduced following client review. All three automatic remediations reclassified as restricted and replaced by routed escalation. Gating now evaluates action class before order value. The escalation set is derived from classification rather than selected. Storage changed to Postgres. Write and audit made atomic. Data model documented ahead of implementation.</td></tr>
<tr><td>0.3</td><td>30 Jul</td><td>Read strategy separated: single-order diagnosis by joined query, worklist sweep by set-based predicate per rule, with a test asserting the two forms of each rule agree. Read and write boundaries documented as the separation line for a replica or operational data store. Long-tail detection specified as a read-only evidence tool consumed by the outer agent, with server-side reasoning explicitly rejected. Contents added.</td></tr>
</tbody>
</table>

The 0.2 revision followed directly from the observation that a conclusive diagnosis does not by
itself authorize a write. The original design conflated confidence with permission: it treated a
well-evidenced finding as grounds to act. Separating the two produced a smaller executable
surface and a considerably clearer product.