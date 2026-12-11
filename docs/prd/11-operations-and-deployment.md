# 11. Operations and deployment

This chapter specifies operational requirements. [INSTALL.md](../../INSTALL.md) is the executable source-install guide. The current implementation is a development product; a source snapshot is not a signed production release or a promise of unmeasured capacity.

## 11.1 Reproducible source installation

**OPS-01.** A new developer can obtain the public repository/archive and build the declared supported configuration using only shipped source, public dependencies and their own private configuration. Docker COPY inputs, Compose files/includes, migration bootstrap, runtime locks, SDK/build inputs and documented examples must be present. Private author paths and files cannot be necessary build inputs.

**OPS-02.** Installation establishes, in order: verified dependency/image inputs; private service credentials; an initialized database and schema; separate service roles; configured OIDC issuer/audiences/JWKS; first verified platform operator; HTTPS ingress; application listeners/workers; and approved Python environment/launcher bindings when Python execution is enabled. An operator's display email cannot substitute for the provider subject.

The current source recipes target ARM64 Docker/Compose. The reference identity provider is Keycloak. Source installation requires deliberate OIDC and HTTPS configuration; it is not currently a one-command production installer. The hosted pilot is not a shared integration-test target.

## 11.2 Configuration and service health

**OPS-03.** Configuration has one authoritative value per concern. Required secrets fail closed when absent. Each service receives only its required role credentials and mounts. Public web/MCP origins are validated absolute origins. Internal health listeners remain private behind the intended ingress boundary.

**OPS-04.** Health checks distinguish process liveness, ability to serve, database/schema compatibility, identity-provider availability, worker progress and Python runtime readiness. A healthy HTTP socket alone cannot certify usable calculation or queue processing. Operators inspect bounded queue lag, failed tasks, lease/recovery state, connection pressure and artifact retention without reading unnecessary business payloads.

**OPS-05.** Logs contain stable diagnostic/operation references and scope-safe context. They exclude credentials, private source payloads and unrestricted business data. Metrics and tracing remain operational evidence, not alternative state stores. Troubleshooting should identify which component owns a failed or uncertain operation.

## 11.3 Migration and preserving updates

**OPS-06.** Migrations form a complete ordered chain to the declared schema. Startup refuses an incompatible schema rather than guessing a compatible subset. A preserving deployment binds source, schema, configuration, architecture, application/database image digests, launcher, SDK and builder profiles. Tests and receipts identify those exact inputs.

**OPS-07.** Deployment stops/drains the required consumers before changing shared configuration or published bindings. It verifies the mounted artifacts after recreation; editing a file behind an old secret mount is insufficient. An interrupted update resumes from recorded lifecycle state with identical intended artifacts. Current applications, identities, grants and business data are preserved unless the user explicitly authorizes their destruction.

A same-schema update may retain an installed launcher only through its explicit verified contract. A schema-changing update cannot casually retain an unqualified launcher/configuration combination. Mutable image tags must resolve to recorded immutable digests.

## 11.4 Backup and recovery policy

**OPS-08.** Recovery requires a matching software/schema/configuration/data bundle and a tested restore procedure. A database snapshot from an old shape is not a recovery point for redesigned software. During the current owner-declared development/redesign phase, formal retained-backup policy has not been accepted; documentation must not imply an approved production RPO/RTO or silently accumulate rollback snapshots.

For an independently operated deployment, the operator must define data retention, backup scope, encryption/access, restore isolation, verification and deletion policy before making a production commitment. Restore testing checks exact data and permissions with the matching release, not merely that PostgreSQL starts. These are required operational decisions; no numerical recovery promise is supplied by this PRD.

## 11.5 Cleanup and retention

**OPS-09.** Every build, qualification and deployment ends with ownership-aware cleanup. Remove stopped disposable containers, run-owned databases/volumes, temporary credentials, build scratch, dangling images, obsolete executable paths and unused run-owned cache once evidence no longer needs them. Keep only active artifacts, necessary current recovery material and concise acceptance/source records under a bounded policy.

Cleanup must never delete shared business data, an active database volume, required secrets, unreplaced source or another run's resources. Use ownership records and exact resource identities; a broad host-wide prune is not an acceptable substitute. A run is not complete until cleanup is checked.

**OPS-10.** Retired features disappear from current executable code, navigation, packaging and operating documentation after replacement gates pass. Preserve concise reasons/evidence where needed to prevent rediscovery, rather than maintaining obsolete executable product paths as undocumented alternatives.

## 11.6 Operational acceptance

From an exact public checkout, initialize a disposable installation, sign in through real OIDC, create a workspace/application, deny an ungranted user, create metadata, write/read an exact value through the application workflow and exercise an authored calculation when its environment is enabled. Restart services/database/provider, reauthenticate and read the same data. Observe durable work recovery, then remove all owned resources and verify shared services are unchanged.

Record host architecture, dependency/image identities, schema, relevant configuration digest, actual outcomes and limitations. Native AMD64, clean-Linux packaging, sustained multi-user load, physical 500-GB data and signed-release qualification require their own evidence; none follows automatically from this local source journey.
