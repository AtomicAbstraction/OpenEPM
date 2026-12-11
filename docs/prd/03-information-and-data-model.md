# 3. Information and data model

The logical model is normative. PostgreSQL tables, Python classes and migrations are the reference implementation, not a requirement that an independent implementation use identical internal names.

## 3.1 Scope and identity

**DM-01.** Every business object belongs to one application in one workspace. An application's identifier is interpreted with its workspace identifier. A global operator identity is not a business-data grant. Every cross-object reference must resolve in its declared scope, and cross-application references require an explicitly supported contract; they cannot arise from matching labels.

| Entity | Identity and responsibility | Important dependencies |
| --- | --- | --- |
| Verified person | Identity-provider issuer and immutable subject | Current session state and directory projection |
| Directory group | Issuer and immutable group ID | Current membership; names are display data |
| Workspace | Workspace ID and lifecycle incarnation | Administrators, application catalogue |
| Application | Workspace/application ID and incarnation | Current schema epoch, metadata, policies, facts and work |
| Dimension | Stable ID within application, declared model role | Members, hierarchies, attribute definitions and grain membership |
| Member | Dimension plus stable member ID | Properties, typed values, hierarchy memberships and placements |
| Hierarchy | Dimension plus hierarchy ID | Membership mode, default status, relationship graph |
| Relationship | Dimension/hierarchy context and relationship ID | Parent and child members, properties, contribution semantics |
| Placement | Ordered relationship path to a member | Exact hierarchy/path; not a second copy of the member |
| Attribute definition | Scope, owning dimension where required, attribute ID | Type, constraints, descriptions and dependent values |
| Fact coordinate | One identified member for every axis in the current fact grain | Current layout, metadata, policy and dimensional authority |
| Fact value | Coordinate plus typed/presence state | Exact numeric or text representation and change identity |
| Supporting detail | Coordinate and detail identity | Ordered lines, current cell identity and derived exact total |
| Member list/selection | Current definition or sealed scoped selection | Metadata, policy, list pins and authorized member resolution |
| Data view | Stable view ID and current definition | Selection, layout, data source, suppression, page policy |
| Rule/program | Stable source ID and current definition | Environment, parameters, validation/build/publication identity |
| Job/operation | Server-admitted logical operation identity | Actor, exact program, scope, receipt, task and checkpoints |
| Assignment/workflow | Current definition and state token | Duty/participants, selection, destinations and evidence conditions |
| Occurrence/activity | Occurrence identity and stable activity ID | Definition pins, current state, dependency edges and recorded events |

**DM-02.** Names and descriptions are editable. Stable IDs preserve references across renaming. UI labels may combine a meaningful code and name, but must not substitute row text or row position for identity. Technical tokens are opaque comparison values, not user-authored identifiers.

## 3.2 Dimensional foundation and grain

**DM-03.** Applications have Account, Entity, Year, Period, View, Value, Scenario and Data Type roles, with configurable labels and descriptions. Custom dimensions extend the model. Role labels describe intended semantics; they do not select hidden accounting engines. Members are application-authored business definitions.

The current fact grain is an ordered set of participating dimension identities. A complete coordinate supplies exactly the required axes. Missing axes, repeated axes, foreign members or members in the wrong dimension fail. An operation may use a symbolic selection, but the fixed core must resolve and authorize its complete effective coordinates before publication.

**DM-04.** Grain changes after facts exist are migrations of business meaning. The mapping, source coverage, dependent definitions and output collisions must be validated explicitly. Private replacement data cannot become visible as published facts before successful activation. An ordinary Custom-dimension creation dialog cannot silently choose how historical facts are mapped.

## 3.3 Members, hierarchies and relationships

A member may participate in multiple named hierarchies and multiple placements. Explicit hierarchy membership and all-active membership are separate modes. Structural navigation returns either unique business members or placement results, as requested. The default hierarchy is a current definition, not a universal fallback that can erase the caller's chosen context.

**DM-05.** Relationship properties apply to the selected edge/path. A member's name, description or intrinsic attributes apply to the member. An implementation must preserve this distinction in storage, selection, calculation and UI. A financial rollup must use the declared contribution semantics; counting appearances in a rendered tree is insufficient.

## 3.4 Typed values and presence

**DM-06.** Values carry type and presence independently of presentation. The following states cannot be collapsed:

| State | Meaning | Permitted representation consequence |
| --- | --- | --- |
| Absent | No current business value | Render an explicit empty/absent state; do not invent zero |
| Numeric zero | Present exact numeric value | Preserve zero on copy, edit, export and calculation |
| Empty text | Present text of length zero | Preserve presence separately from displayed blank space |
| False | Present Boolean metadata value | Do not treat as a missing property |
| Unloaded | Client has not fetched the field | Show loading/unavailable state; forbid interpreting it as absent |
| Withheld | Current authority does not disclose a value | Do not disclose through sorting, predicates, counts or cached rows |
| Stale | Previously read value no longer satisfies context | Refresh/reconcile before using it as a new write baseline |

Numeric facts use decimal strings across the public boundary. The SDK's Amount accepts up to 20 integer digits and 8 fractional digits; Ratio accepts up to 8 integer digits and 12 fractional digits. Values must be finite. These limits are representation constraints, not permission to round arbitrary input silently. The owning function's schema/parser remains authoritative for its accepted lexical form. The current reference types are in [openepm/model.py](../../openepm/model.py).

Attributes support Boolean, Decimal, Text and MemberReference at Dimension, Member or Relationship scope. A MemberReference names a dimension/member target; authorization can withhold that target. Authorized comparisons and projections must use the same resulting value semantics.

## 3.5 Current state, evidence and revisions

**DM-07.** A product object has one current definition and explicit current state. A state token binds that definition; metadata, data, policy, security, capability and schema revisions bind related context. Tokens are compared, never reconstructed by the client. Revisions are not a user-selectable history browser.

Operation receipts, append-only occurrence events and bounded technical evidence may describe earlier effects. Their retention does not expose an old executable source or offer restore/run-old-version behavior. Technical implementation rows used for replay, dependency checks or projection construction are not a second public object-history product.

**DM-08.** Metadata read context binds separately fetched catalogues and rows to the same actor, application, schema, metadata revision and effective access. Metadata view context may retain tab-local columns, filters and expanded branches across ordinary edits. It does not own drafts, grant access or make old rows current. Losing authority clears values even if presentation preferences remain meaningful.

## 3.6 Dependency and deletion rules

**DM-09.** Definitions explicitly record references required for validation and retirement. Delete checks the current graph at commit. A pre-read consumer list is advisory until that check. Replacing a member list, rule or workflow requires normal consumer rebinding and activation; matching names cannot silently substitute a new definition.

Source and owned compiled artifacts have one lifecycle. Retiring a source retires its obsolete executable representations. Independent published facts remain business data unless a separately authorized operation changes them. Cleanup may remove reproducible scratch artifacts after evidence capture; it cannot delete active data, required secrets or unreplaced source.

Acceptance combines F04–F14 with exact round trips, rename/reference preservation, cycle and duplicate rejection, foreign-scope refusal, stale-token refusal and deletion under concurrent dependency creation.
