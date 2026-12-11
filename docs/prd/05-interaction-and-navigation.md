# 5. Interaction and navigation

This chapter specifies the intended experience across the whole product. It is not a claim that every current screen has passed usability testing. The reference implementation is a dense desktop application with responsive reading and recovery paths; a complete mobile authoring product is not implied.

## 5.1 Organize around the user's next action

**UX-01.** Navigation answers three questions continuously: which application am I in, what work area am I using, and what object or data scope am I acting on? The current product groups application destinations as Overview, Data views, Work, Transfers, Model, Calculations, Activity and Administration. Model includes member lists; Work includes workflows; Administration includes access/policies and application state. Home, Applications and Server Administration sit outside an individual application's work areas.

The destination vocabulary comes from user tasks, not database tables or API transport names. A supported object without a full editor must still be discoverable, inspectable and explainable through an appropriate supported surface. Navigation visibility is informed by discovery, but hiding a link is never authorization.

**UX-02.** Each role receives a useful starting point: a planner's assigned work or saved view, a designer's model/calculation catalogue, a reviewer’s ready decisions and an operator's service/identity tasks. This is a task emphasis, not an invented permission role. Empty states say whether the user has no objects, no results for the current filter, no eligible permission, a pending read or an error.

## 5.2 Load useful data without unnecessary ceremony

**UX-03.** Entering a work area automatically reads its current permitted catalogue and a meaningful existing or explicitly labelled default selection. Requiring “Refresh member list” to display an otherwise available initial list adds a decision without business value. Refresh is appropriate for retrying a failed read, reconciling known stale state or explicitly updating an already displayed result.

Defaults must be reversible, visible and confined to reading. Choosing the first accessible dimension can populate a list; it cannot choose a business scenario for a write or silently remap existing facts. When multiple plausible choices materially change meaning, the UI presents them clearly before an effect.

**UX-04.** Search, filters, columns, page and expanded branches are retained within the appropriate presentation context. Changing application, actor or effective access removes incompatible values and drafts. Automatic background reads do not reset selection, scroll position, keyboard focus or editor contents. Routine authentication renewal must not remount the whole workspace or flash a sign-in/loading screen every few seconds.

## 5.3 Use screen space for relationships and comparison

**UX-05.** Allocate space according to the work. Tables and editors receive the main content area. Repeated hero headings, decorative cards, broad gutters and empty vertical bands must not force users to scroll before reaching their data. Group related controls by proximity and alignment; separate independent sections with restrained surface contrast, borders and concise labels.

The design inference is to preserve a stable compact command/context band, then give the remaining viewport to the working content. Contrast can reduce the need for large gaps, but it cannot replace semantic grouping or make every panel equally prominent. There is no universal density percentage: evaluate complete visible records, required comparisons, readable content and the time to perform the task.

**UX-06.** Density is not achieved by repeatedly shrinking type. Provide sufficient row/cell padding for scan and targeting, a stable alignment system and consistent column hierarchy. Quantities align for comparison; narrative content aligns for reading. IBM Carbon's table guidance supports allocating the main content width to tables and using deliberate row-size variants; it is a design reference, not a requirement to copy its pixel dimensions. [Carbon data-table guidelines](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines), [row specifications](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/specifications).

## 5.4 Long text, grids and identity

**UX-07.** Display meaningful identity consistently while preserving stable IDs internally. Combine code and name where this saves width without ambiguity; avoid repeating an identical code/name. Long labels wrap at suitable boundaries. Numeric data remains comparably aligned and must not be clipped into an apparently different number.

**UX-08.** Use wrapping according to content and task. Short categorical text can remain single-line. Descriptive labels can wrap across a small useful number of lines. Very long notes/descriptions need an accessible full-value reader or expanded row; unlimited wrapping across every cell can make one exceptional value destroy comparison across the entire table. Any truncation must be visibly indicated and the full value available by keyboard and pointer. A hover-only tooltip is insufficient.

**UX-09.** Headers, row identity, active cell and essential controls remain understandable during horizontal and vertical movement. Pinning must release or adapt when it would cover the usable viewport at narrow widths or high zoom. The grid can scroll in its own container while surrounding controls reflow. W3C explicitly distinguishes a two-dimensional data table from its individual cells and surrounding content; this supports containing table scroll rather than forcing the whole page to scroll in two directions. [W3C Reflow guidance](https://www.w3.org/WAI/WCAG22/Understanding/reflow).

**UX-10.** Large member catalogues use a basic identity/index projection and bounded detailed-value reads. Unloaded detail cells visibly differ from absent values. Off-page proposal review obtains complete current values for every affected field before enabling publication; a partially loaded baseline cannot become a partial implicit overwrite.

## 5.5 Editing, batch changes and recovery

**UX-11.** Editing has explicit states: current value, unsubmitted draft, invalid draft, reviewed change, submitted/running operation, confirmed effect, definite refusal and uncertain outcome. Feedback appears next to the relevant field or operation. A user can correct invalid input without reconstructing other entries. Copy/paste preserves exact typed values, presence and authorized scope.

**UX-12.** Leave-and-return behavior preserves the origin object, active field, filter and draft where authority/context still permits it. Returning from Activity, a relationship inspector or a receipt opens the original working location. Stable object identity must drive this restoration; matching rendered text is unreliable when names wrap or repeat.

**UX-13.** On an interrupted submission, the interface offers inspection/reconciliation of the original operation. It explains what remains known and unknown in ordinary terms. It must not re-admit a new effect or label an unconfirmed write “not saved.” Routine administrators do not make generic trust, confidence or personal-review attestations. A business workflow's explicitly authored attestation remains a separate functional condition.

Concrete impact review is still required where a real consequence warrants it: changing a populated grain, deleting dependent definitions, purging an application or overriding an authored workflow state. Review presents the target and effect, not a ceremonial declaration that the administrator is responsible.

## 5.6 Accessible interaction

**UX-14.** The target is WCAG 2.2 AA across supported workflows. Semantic headings, table/grid relationships, accessible names, keyboard operation, visible focus, error association and non-color state cues are required. Text contrast and component/focus contrast follow the applicable criterion; a light border that is essential to identify an input is not merely decoration. Zoom, text-spacing overrides and reduced motion must not remove actions or meaning. These are acceptance targets, not a claim of completed certification. [WCAG 2.2](https://www.w3.org/TR/WCAG22/).

The focus order follows the visible task: choose context, inspect/read, edit, review, submit, inspect outcome. Dialogs and inspectors return focus to the invoking control or its meaningful successor. Status announcements are concise and must not repeatedly interrupt a screen reader during polling. Pointer and keyboard users have equivalent access to full text, context menus and recovery.

## 5.7 Product-specific acceptance

Evaluate actual populated journeys, not only empty screens:

1. Open a 50-row member page with long IDs/names and 12 parent placements; find a member, inspect a specific relationship and return to the same field.
2. Read/edit text, Boolean, Decimal and MemberReference attributes; distinguish loading, absence and present empty values; paste across a page boundary and inspect every proposed effect.
3. Open a calculation and immediately read its authored code; save, test, activate and run without losing source or input context.
4. Open assigned work, inspect the exact data/receipt, return it with instructions, correct it and complete review.
5. Change access as an administrator, explain the result and verify that a previously open unauthorized view clears.
6. Repeat critical tasks at narrow width and native 200%/400% zoom; verify visible active/recovery controls and no identity column obscuring the grid.
7. Leave the session idle and then continue an edit. Observe renewal and stale-state behavior without flicker, repeated authentication or silent draft loss.

Record task outcome, errors, backtracking, lost context, visible content and any measured latency. Expert role walkthroughs can identify defects when participants are unavailable, but must be labelled simulated walkthroughs rather than user interviews. Human preference and broad “intuitiveness” claims remain unproven until observed.
