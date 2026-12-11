# 1. Product, people and outcomes

This chapter defines who the product serves and why. The functional, security and processing chapters supply the operation contracts. These are intended role journeys; current source availability depends on the application authorization model and live discovery, as recorded in chapter 14.

## 1.1 Purpose and product boundary

Open EPM lets organizations construct and operate multidimensional planning, analytical and finance applications on one programmable platform. Its reusable building blocks include application metadata, hierarchies and selections, typed facts, saved data views, authored calculations, controlled execution, assignments, workflows, access policy and operational evidence.

The product must support both application creation and application consumption. A builder needs exact identifiers, definitions and dependencies. A planner needs to find the assigned input, understand the coordinate and enter a value. A reviewer needs to understand what was submitted and what decision is requested. A platform operator needs service and identity controls without receiving implicit business-data access.

An application is a governed model and its current data/policies. It is not a separately privileged product type. Giving it the name “Consolidation,” “Forecast” or “Workforce” must not activate undocumented business logic. Domain-specific accounting treatments, allocation rules, rates, mappings and approval policies must be explicit definitions with their own validation and acceptance.

The platform's generic operations may be composed by an external MCP client or SDK program. Natural-language interpretation belongs to that external client; deterministic authorization, validation, calculation and publication belong to the application service. A browser remains a first-class human interaction surface for its supported workflows.

## 1.2 Roles and the questions they bring

These are task roles. A person may hold several roles, and a role description does not grant permission. Effective access is determined by the current identity and authorization configuration.

| Role | Starting question | Required outcome | Main context to retain |
| --- | --- | --- | --- |
| Application designer | What model represents this business problem? | Define coherent dimensions, members, hierarchies, attributes, selections and views | Application, dimension/hierarchy, current definition and unsaved changes |
| Calculation author | What policy transforms these inputs into the intended result? | Author, validate, privately test, activate and run a current rule | Source, parameters, dependencies, target scope, validation/test result |
| Data preparer | What can be loaded, and what needs correction? | Prepare, validate, correct and publish typed input; export an authorized complete result | Source/selection, rejected record or field, accepted progress and original operation |
| Planner/contributor | What do I need to complete, and where may I enter it? | Open assigned data, understand the coordinate, edit valid values and submit required work | Assignment, view, row/column position, draft and current workflow state |
| Analyst/reader | What explains this value or difference? | Find and compare authorized data, understand raw/calculated context and inspect supporting evidence | Selection, view/read mode, source lineage, comparison and navigation origin |
| Reviewer/approver | What is ready for my decision? | Inspect submitted work and evidence, complete or return it with meaningful feedback | Occurrence/activity, submitted scope, evidence and return reason |
| Application administrator | Who can do what, and how should this application operate? | Maintain model governance, roles/groups, dimensional policy, schedules and application state | Exact application, affected resources, current access/policy and change outcome |
| Workspace administrator | Which applications and administrators belong here? | Provision and govern applications within the workspace boundary | Workspace, verified grants, application lifecycle and ownership |
| Platform/server administrator | Is the service available, and are identities managed correctly? | Manage supported platform/identity functions and operational state | Installation, service health, verified identity and explicit operator grant |
| External MCP/SDK client | What operations are available to this identity in this scope? | Discover exact contracts, construct a valid program, inspect its result and recover safely | Verified identity, scope, contract, original request and returned continuation/receipt |
| Developer/operator | Can I reproduce, change and operate this software? | Build from public source, understand contracts, run meaningful checks and deploy/recover within supported limits | Source revision, configuration, schema, dependency pins and acceptance evidence |

Task designs should follow these questions. A planner should not have to reconstruct the metadata authoring model merely to enter an assigned number. A designer still needs precise structure and identifiers; hiding them indiscriminately would impair creation and diagnosis.

## 1.3 End-to-end journeys

### Establish an application

An authorized operator establishes the workspace boundary and the relevant administrators. An authorized workspace administrator creates an application. The application designer supplies the required dimensional roles—Account, Entity, Year, Period, View, Value, Scenario and Data Type—and any custom dimensions needed by the business problem. Labels and members remain configurable. Application authorization and dimensional policy determine who can inspect and change it.

Acceptance must include the first authorized read and a denied outsider read, not only successful creation. Creating a user identity, granting workspace administration and admitting access to application data are distinct actions.

### Build a usable model

The designer creates members and their descriptions, organizes named hierarchies and relationship placements, defines attributes, and builds reusable selections/member lists. The designer should be able to move between a member and its exact placement without losing the originating hierarchy or unsaved work. Shared members must not be confused with one particular relationship placement.

The model must make important semantics explicit: member identity, status, hierarchy inclusion, typed attributes, calendar roles, numeric kind and aggregation behavior where applicable. Invalid structure is refused at the authoritative service boundary. Client presentation alone cannot make a model valid.

### Prepare and enter data

A preparer selects the intended application and source, validates the format and scope, resolves attributed input problems and publishes the authorized data. A planner opens a saved view or assigned destination, understands which coordinate a cell represents and enters or pastes data within permitted scope. Invalid input remains correctable; an unavailable value is not presented as an empty writable value.

Success means the intended values can be read back exactly and unrelated data is unaffected. Explicit zero, empty text and absence remain distinguishable. A failed batch must report the actual atomicity/progress contract, including any previously accepted chunks, rather than imply an unproved rollback.

### Define and execute business policy

An author writes a readable current definition, validates it, examines a private test and activates the exact definition that was inspected. A run may require declared parameters and an authorized target. Builds and calculations may outlive the initial request; their state must remain discoverable and recoverable.

A successful job is not by itself proof that the published result remains current after its dependencies change. Consumers need the applicable currentness and provenance contract. A business policy example must state its assumptions; the platform must not invent accounting elections or missing rates.

### Coordinate completion and review

An administrator defines appropriate work and assigns eligible participants. A contributor opens the precise assigned resource, performs it and returns to the originating task. A reviewer inspects required evidence and completes or returns the activity. Return feedback must lead the contributor to a useful corrective action.

The work item's current state, resource permission and workflow duty all matter. Being an application reader does not automatically authorize a review decision; being assigned work does not bypass dimensional restrictions. Cancellation or failure must expose already committed effects according to the operation contract.

### Recover from interruption

A user edits a value or definition and the response is interrupted. The client must distinguish an unsubmitted draft, a definite refusal, a running operation and an uncertain committed outcome. It retains the applicable original request and asks the server to resolve/replay that operation under current authority. It must not silently create a new operation to make a recovery panel disappear.

Returning from an inspector, changing a filter or re-reading a permitted model should preserve meaningful location and unsubmitted edits where the same authority/context still owns them. A changed identity or revoked access must not reveal retained data from an earlier context.

## 1.4 Product success criteria

The acceptance scenarios in chapter 13 attach concrete examples to these outcomes:

- A new authorized user can identify the next task and reach its relevant object or data without knowing an internal API name.
- A model builder can distinguish a member, its hierarchy membership and its individual placements and edit the intended object.
- A data entry or calculation operation produces the declared exact result once, including interruption/retry cases.
- A reviewer can determine the requested decision and access the appropriate evidence within current authority.
- Administrators can explain effective access and change it without granting unrelated business privileges.
- An independent developer can obtain the public project, build the declared supported configuration and follow a complete first-use journey.
- An alternative implementation can derive observable behavior, refusal cases and system responsibilities from the PRD.

Usability requires task-level evaluation, populated-screen inspection and accessible interaction. A passing test count, an attractive screenshot or a smaller font does not establish these outcomes. No current throughput, concurrency, platform-support or recovery-time claim may exceed its named evidence.

## 1.5 Exclusions and scope controls

The current product does not include the retired research-ingestion catalogue, Generic Facts UI/runtime, hosted Jupyter notebook product or a browser-held bearer-token model. It does not require an AI model session to execute deployed application code. The external client may use AI to help author an application, but execution and authorization remain deterministic service responsibilities.

The present source-publication task does not promise a signed production binary release, native AMD64 qualification, physical 500-GB validation, universal accounting compliance or a measured 300-session workload. Those concerns belong in the quality/current-state chapters with their actual status. They do not diminish the requirement to publish a complete and usable source project within its stated supported scope.
