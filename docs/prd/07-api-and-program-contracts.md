# 7. API and program contracts

## 7.1 Discover before composing

**API-01.** A client authenticates to the correct platform, workspace, application router/bound application or reset listener. Discovery returns only currently permitted applications and functions. Unknown and inaccessible function queries have equivalent empty results; hidden function names or counts must not leak through suggestions.

Application discovery supports a summary with a safe `firstRead`, filtered function pages and a complete enumeration. A continuation is returned by the server and reused unchanged with its original filter. Contract, capability, scope or authority changes require a fresh first page. The catalogue distinguishes semantic contract identity, channel-specific projection identity, complete enumeration and partial pages.

**API-02.** Every supported operation publishes purpose, scope, execution family, permission/action admission, argument contract, result contract, preview/admission needs, error/recovery semantics and supported transport routing. `schemaCoverage` distinguishes complete program-and-result schemas, program-only schemas and descriptive contracts. A descriptive `argumentSchema` is not machine-validating JSON Schema. A result schema may describe the whole envelope or only its `result`; clients use the declared scope.

The checked-in [reference](reference.md) includes all 310 scoped source function contracts at this documentation baseline. It is deliberately broader than one user's live catalogue. Do not use the count as a feature availability or qualification claim.

## 7.2 Typed program envelope

An application-language V2 program uses this shape:

```json
{
  "languageVersion": 2,
  "function": "application.state.read",
  "arguments": {}
}
```

This read example has no fixture business IDs. Dispatch it with the workspace/application scope returned by authorized discovery through `read_v2_program` or the browser's fixed read adapter. Bound listeners already hold their application scope; router calls require the explicit discovered scope fields.

**API-03.** Programs cannot carry arbitrary SQL, caller-supplied identity or unchecked executable callbacks. Exact function schemas constrain additional properties, types, bounds and required pins. Typed references identify objects explicitly. Display names resolve only through a supported unambiguous reference mechanism.

For example, the following is a **fixture template**, not a ready-to-run mutation:

```json
{
  "languageVersion": 2,
  "function": "metadata.member.create",
  "arguments": {
    "dimensionId": "Location",
    "memberId": "central",
    "name": "Central",
    "expectedMetadataRevision": 1,
    "shortDescription": "Operating location",
    "detailedDescription": "Physical locations used to plan site capacity."
  }
}
```

The client must first discover this function, resolve an active permitted dimension, choose a new stable member ID and replace the revision with current application state. It then presents/accepts the exact intended change, obtains signed admission and calls the prescribed metadata execution tool with the unchanged program and returned admission identity. It finally reads the same member by stable ID. The example is derived from the function owner's published example in [application contracts](contracts/application.json).

## 7.3 Admission, execution and result identity

**API-04.** Signed operation admission binds verified actor, scope and exact canonical intent. It is outside the authored program where the current contract specifies that boundary. An API field named `idempotency_key` may carry the signed server-issued identity; it is not permission for a client to invent a replacement key. Some workspace/lifecycle contracts retain their native key contracts. Clients must follow the discovered operation, not generalize one family's admission format to every endpoint.

For durable fact operations, the usual path is `preview_v2_program` → signed admission → `submit_v2_program` → `read_v2_job`/receipt. Retain the original preview where required and exact dependencies. Metadata and policy operations use their own fixed execution routes; do not submit every function through the generic fact-job path.

**API-05.** The acknowledgement must identify accepted durable work or the committed inline result. A task ID is not proof of publication. Job reads can resolve an original operation ID after a lost acknowledgement. A receipt describes the original result, while a separate object read describes current state.

Receipt inspection uses the original operation's published reference:

```json
{
  "languageVersion": 2,
  "function": "application.operation.receipt.read",
  "arguments": {"operationId": "example-operation"}
}
```

Replace the fixture ID with the original admitted/returned reference according to that function's outcome contract. An absent receipt is not universal proof of rollback. For a queued child, the publication receipt may use the job identity rather than the initial admission ID.

## 7.4 Reads, pagination and context

**API-06.** A page carries a bounded result and explicit continuation/completeness information. Byte limits can finish a page before the requested row limit. Clients continue until the terminal cursor; they cannot infer completeness from row count. Cursors bind query, scope, ordering and the applicable current context. Current-state changes can require restarting, not stitching incompatible pages together.

Metadata `readContext`, catalogue `metadataReadContext`, effective `accessContext` and presentation-only `metadataViewContext` serve distinct purposes. Equality may permit assembling related reads; no token is a grant. A selection context additionally binds independent selection reads and effective membership. Continuation-only operations must not receive a fresh mixture of cursor and changed arguments.

## 7.5 Errors and compatibility

**API-07.** Errors provide a stable code, relevant field/path, scope-safe explanation and bounded recovery action. Classify invalid input, denied access, stale context, undispatched capacity refusal, transient busy, accepted/running work and unknown outcome separately. Transport timeout or client disconnect cannot be reported as definite rollback without native proof.

**API-08.** A breaking contract change requires explicit versioning or a bounded compatibility path with migration evidence and a retirement gate. Retired names remain unavailable to new authoring. Old operation evidence may remain readable under its own limited recovery contract; this does not restore obsolete public execution.

Acceptance: validate owner examples against fixed parsers; compare Browser/MCP semantic projections under equivalent access; page discovery through authority changes; reject malformed types/extra fields/foreign scope; recover an exact original request after interruption and reject changed content under the same key.
