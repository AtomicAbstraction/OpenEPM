# Public operation reference

Generated from the same fixed public catalog projection as the website. These are source contracts, not the functions granted to a particular user. Live discovery is authoritative for current scope and authorization.

Contract content SHA-256: `aa7cb26e46c83d880698817793430f2050fb28b0478fc4d22e194d44939f2f4d`.

The four JSON files retain complete published function contracts, schemas, owner examples and transport routes. Examples marked fixture-only require current authorized identities, objects and revision bindings. Never run an example mutation against shared data unchanged.

The processing reference adds execution, recovery and group-assignment conditions. `unavailable_in_group_model` describes the newer group-assignment model, not universal retirement of that function. A legacy application can have different eligibility. A group action gate still requires target-level checks.

## Application — 276 functions

[Complete application contracts](contracts/application.json)

| Function | Mode | Required permission in legacy projection | Group assignment gate |
| --- | --- | --- | --- |
| application.assignment.activate | atomic_policy_write | admin | unavailable_in_group_model |
| application.assignment.deactivate | atomic_policy_write | admin | unavailable_in_group_model |
| application.assignment.list | read | read | unavailable_in_group_model |
| application.assignment.read | read | read | unavailable_in_group_model |
| application.assignment.save | current_assignment_write | admin | unavailable_in_group_model |
| application.decision.create | atomic_context_write | admin | unavailable_in_group_model |
| application.decision.list | read_only | admin | unavailable_in_group_model |
| application.decision.read | read_only | admin | unavailable_in_group_model |
| application.decision.replace | atomic_context_write | admin | unavailable_in_group_model |
| application.decision.withdraw | atomic_context_write | admin | unavailable_in_group_model |
| application.operation.receipt.read | read_only | read | planning.policy.draft / planning.policy.activate |
| application.rule.list | read | read | rules.run AND facts.read AND facts.write |
| application.rule.read | read | read | rules.run AND facts.read AND facts.write |
| application.rule.retire | atomic_rule_retirement | rule_publish | unavailable_in_group_model |
| application.rule.run | durable_workflow | rule_run | rules.run AND facts.read AND facts.write |
| application.rule.run.cancel | technical_control | rule_run | unavailable_in_group_model |
| application.rule.run.list | read | read | rules.run AND facts.read AND facts.write |
| application.rule.run.read | read | read | rules.run AND facts.read AND facts.write |
| application.rule.run.reconcile | technical_control | rule_run | unavailable_in_group_model |
| application.state.read | read_only | read | application.enter |
| application.workflow.activate | atomic_policy_write | admin | unavailable_in_group_model |
| application.workflow.activity.complete | atomic_workflow_transition | read | unavailable_in_group_model |
| application.workflow.activity.evidence.list | read | read | unavailable_in_group_model |
| application.workflow.activity.evidence.read | read | read | unavailable_in_group_model |
| application.workflow.activity.return | atomic_workflow_transition | read | unavailable_in_group_model |
| application.workflow.deactivate | atomic_policy_write | admin | unavailable_in_group_model |
| application.workflow.list | read | read | unavailable_in_group_model |
| application.workflow.occurrence.cancel | atomic_workflow_transition | admin | unavailable_in_group_model |
| application.workflow.occurrence.read | read | read | unavailable_in_group_model |
| application.workflow.occurrence.start | atomic_workflow_transition | admin | unavailable_in_group_model |
| application.workflow.read | read | read | unavailable_in_group_model |
| application.workflow.save | current_workflow_write | admin | unavailable_in_group_model |
| application.workflow.worklist | read | read | unavailable_in_group_model |
| calculated.member.evaluate | read | read | unavailable_in_group_model |
| calculated.member.list | read | read | unavailable_in_group_model |
| calculated.member.materialize | durable_calculation | write | unavailable_in_group_model |
| calculated.member.read | read | read | unavailable_in_group_model |
| calculation.impact.explain | read | read | unavailable_in_group_model |
| calculation.recalculate.request | durable_write | rule_run | unavailable_in_group_model |
| calculation.status.read | read | read | unavailable_in_group_model |
| cube.aggregate.cancel | technical_control | read | unavailable_in_group_model |
| cube.aggregate.lineage.read | read | read | unavailable_in_group_model |
| cube.aggregate.read | read | read | unavailable_in_group_model |
| cube.aggregate.request | durable_technical_query | read | unavailable_in_group_model |
| cube.selection.preview | read | read | unavailable_in_group_model |
| cube.selection.read | read | read | unavailable_in_group_model |
| cube.selection.seal | technical_artifact_write | read | unavailable_in_group_model |
| cube.write.policy.activate | atomic_policy_write | admin | planning.policy.activate |
| cube.write.policy.deactivate | atomic_policy_write | admin | planning.policy.activate |
| cube.write.policy.list | read | admin | planning.policy.draft / planning.policy.activate |
| cube.write.policy.read | read | admin | planning.policy.draft / planning.policy.activate |
| cube.write.policy.save | current_policy_write | admin | planning.policy.draft |
| cube.write.scope.approve | reviewed_workflow_write | admin | unavailable_in_group_model |
| cube.write.scope.lock | reviewed_policy_write | admin | unavailable_in_group_model |
| cube.write.scope.read | read | read | unavailable_in_group_model |
| cube.write.scope.reopen | reviewed_policy_write | admin | unavailable_in_group_model |
| cube.write.scope.submit | reviewed_workflow_write | write | unavailable_in_group_model |
| cube.write.scope.worklist | read | read | unavailable_in_group_model |
| execution.delegation.create | atomic_security_write | admin | unavailable_in_group_model |
| execution.delegation.list | read_only | admin | unavailable_in_group_model |
| execution.delegation.read | read_only | admin | unavailable_in_group_model |
| execution.delegation.revoke | atomic_security_write | admin | unavailable_in_group_model |
| facts.calculation.publication.list | read | read | unavailable_in_group_model |
| facts.calculation.read | read | read | unavailable_in_group_model |
| facts.calculation.scan | read | read | unavailable_in_group_model |
| facts.cell.editability.read | read | read | facts.read |
| facts.cube.aggregate.cancel | technical_control | read | facts.read |
| facts.cube.aggregate.read | read_only | read | facts.read |
| facts.cube.aggregate.request | durable_technical_query | read | facts.read |
| facts.cube.layer-report.scan | read | read | unavailable_in_group_model |
| facts.cube.resolved.binding.list | read | read | unavailable_in_group_model |
| facts.cube.resolved.cancel | technical_control | read | unavailable_in_group_model |
| facts.cube.resolved.read | read | read | views.run AND facts.read |
| facts.cube.resolved.request | durable_technical_query | read | unavailable_in_group_model |
| facts.cube.resolved.result.read | read | read | unavailable_in_group_model |
| facts.cube.scan | read | read | facts.read |
| facts.cube.scenario.compare.read | read | read | unavailable_in_group_model |
| facts.cube.select | read | read | unavailable_in_group_model |
| facts.export.page | read | read | facts.export AND facts.read |
| facts.expression.calculate | durable_calculation | write | unavailable_in_group_model |
| facts.line-detail.list | read | read | facts.export AND facts.read |
| facts.line-detail.replace | durable_write | write | unavailable_in_group_model |
| facts.numeric.adjusted.read | read | read | unavailable_in_group_model |
| facts.numeric.adjusted.scan | read | read | unavailable_in_group_model |
| facts.numeric.batch | durable_write | write | facts.write |
| facts.numeric.iterate | durable_write | write | unavailable_in_group_model |
| facts.numeric.scale | durable_calculation | write | unavailable_in_group_model |
| facts.numeric.sequence | durable_write | write | unavailable_in_group_model |
| facts.numeric.transform | durable_write | write | unavailable_in_group_model |
| facts.projections.cleanup | durable_write | admin | unavailable_in_group_model |
| facts.projections.rebuild | durable_write | admin | unavailable_in_group_model |
| facts.slice.copy.prepare | durable_staging | write | unavailable_in_group_model |
| facts.slice.copy.status.read | read_only | read | unavailable_in_group_model |
| facts.source.append | durable_staging | write | facts.import AND facts.read AND facts.write |
| facts.source.begin | durable_staging | write | facts.import AND facts.read AND facts.write |
| facts.source.cancel | durable_write | write | facts.import AND facts.read AND facts.write |
| facts.source.csv.append | durable_staging | write | facts.import AND facts.read AND facts.write |
| facts.source.diagnostics.compile | durable_staging | write | unavailable_in_group_model |
| facts.source.manifest.attach | durable_staging | write | unavailable_in_group_model |
| facts.source.manifest.read | read | read | unavailable_in_group_model |
| facts.source.preview | preview | write | facts.import AND facts.read AND facts.write |
| facts.source.publish | durable_write | write | facts.import AND facts.read AND facts.write |
| facts.source.seal | durable_staging | write | facts.import AND facts.read AND facts.write |
| facts.source.staging.read | read | write | facts.import AND facts.read AND facts.write |
| facts.text.batch | durable_write | write | unavailable_in_group_model |
| facts.transfer.export.cancel | technical_cancel | read | facts.export AND facts.read |
| facts.transfer.export.manifest.list | read_only | read | facts.export AND facts.read |
| facts.transfer.export.manifest.read | read_only | read | facts.export AND facts.read |
| facts.transfer.export.payload.page | read_only | read | facts.export AND facts.read |
| facts.transfer.export.read | read | read | facts.export AND facts.read |
| facts.transfer.export.request | durable_query | read | facts.export AND facts.read |
| facts.transfer.import.cancel | technical_cancel | write | unavailable_in_group_model |
| facts.transfer.import.diagnostics.list | read_only | read | unavailable_in_group_model |
| facts.transfer.import.diagnostics.read | read_only | read | unavailable_in_group_model |
| facts.transfer.import.read | read | write | unavailable_in_group_model |
| facts.transfer.import.request | durable_write | write | unavailable_in_group_model |
| grid.definition.delete | current_definition_delete | write | views.delete |
| grid.definition.list | read | read | views.read |
| grid.definition.read | read | read | views.read |
| grid.definition.save | current_definition_write | write | views.save |
| metadata.applicability_relation.activate | current_definition_activation | rule_publish | unavailable_in_group_model |
| metadata.applicability_relation.deactivate | current_definition_activation | rule_publish | unavailable_in_group_model |
| metadata.applicability_relation.delete | current_definition_delete | rule_publish | unavailable_in_group_model |
| metadata.applicability_relation.list | read | read | unavailable_in_group_model |
| metadata.applicability_relation.read | read | read | unavailable_in_group_model |
| metadata.applicability_relation.save | current_definition_write | rule_design | unavailable_in_group_model |
| metadata.attribute-definition.create | atomic_write | admin | unavailable_in_group_model |
| metadata.attribute-definition.list | read | read | unavailable_in_group_model |
| metadata.attribute-definition.status.set | atomic_write | admin | unavailable_in_group_model |
| metadata.attribute-definition.update | atomic_write | admin | unavailable_in_group_model |
| metadata.attribute-definition.usage.read | read | read | unavailable_in_group_model |
| metadata.attribute-value.read | read | read | unavailable_in_group_model |
| metadata.attribute-value.set | atomic_write | admin | unavailable_in_group_model |
| metadata.attribute-values.patch | atomic_write | admin | unavailable_in_group_model |
| metadata.attribute-values.replace | atomic_write | admin | unavailable_in_group_model |
| metadata.authoring.context | read | read | metadata.browse |
| metadata.calendar.period.read | read | read | unavailable_in_group_model |
| metadata.calendar.period.set | atomic_metadata_write | admin | unavailable_in_group_model |
| metadata.classification.list | read | admin | metadata.classify |
| metadata.dimension.create | atomic_write | admin | metadata.structure.create |
| metadata.dimension.delete | atomic_write | admin | unavailable_in_group_model |
| metadata.dimension.describe | atomic_write | admin | metadata.browse AND metadata.structure.edit |
| metadata.dimension.list | read | read | metadata.browse |
| metadata.dimension.rename | atomic_write | admin | metadata.browse AND metadata.structure.edit |
| metadata.dimension.resolve | read | read | metadata.browse |
| metadata.dimension.security-string.set | atomic_write | admin | metadata.classify |
| metadata.dimension.status.set | atomic_write | admin | unavailable_in_group_model |
| metadata.hierarchy.build | atomic_write | admin | unavailable_in_group_model |
| metadata.hierarchy.create | atomic_write | admin | unavailable_in_group_model |
| metadata.hierarchy.default.set | atomic_write | admin | unavailable_in_group_model |
| metadata.hierarchy.list | read | read | metadata.browse |
| metadata.hierarchy.members.list | read | read | metadata.browse |
| metadata.hierarchy.members.set | atomic_write | admin | unavailable_in_group_model |
| metadata.hierarchy.read | read | read | metadata.browse |
| metadata.hierarchy.relationships.apply | atomic_write | admin | unavailable_in_group_model |
| metadata.hierarchy.relationships.preview | read_only | admin | unavailable_in_group_model |
| metadata.hierarchy.rename | atomic_write | admin | unavailable_in_group_model |
| metadata.hierarchy.status.set | atomic_write | admin | unavailable_in_group_model |
| metadata.layout.populated.activate.cancel | technical_control | admin | unavailable_in_group_model |
| metadata.layout.populated.activate.read | read_only | admin | unavailable_in_group_model |
| metadata.layout.populated.activate.request | durable_workflow | admin | unavailable_in_group_model |
| metadata.layout.populated.preview | read_only | admin | unavailable_in_group_model |
| metadata.layout.populated.replace.cancel | technical_control | admin | unavailable_in_group_model |
| metadata.layout.populated.replace.read | read_only | admin | unavailable_in_group_model |
| metadata.layout.populated.replace.request | durable_workflow | admin | unavailable_in_group_model |
| metadata.layout.populated.review | read_only | admin | unavailable_in_group_model |
| metadata.layout.populated.source.read | read_only | admin | unavailable_in_group_model |
| metadata.member.aggregation-operator.set | atomic_write | admin | unavailable_in_group_model |
| metadata.member.create | atomic_write | admin | metadata.structure.create |
| metadata.member.describe | atomic_write | admin | metadata.browse AND metadata.structure.edit |
| metadata.member.list | read | read | metadata.browse |
| metadata.member.numeric-kind.set | atomic_write | admin | unavailable_in_group_model |
| metadata.member.rename | atomic_write | admin | metadata.browse AND metadata.structure.edit |
| metadata.member.resolve | read | read | metadata.browse |
| metadata.member.security-string.set | atomic_write | admin | metadata.classify |
| metadata.member.security-tags.set | atomic_write | admin | metadata.classify |
| metadata.member.select | read | read | unavailable_in_group_model |
| metadata.member.status.set | atomic_write | admin | unavailable_in_group_model |
| metadata.member_list.activate | current_definition_activation | rule_publish | unavailable_in_group_model |
| metadata.member_list.adopt_configuration | source_wrapper_retirement | rule_publish | unavailable_in_group_model |
| metadata.member_list.deactivate | current_definition_activation | rule_publish | unavailable_in_group_model |
| metadata.member_list.delete | current_definition_delete | rule_publish | unavailable_in_group_model |
| metadata.member_list.evaluate | read | read | unavailable_in_group_model |
| metadata.member_list.list | read | read | unavailable_in_group_model |
| metadata.member_list.read | read | read | unavailable_in_group_model |
| metadata.member_list.save | current_definition_write | rule_design | unavailable_in_group_model |
| metadata.relationship.aggregation-operator.set | atomic_write | admin | unavailable_in_group_model |
| metadata.relationship.create | atomic_write | admin | unavailable_in_group_model |
| metadata.relationship.describe | atomic_write | admin | unavailable_in_group_model |
| metadata.relationship.list | read | read | metadata.browse |
| metadata.relationship.rename | atomic_write | admin | unavailable_in_group_model |
| metadata.relationship.security-string.set | atomic_write | admin | unavailable_in_group_model |
| metadata.relationship.status.set | atomic_write | admin | unavailable_in_group_model |
| metadata.security-tag.create | atomic_write | admin | metadata.classify |
| metadata.security-tag.list | read | read | metadata.classify |
| metadata.security-tag.status.set | atomic_write | admin | unavailable_in_group_model |
| metadata.security-tag.update | atomic_write | admin | metadata.classify |
| python.environment.authoring.read | read_only | admin | rules.design / python.environment.manage |
| python.environment.list | read_only | admin | rules.design / python.environment.manage |
| python.environment.profile.list | read_only | admin | python.environment.manage |
| python.environment.read | read_only | admin | python.environment.manage |
| python.environment.register | atomic_write | admin | python.environment.manage |
| python.program.activate | atomic_rule_publication | rule_publish | rules.test AND rules.publish AND facts.read AND facts.write |
| python.program.build | durable_technical_build | rule_run | unavailable_in_group_model |
| python.program.deactivate | atomic_rule_publication | rule_publish | unavailable_in_group_model |
| python.program.delete | atomic_rule_publication | rule_publish | unavailable_in_group_model |
| python.program.list | read_only | read | rules.inspect |
| python.program.read | read_only | read | rules.inspect |
| python.program.run | durable_business_workflow | rule_run | unavailable_in_group_model |
| python.program.save | atomic_rule_authoring | rule_design | rules.design |
| python.program.test | durable_technical_build | rule_design | rules.test AND facts.read AND facts.write |
| python.program.validate | durable_technical_build | rule_validate | unavailable_in_group_model |
| python.schedule.activate | atomic_configuration | admin | unavailable_in_group_model |
| python.schedule.deactivate | atomic_configuration | admin | unavailable_in_group_model |
| python.schedule.list | read_only | read | unavailable_in_group_model |
| python.schedule.occurrence.cancel | atomic_configuration | admin | unavailable_in_group_model |
| python.schedule.occurrence.list | read_only | read | unavailable_in_group_model |
| python.schedule.occurrence.read | read_only | read | unavailable_in_group_model |
| python.schedule.read | read_only | read | unavailable_in_group_model |
| python.schedule.run | atomic_configuration | admin | unavailable_in_group_model |
| python.schedule.save | atomic_configuration | admin | unavailable_in_group_model |
| rules.expression.activate | atomic_rule_publication | rule_publish | unavailable_in_group_model |
| rules.expression.list | read | read | unavailable_in_group_model |
| rules.expression.read | read | read | unavailable_in_group_model |
| rules.expression.run | durable_calculation | rule_run | unavailable_in_group_model |
| rules.expression.save | atomic_rule_authoring | rule_design | unavailable_in_group_model |
| rules.expression.sequence.cancel | atomic_sequence_control | write | unavailable_in_group_model |
| rules.expression.sequence.read | read | read | unavailable_in_group_model |
| rules.expression.sequence.run | durable_sequence | rule_run | unavailable_in_group_model |
| schedule.activate | atomic_configuration | admin | unavailable_in_group_model |
| schedule.deactivate | atomic_configuration | admin | unavailable_in_group_model |
| schedule.list | read_only | read | unavailable_in_group_model |
| schedule.read | read_only | read | unavailable_in_group_model |
| schedule.save | atomic_configuration | admin | unavailable_in_group_model |
| security.application.access.explain | read | admin | access.review |
| security.application.access.list | read | admin | unavailable_in_group_model |
| security.application.access.set | atomic_security_write | admin | unavailable_in_group_model |
| security.application.audit.list | read | admin | access.review |
| security.application.authorization.apply | atomic_security_write | admin | access.manage / roles.manage |
| security.application.authorization.objects.list | read | admin | access.manage |
| security.application.authorization.preview | read | admin | access.manage / roles.manage |
| security.application.authorization.read | read | admin | access.manage / access.review / roles.manage |
| security.application.authorization.tags.list | read | admin | access.manage |
| security.application.dimension-access.read | read | admin | unavailable_in_group_model |
| security.application.dimension-access.set | atomic_security_write | admin | unavailable_in_group_model |
| security.application.dimension-metadata-tags.read | read | admin | metadata.classify |
| security.application.dimension-policy.activate | atomic_security_write | admin | unavailable_in_group_model |
| security.application.dimension-policy.deactivate | atomic_security_write | admin | unavailable_in_group_model |
| security.application.dimension-policy.read | read | admin | unavailable_in_group_model |
| security.application.dimension-policy.save | atomic_security_write | admin | unavailable_in_group_model |
| security.application.dimension-tags.read | read | admin | unavailable_in_group_model |
| security.application.effective-access.list | read | admin | access.review |
| security.application.group-access.list | read | admin | unavailable_in_group_model |
| security.application.group-access.set | atomic_security_write | admin | unavailable_in_group_model |
| security.application.group-dimension-access.read | read | admin | unavailable_in_group_model |
| security.application.group-dimension-access.set | atomic_security_write | admin | unavailable_in_group_model |
| security.application.member-tags.read | read | admin | metadata.classify |
| security.application.receipt.read | read | admin | access.review |
| security.application.relationship-tags.read | read | admin | unavailable_in_group_model |
| security.application.resource-access.list | read | admin | access.review |
| security.application.subject.list | read | admin | unavailable_in_group_model |
| security.identity.current.read | read_only | read | application.enter |
| security.rule.access.set | atomic_security_write | admin | unavailable_in_group_model |
| security.rule.group-access.set | atomic_security_write | admin | unavailable_in_group_model |
| source.evidence.collection.delete | durable_write | write | unavailable_in_group_model |
| source.evidence.collection.list | read | read | unavailable_in_group_model |
| source.evidence.collection.read | read | read | unavailable_in_group_model |
| source.evidence.collection.save | durable_write | write | unavailable_in_group_model |
| source.evidence.document.delete | durable_write | write | unavailable_in_group_model |
| source.evidence.document.list | read | read | unavailable_in_group_model |
| source.evidence.document.read | read | read | unavailable_in_group_model |
| source.evidence.document.save | durable_write | write | unavailable_in_group_model |
| source.evidence.record.delete | durable_write | write | unavailable_in_group_model |
| source.evidence.record.list | read | read | unavailable_in_group_model |
| source.evidence.record.read | read | read | unavailable_in_group_model |
| source.evidence.record.save | durable_write | write | unavailable_in_group_model |

## Workspace — 16 functions

[Complete workspace contracts](contracts/workspace.json)

| Function | Mode | Required permission in legacy projection | Group assignment gate |
| --- | --- | --- | --- |
| security.workspace.access.set | atomic_security_write | workspace_admin | Separate scope authority |
| security.workspace.authorization-migration.activate | atomic_security_write | workspace_admin | Separate scope authority |
| security.workspace.authorization-migration.review | read | workspace_admin | Separate scope authority |
| security.workspace.bootstrap-groups.list | read | workspace_admin | Separate scope authority |
| security.workspace.group-access.list | read | workspace_admin | Separate scope authority |
| security.workspace.group-access.set | atomic_security_write | workspace_admin | Separate scope authority |
| security.workspace.people.list | read | workspace_admin | Separate scope authority |
| security.workspace.person-applications.list | read | workspace_admin | Separate scope authority |
| workspace.application.create | atomic_write | workspace_admin | Separate scope authority |
| workspace.application.purge.apply | atomic_write | workspace_admin | Separate scope authority |
| workspace.application.purge.prepare | read_only | workspace_admin | Separate scope authority |
| workspace.application.purge.quiesce | atomic_write | workspace_admin | Separate scope authority |
| workspace.reset.prepare | read_only | platform_operator_and_workspace_admin | Separate scope authority |
| workspace.reset.quiesce | atomic_write | platform_operator_and_workspace_admin | Separate scope authority |
| workspace.reset.resume | atomic_write | platform_operator_and_workspace_admin | Separate scope authority |
| workspace.reset.settle | atomic_write | platform_operator_and_workspace_admin | Separate scope authority |

## Reset — 1 functions

[Complete reset contracts](contracts/reset.json)

| Function | Mode | Required permission in legacy projection | Group assignment gate |
| --- | --- | --- | --- |
| workspace.reset.apply | atomic_write | platform_operator_and_workspace_admin_and_migration_owner | Separate scope authority |

## Platform — 17 functions

[Complete platform contracts](contracts/platform.json)

| Function | Mode | Required permission in legacy projection | Group assignment gate |
| --- | --- | --- | --- |
| identity.directory.reconcile | atomic_write | platform_operator | Separate scope authority |
| identity.group.create | atomic_write | platform_operator | Separate scope authority |
| identity.group.list | read | platform_operator | Separate scope authority |
| identity.group.membership.list | read | platform_operator | Separate scope authority |
| identity.group.membership.set | atomic_write | platform_operator | Separate scope authority |
| identity.group.read | read | platform_operator | Separate scope authority |
| identity.group.status.set | atomic_write | platform_operator | Separate scope authority |
| identity.group.update | atomic_write | platform_operator | Separate scope authority |
| identity.native-user.create | atomic_write | platform_operator | Separate scope authority |
| identity.native-user.list | read | platform_operator | Separate scope authority |
| identity.native-user.password.set | atomic_write | platform_operator | Separate scope authority |
| identity.native-user.read | read | platform_operator | Separate scope authority |
| identity.native-user.status.set | atomic_write | platform_operator | Separate scope authority |
| identity.native-user.update | atomic_write | platform_operator | Separate scope authority |
| identity.server-administrator.access.set | atomic_write | platform_operator | Separate scope authority |
| platform.operation.receipt.read | read | platform_operator | Separate scope authority |
| platform.workspace.create | atomic_write | platform_operator | Separate scope authority |

## Reading and regenerating the reference

[Processing and recovery contracts](contracts/processing.json) are keyed by exact function name. Follow `functionContract.file` for the full function schema; `schemaCoverage` distinguishes structural schemas from descriptive contracts. Do not interpret prose descriptions as JSON Schema.

Run `python -m scripts.export_prd_contract_reference` from the repository root to regenerate, or add `--check` to detect drift. This reads source registrations only and requires the project's Python dependencies; it does not connect to a database or identity provider.
