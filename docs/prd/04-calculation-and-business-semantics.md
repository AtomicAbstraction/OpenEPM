# 4. Calculation and business semantics

The platform supplies reusable numerical and multidimensional primitives. Applications declare the business meaning of their axes, units, mappings, rates and policies. A solution labelled “consolidation” is not automatically compliant with a particular accounting framework.

## 4.1 Exact arithmetic

**CALC-01.** Numeric transport uses exact decimal strings. Computation must preserve declared precision and explicit rounding boundaries. Binary floating-point approximation must not enter storage, comparison, allocation, totals, replay digests or displayed confirmation of an exact effect. Overflow, non-finite values and unsupported precision fail explicitly.

The reference implementation distinguishes Amount (`NUMERIC(28,8)`) and Ratio (`NUMERIC(20,12)`). Expression publication declares its rounding contract. For the current ordered numeric-expression compiler, `half_even_8` rounds once at each statement boundary, including the existing target when applying Add; later statements see that rounded amount. Other expression families can declare final-result rounding. Implementations must not replace these distinct boundaries with one unspecified “round to eight decimals” rule.

**CALC-02.** A numeric batch targets a coordinate at most once. Ordered changes to the same target belong in an ordered sequence. Set, Add and Clear have explicit semantics; Clear removes presence and is not Set zero. A sequence's later statements read the specified earlier state. An iterative operation has a declared iteration cap, convergence criterion and presence-change behavior; iteration must never emerge implicitly from an ordinary saved sequence.

Worked precision checks: exact `0.1 + 0.2` produces `0.30000000` at an amount boundary. Under half-even eight-decimal rounding, `1.000000005` rounds to `1.00000000`, while `1.000000015` rounds to `1.00000002`. A negative value follows the same tie-to-even rule. Division by zero fails unless a separately declared operator explicitly supplies another business policy. These examples test numerical semantics, not tax or accounting advice.

## 4.2 Presence and arithmetic kind

**CALC-03.** Absent data, zero, text and amounts cannot be interchanged by a calculation engine or aggregate. Each operator defines its missing-input behavior. A rule that uses a substitute for missing data declares that substitution. A missing rate cannot silently become one; an absent balance cannot silently become zero merely to let a calculation finish.

**CALC-04.** Ratio cells are nonadditive inputs to amount aggregates. In current aggregate contracts, a present authorized Ratio contributing to Sum, Minimum or Maximum causes `CUBE_AGGREGATE_AMOUNT_MEASURE_REQUIRED`; Count present can still count it. A combined rate is an authored ratio of appropriate totals, such as total cost divided by total quantity. Arithmetic kind is independent of whether a screen formats a number with a percent sign.

Acceptance: combine amounts, zeros, absent values and ratios deliberately; verify the declared result or refusal. Test the integer/scale limits and one value beyond each limit. Verify no partial publication on a numerical error within an atomic unit.

## 4.3 Hierarchy contribution and selection

**CALC-05.** A hierarchy query distinguishes member identity, structural inclusion, relationship placement and contribution operator. A shared member can appear along multiple paths; the authored plan determines which paths contribute and how. Unique-member navigation does not establish a financial contribution path. Aggregation lineage must explain the effective path/operator where its contract offers that result.

Selections account for inclusion, exclusion, authorized attributes and every fact axis. A sealed selection binds its exact resolved state and expiry. Reusing a stale selection or list pin requires a fresh review, not reinterpretation under new members. A query that cannot certify contribution paths must report that limitation rather than inventing a rollup.

## 4.4 Time, units and conversion

**CALC-06.** Calendar semantics come from declared Year/Period mappings: fiscal ordinal, first included date and exclusive end date. They are not inferred from spelling such as “P01” or from alphabetical order. The current period setter refuses overlaps and duplicate ordinals within a Year and records calculation impact atomically.

**CALC-07.** Unit conversion, currency conversion, balances over time, movement types, ownership and consolidation treatments require explicit application rules and metadata. A generic conversion primitive does not decide statutory policy. An application specification must state source/target units, factor/rate selection, direction, missing-rate treatment, rounding point and destination scope.

For example, an application may define revenue as quantity multiplied by price and margin as profit divided by revenue. It must state the coordinate relationship between those inputs and outputs, the price unit, missing-data behavior and zero-revenue behavior. The platform should validate and execute that definition, not infer it from names.

## 4.5 Rule lifecycle and publication

**CALC-08.** Authored source, validated plan, private test, activated rule and published calculation result are different objects/states. Validation checks source-bound structure and supported operations; impact explanation estimates authorized live scope; private test inspects prospective effects; activation establishes the exact executable current rule; execution publishes under current guards. None of those stages substitutes for another.

An authored Python program emits a plan, not direct database writes. The fixed core resolves typed references, parameters, selection and dependencies. Invalid known inputs can be rejected before signed admission. Submission still repeats current validation and authorization; admission is not a durable promise that the inputs will remain valid.

**CALC-09.** A calculation result has presence, coverage, producing identity and currentness relative to its dependencies. Changing relevant source data, metadata, policy or rule state can invalidate it. Pending impact processing is distinguishable from proven current or proven stale. Reading status or explaining impact must not itself repair or publish data.

**CALC-10.** Recalculation is separately admitted, durable work bound to the intended definition, business mode and impact context. New output replaces the applicable current publication only through an atomic validated publication boundary. A late worker cannot publish after its lease or source context becomes invalid.

## 4.6 Multi-unit execution and recovery

An application rule can compose checkpointed units. `committedUnits` counts receipt-confirmed checkpoints, not a scan of every possible physical child effect. `remainingUnits` can include a child whose effect committed but whose parent acknowledgement is unresolved. Cancelled parent work does not undo an already committed child.

**CALC-11.** Recovery must reconcile each original child identity before reporting aggregate completion or scheduling a replacement effect. The UI must expose partial publication or inspection-needed states honestly. Atomic numeric batches remain atomic; that property must not be falsely extended to an entire multi-job rule.

## 4.7 Reference owners and acceptance

The implementation owners include [numeric catalogue](../../epm_core/postgres_numeric_catalog.py), [numeric sequences](../../epm_core/postgres_numeric_sequence.py), [expression sequence compiler](../../epm_core/postgres_numeric_sequence_expression.py), [numeric iteration](../../epm_core/postgres_numeric_iteration.py), [expression rules](../../epm_core/postgres_expression_rules.py) and [calendar](../../epm_core/postgres_calendar.py). Exact schemas and examples are in the [operation reference](reference.md).

Acceptance requires exact known-answer results, boundary precision, absence/zero differentiation, ordered repeated-target behavior, stale dependency refusal, impact/currentness transitions, cancelled and interrupted publication, and current authorization after a queued delay. A visible number or a successful job label alone does not prove these semantics.
