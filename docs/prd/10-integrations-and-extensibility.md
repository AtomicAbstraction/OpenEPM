# 10. Integrations and extensibility

## 10.1 External clients

**INT-01.** Authorized MCP clients discover the current identity, scope and contracts, then compose typed programs. They may supply natural-language planning or code-authoring assistance, but must not bypass fixed-core validation. The application remains functional when that external client or model is disconnected.

**INT-02.** The public Python SDK supplies immutable exact-value, reference, selection and plan-building types. Its supported methods come from the selected environment's actual SDK inventory. A metadata authoring guide can describe platform primitives without proving that every installed SDK exposes the same convenience method. Clients bind environment state explicitly and handle unavailable guidance without inventing APIs.

Browser handoffs to MCP preserve the original scope and operation identity for recovery. They expose only authorized non-secret arguments. Password recovery copies a receipt check, never the entered credential. Copying a request is not execution or permission to broaden it.

## 10.2 Controlled Python environments

**INT-03.** An environment registration identifies an approved immutable builder/runtime profile and its SDK contract. Source saves bind that environment; changing a deployment image under an existing identity is not allowed. Environment inspection discloses useful authoring guidance without revealing coordinator credentials or deployment secrets.

**INT-04.** Build execution is isolated, resource-bounded and reproducible within the stated environment. User source receives only its declared inputs and supported SDK surface. It emits a bounded plan or diagnostic artifact. The fixed core validates the result, resolves current metadata, applies security and controls publication. No direct SQL, arbitrary host callback or unrestricted network access is part of application authoring.

Reference bounds include plan bytes, operation count, expression depth and per-operation target limits. Clients discover the specific current bounds; they must not break one logical atomic effect into unreviewed chunks to evade them. A chunked workflow declares partial-progress semantics explicitly.

## 10.3 Data exchange and artifacts

**INT-05.** Imports and exports use the application's typed staging/transfer contracts, not a raw database connection. A connector maps external fields to exact dimensions, members, types and presence semantics and retains actionable source diagnostics. CSV parsing must preserve quoting, Unicode and exact numeric text. An omitted field is not automatically a clear operation.

**INT-06.** An export is complete only when its manifest and all authorized pages have been obtained and validated. Consumers preserve type, coordinate and supporting-detail meaning. Result/artifact URLs or IDs are not permanent capabilities; reads enforce current authority and lifecycle. Expired artifacts fail clearly and do not silently fall back to a stale cached payload.

Source-evidence collections and records can represent external supporting material. They are governed application objects, not an unrestricted file-execution service. Their references do not grant access to the source system or establish the truth of a calculation result.

## 10.4 Extension design rules

**INT-07.** New domain solutions compose the generic model and operations first. A workforce, revenue, consolidation or operational model must define its assumptions, mappings, units, rules, review process and acceptance examples. Names alone never activate hidden behavior. A new fixed-core primitive is justified only when a supported generic composition cannot meet correctness, performance or security requirements.

**INT-08.** A primitive addition is incomplete until it supplies typed discovery, authorization/action mapping, parser/validation, exact semantics, state/atomicity, replay/recovery, bounded execution, diagnostics, UI/SDK routing where supported, migration and negative acceptance. A plugin cannot redefine an existing operation's meaning under the same contract identity.

**INT-09.** Development tooling may use local assistants or observability systems, but those tools are outside runtime authority. Integrations require a real supported interface and appropriate privacy boundaries. A claimed integration must have executed evidence; merely naming a system in documentation does not establish it.

## 10.5 Acceptance

Use two independent clients to discover and execute equivalent authorized operations, then compare exact results and refusal classes. Run saved Python source after disconnecting the authoring client. Attempt unsupported SDK symbols and sandbox escape. Import/export long Unicode text, absent values and high-precision decimals. Expire an artifact, revoke a group and replay an original request to verify that interoperability does not weaken authorization or duplicate effects.
