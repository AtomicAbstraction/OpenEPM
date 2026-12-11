# 8. Security and governance

Security is enforced in the service and storage boundaries. The interface shows concrete access, impact and recovery information when useful; it does not repeatedly ask ordinary users to declare that they are trustworthy.

## 8.1 Identity and sessions

**SEC-01.** Authentication verifies the configured OIDC issuer, signature, audience, expiry and immutable subject. Email and display name are descriptive attributes, not identity keys. Native Keycloak is the current reference provider. Directory group references use immutable provider IDs and verified current membership.

**SEC-02.** Browser sessions use opaque cookies and server-held tokens. Browser code must not persist bearer/refresh tokens in local storage or expose them in page content, errors or clipboard handoffs. Cookie, origin, redirect and request-validation controls protect the session boundary. MCP uses verified bearer authentication on its configured listener. A session invalidated by directory changes must not continue through a stale browser cache.

Session renewal is an infrastructure concern. The user sees a sign-in intervention only when required; routine checks preserve an active workspace without flicker. Client stability cannot weaken revocation or current-access checks.

## 8.2 Layers of authority

| Layer | Governs | Does not imply |
| --- | --- | --- |
| Platform operator/Server Administrator | Provisioning, native identity directory, operator administration | Workspace/application membership or business-data access |
| Workspace administrator | Application provisioning and supported workspace lifecycle | Every business action in every application |
| Application entry | Admission to the application's supported context | Facts, metadata, rule publication or access administration |
| Role/action assignment | Explicit business/admin actions at allowed resource scopes | Any unlisted operation or target |
| Dimensional/resource predicate | Exact coordinates, metadata objects or named resources | A wider selection inferred from partial success |
| Workflow duty/assignment | Eligibility for an authored activity | Access to hidden destination data or evidence |
| Execution delegation | Specific scheduled/worker authority | A permanent grant after revocation |

**SEC-03.** Application authorization is deny-by-default. In the group-assignment model, each operation has a fixed action mapping and target check. Unmapped functions are unavailable. Composite action requirements and same-assignment prerequisites must be evaluated as declared; merging unrelated grants must not create a privilege the policy forbids. Delegating the ability to assign a business action does not automatically give the administrator personal use of it.

**SEC-04.** The reference source also supports existing legacy direct-grant applications. Their contract is distinct from the newer group model. Migration reviews and activation are explicit. Documentation and UI must identify the applicable model, and an implementation must not fall back to the broader legacy permission when a group-model gate refuses an operation.

## 8.3 Read confidentiality

**SEC-05.** Authorization applies to data values, metadata, attributes, identifiers, source code, diagnostics, aggregates, counts, lineage, exports and evidence. A restricted MemberReference is absent from authorized projection/predicate/order behavior. A hidden coordinate cannot leak through an aggregate or populated-layout impact count. Inspection of a receipt must not reveal withheld effects.

**SEC-06.** Long or paged reads bind and recheck current effective access. If directory membership or permissions change during a request, the owner refuses the obsolete result or restarts under the applicable contract. A valid signed continuation is not continuing authorization. On the client, an access-context change clears incompatible results before displaying the new scope.

## 8.4 Effect authorization

**SEC-07.** Authorization is checked at admission and again at the native effect/publication boundary. Queued work and exact replay require current authority. A signed request preserves original intent but does not preserve a revoked grant. A receipt may prove an earlier effect without making the old permission effective today.

**SEC-08.** Resource and state checks run within the required transactional/locking boundary. The server verifies every effective coordinate in a write or source mapping. A caller cannot replace an exact selection with a wider one while reusing its preview/admission. Rule output and authored Python plans receive the same checks as direct operations.

## 8.5 Isolation and secrets

**SEC-09.** Runtime, worker, access/security, provisioning and lifecycle services use distinct least-privilege credentials. Authored Python cannot access those credentials, the database socket, arbitrary network destinations, host files or an unrestricted container daemon. Approved environment profiles fix the image, SDK and execution limits. Only a bounded validated plan crosses back into the fixed core.

**SEC-10.** Secrets are injected through private configuration/secret mounts, not committed source or public examples. Temporary passwords are write-only. Logs and errors redact credentials and sensitive payloads. Public source export excludes business data, active environment files, private keys, transcripts and internal operational evidence. A sample value that looks realistic must still be verified as synthetic before publication.

## 8.6 Audit and lifecycle

**SEC-11.** Minimal retained audit/receipt evidence attributes relevant effects to verified actors and exact operations. Audit disclosure itself is authorized and bounded. Audit is not a frontend trust badge and does not require retaining every obsolete executable payload. Retention and cleanup distinguish business records, current definitions, replay barriers and disposable artifacts.

**SEC-12.** Destructive lifecycle operations validate the exact target incarnation, inventory and drained state. Their concrete review must be meaningful. An ordinary acknowledgement checkbox cannot substitute for native scope checks; removing such a checkbox must not remove the actual checks.

## 8.7 Threat-driven acceptance

| Threat | Required negative result |
| --- | --- |
| Forged role/subject or wrong issuer/audience | Rejected before business access |
| Operator attempts a business read without grant | Denied despite operator enrollment |
| Group removed after job admission | No unauthorized result disclosure/publication |
| Hidden member referenced in filter/sort/attribute | No indirect disclosure or unauthorized selection |
| Preview/program scope changed before submit | Stale/mismatch refusal; no broadened effect |
| Replay key reused with different content | Conflict, never a second effect |
| Stolen old receipt/continuation after revocation | Current disclosure denied |
| Authored Python accesses host/network/database | Contained refusal and no publication |
| Uncertain external password update | Preserve unresolved outcome; do not blindly reset again |
| Cross-application IDs supplied to a scoped operation | Refusal without existence leakage |

The source reference is [authorization actions](../../epm_core/application_authorization_actions.py), [application catalogue projection](../../epm_core/application_catalog_projection.py) and the exact security/platform/workspace function schemas in [reference.md](reference.md). Passing a source scan does not prove all these runtime cases.
