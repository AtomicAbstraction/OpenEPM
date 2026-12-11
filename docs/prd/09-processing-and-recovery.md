# 9. Processing, concurrency and recovery

## 9.1 Classify the work before dispatch

**PROC-01.** Each operation declares its effect class: read-only, inline atomic effect, durable request/job, checkpointed multi-unit work or external-provider effect. The contract identifies who owns acceptance, execution, publication and receipt. A synchronous HTTP handler cannot promise transaction-wide rollback for a workflow with committed children.

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Reviewed: valid current intent
    Reviewed --> Admitted: server binds actor, scope and exact request
    Admitted --> Refused: definite native refusal
    Admitted --> Accepted: durable acceptance or inline commit
    Accepted --> Running: worker owns current lease
    Running --> Completed: publication and receipt committed
    Running --> Failed: owner records known failure
    Running --> CancelRequested: eligible cancellation
    CancelRequested --> Cancelled: owner settles cancellation
    Admitted --> OutcomeUnknown: response interrupted
    Accepted --> OutcomeUnknown: acknowledgement interrupted
    OutcomeUnknown --> Accepted: original work found
    OutcomeUnknown --> Completed: original committed receipt found
    OutcomeUnknown --> Refused: authoritative no-new-work expiry/refusal
```

This conceptual state machine does not replace individual contract enums. An operation can have private-build, partial-publication or inspection-needed states. A cancellation request is not cancellation completion.

## 9.2 Atomicity and concurrency

**PROC-02.** Atomic mutations commit their data, revision allocation, required impact records and receipt together. On definite native refusal they commit none of that attempt. Clients supply the operation's expected current revisions/change identities. A conflict cannot silently overwrite another user's work.

The reference numeric store validates bounded target coordinates, serializes overlapping target preparation and obtains the application publication lock for final revalidation and revision allocation. This permits disjoint preparation without claiming unlimited parallel throughput. Metadata, policy, lifecycle and other owners have their own lock domains.

**PROC-03.** Reads that assemble related projections must certify compatible context. A read after a write obtains current state; stale fragments do not become current merely because they were fetched in parallel. Server-enforced byte, row, time and complexity bounds apply consistently across transports.

## 9.3 Durable acceptance and worker fences

**PROC-04.** “Queued” means work is durably recorded and discoverable after the request process exits. Workers claim through an atomic lease/fence mechanism. Renewal and completion verify the current lease identity; a timed-out or replaced worker cannot later publish. Restart reconciles existing accepted work instead of manufacturing a new logical operation.

**PROC-05.** Before disclosure/publication, the owner rechecks current actor entitlement, delegation/session constraints, source definitions, relevant revisions and dependencies. A worker result produced under obsolete context remains private or fails; it cannot become current by relabelling its completion time.

**PROC-06.** Checkpointed execution records exact child identities. Parent progress counts confirmed receipts. An unresolved child can already have committed, so recovery inspects the original child before retrying. Cancellation stops eligible future work and reports already committed effects. It does not delete them or claim rollback.

## 9.4 Idempotency and uncertain outcomes

**PROC-07.** One logical operation has one stable identity, verified actor, scope and exact intent. Identical authorized replay returns the original accepted result or continues its existing work. Changed content under the same identity conflicts. Receipt cleanup must retain sufficient barriers to prevent treating a retired operation identity as new work.

**PROC-08.** Expired admission is operation-specific. Where the published `replay.expiredAdmission` contract supports it, the same original packet can recover an already accepted/committed operation under current native authority. Expiry cannot admit missing new work, staging, a build or publication. Do not renew admission merely to recover an original result. Other families retain their own expiry rules; clients inspect the exact contract.

| Observed condition | Safe next action | Invalid inference |
| --- | --- | --- |
| Invalid input before dispatch | Correct draft and review new intent | An earlier interrupted attempt necessarily failed |
| Capacity explicitly not dispatched | Retry the same intended request under its contract | Work was durably queued |
| Definite stale preview/context | Read current state and review again | Reuse old selection with new pins without review |
| Request deadline/disconnect/process failure | Read original job/receipt; reconcile exact packet | Timeout proves rollback |
| Original committed receipt found | Display original result; read current object separately | Receipt proves the object still has that old state |
| Receipt absent | Follow the owner’s outcome/replay contract | No effect occurred anywhere |
| Original-only expiry with no accepted work | End that request according to contract; return to draft if appropriate | Expiry authorizes a fresh effect under the old key |
| Current permission revoked | Stop disclosure/effect; restore access only through normal administration | Original signature preserves permission |

## 9.5 External-provider operations

Identity-provider writes are not one PostgreSQL transaction with the external service. The directory owner stages intent, contacts the provider and records its confirmed projection/receipt. A lost provider outcome can remain unresolved. Password resets lack an operation-key lookup at the provider; blind repetition is forbidden. Recovery must expose that limitation and preserve current authority.

## 9.6 Budgets and backpressure

**PROC-09.** Capacity refusal, lock contention and execution timeout have distinct diagnostics. The reference limits each database lock wait to at most 2,000 ms while preserving shorter session limits. Its business operation execution budget is 30 seconds with a one-second termination grace; long work belongs in durable jobs. These values describe bounded dispatch, not a 30-second end-to-end performance promise.

MCP listener pools are configured within a qualified maximum of eight child processes; browser execution currently uses two. Discovery reports the serving channel's actual policy, not another adapter's default. Authentication/control capacity is reserved separately from business tools. Worker count, queue lag and database limits must be considered together before a deployment claims capacity.

**PROC-10.** Polling follows durable status with bounded intervals, stops at terminal states and pauses when the view closes or the user stops it. Settled failures do not trigger an endless refresh loop. A sequence of successful “pending” reads is not completion. Authentication renewal and status polling cannot repeatedly remount the work area.

## 9.7 Recovery acceptance

Exercise failure before acceptance, after acceptance before acknowledgement, during execution, after child commit before parent checkpoint, before publication, after publication before response and after worker lease replacement. For each point, verify the durable identity, exact data, receipt, current permission, retry behavior and owned-resource cleanup. Include process termination and service/database restart, not only mocked exceptions.

Reference owners: [processing registry](../../epm_core/processing_operation_registry.py), [execution policy](../../epm_core/postgres_execution_policy.py), [lock budgets](../../epm_core/postgres_processing_limits.py), [numeric store](../../epm_core/postgres_numeric_store.py), and per-function [processing contracts](contracts/processing.json).
