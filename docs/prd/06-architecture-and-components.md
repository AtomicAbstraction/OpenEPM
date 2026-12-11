# 6. Architecture and components

## 6.1 Responsibility boundaries

**ARCH-01.** One fixed application core owns business validation, authorization, exact execution, state transitions and publication. Browser, MCP and SDK are adapters/clients of that contract. An external AI client may interpret intent or author code, but deployed application operation cannot depend on an assistant session, its home directory or a private source checkout.

```mermaid
flowchart LR
    H[Human user] --> B[Browser UI]
    C[External MCP client] --> M[MCP listeners]
    S[Python SDK client] --> M
    B --> W[Same-origin web API]
    I[OIDC identity provider] --> W
    I --> M
    W --> F[Fixed application core]
    M --> F
    F --> P[(PostgreSQL authoritative state)]
    F --> Q[Durable jobs and leases]
    Q --> R[Fixed workers]
    R --> F
    R --> X[Isolated Python build/runtime]
    X --> T[Bounded typed plan]
    T --> F
```

The diagram shows responsibility, not a requirement to deploy every box as an independent machine. The reference deployment uses several service identities and listeners on one PostgreSQL-backed installation. Process isolation and database roles remain meaningful even on one host.

## 6.2 Component contract

| Component | Owns | Must not own |
| --- | --- | --- |
| Browser UI | Presentation, accessible interaction, drafts, current-context display, original-request recovery references | Authoritative grants, financial semantics, direct database writes |
| Web gateway | Opaque browser sessions, server-held tokens, same-origin request validation and fixed routing | Browser-visible bearer credentials or a second business engine |
| MCP platform/workspace/application/reset listeners | Verified scoped discovery, typed transport, bounded dispatch | Caller-selected identity, arbitrary SQL/code execution |
| SDK | Immutable typed expressions, references and serialized plans; optional transport client | Unchecked local interpretation as committed business truth |
| Fixed Python core | Contract parsing, reference resolution, authorization, sequencing, exact plan preparation | Trusting client-supplied roles or bypassing native persistence guards |
| PostgreSQL | Authoritative application data, revisions, constraints, receipts, queues and transactional publication | Untrusted authored Python executing with application credentials |
| Worker runtime | Claim, renew, execute and reconcile durable work under fences | Publishing with a stale lease or interpreting cancellation as rollback |
| Python sandbox/launcher | Approved immutable environment and bounded source execution producing plans/artifacts | Database/network credentials or arbitrary host container control |
| Identity provider/directory projection | Authentication, immutable subjects/groups, verified membership/session state | Implicit business grants from operator status |
| Artifact storage | Bounded private/test/query/build output with authenticated reads and lifecycle | A permanent alternative source of business-object history |
| Operator tooling | Bootstrap, migration, deployment, health and cleanup under explicit service identities | A routine side channel for changing shared business metadata/data |

**ARCH-02.** Scope and verified identity are established at trusted ingress and rechecked at native read/effect boundaries. An endpoint's presence does not authorize a function. Separate provision, lifecycle, runtime, security and worker credentials limit effects when a component is compromised.

## 6.3 Dependency direction and extensibility

**ARCH-03.** Public types and diagnostics have one contract owner. Transport adapters decorate that semantic contract with routing, not divergent argument or permission rules. Generated discovery and reference documentation must derive from those owners. UI-specific convenience endpoints still call the same fixed programs.

**ARCH-04.** Authored application Python may depend only on its approved environment and SDK contract. The core accepts typed plans after validating current references, capabilities, size/complexity and effect scope. New primitives require explicit parser, authorization, persistence, recovery, discovery and negative-test coverage; arbitrary callbacks are not an extension mechanism.

The reference source separates `openepm/` public SDK types from `epm_core/` server implementation, `web-ui/` presentation, `schema/postgres/` migration history and deployment/operator scripts. These folders are a contributor map, not parallel product boundaries.

## 6.4 Transaction and state ownership

**ARCH-05.** The owner of an operation declares its transaction boundary, lock domain, current-state pins, durable acceptance and receipt. A request handler cannot independently infer commit from worker progress or produce a replacement receipt. Multi-unit workflows retain child identities and reconcile them before completion.

**ARCH-06.** Derived projections and caches are rebuildable from their authoritative inputs within documented constraints. They do not silently repair business facts or redefine currentness. A rebuild preserves scope and authorization and refuses stale input/worker state. The publication pointer and its validated payload become visible atomically.

## 6.5 Deployment shape

The current source path targets ARM64 with Docker/Compose, PostgreSQL, native OIDC, an HTTPS reverse proxy, application services, durable workers and the controlled Python runtime. Static openepm.dev documentation is a separate website; it is not needed to execute the application. Public source builds require public dependencies and user-owned configuration, not copied laptop credentials.

**ARCH-07.** Runtime images and SDK/builder bindings are immutable within a qualified deployment. Configuration changes are explicit deployment operations. Installation, migration and environment registration preserve the correspondence between source, schema, launcher, builder profiles and SDK guidance. An image tag alone is insufficient release identity.

Acceptance: build from a clean public archive; run without development-assistant binaries/home files; verify each listener's restricted database identity; attempt cross-scope access; interrupt a worker; validate original-operation recovery and cleanup. Portability and capacity claims require separate executed qualification in the claimed environment.
