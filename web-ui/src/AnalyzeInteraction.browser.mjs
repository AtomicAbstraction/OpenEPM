import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer as createHttpServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, extname, sep, relative } from "node:path";
import { createHash } from "node:crypto";
import { nativeZoomBrowser } from "../../tests/browser_native_zoom.mjs";
import { reviewMembers } from "../../tests/ui_ux_review_data.mjs";
import {
  gridCompositionAlternatives,
  gridStudyCommonCss,
  prepareGridStudy,
} from "../../tests/ui_ux_grid_composition_study.mjs";
import { reviewGridScope } from "../../tests/ui_ux_grid_scope_study.mjs";
import { reviewGridControls } from "../../tests/ui_ux_grid_controls_study.mjs";
import { reviewGridColumns } from "../../tests/ui_ux_grid_columns_study.mjs";
import { reviewGridPagination } from "../../tests/ui_ux_grid_pagination.mjs";
const pagingCheck = process.argv.includes("--paging-check");
const columnsCheck = process.argv.includes("--columns-check");
const columnsStudy = process.argv.includes("--columns-study") || columnsCheck;
const controlsCheck = process.argv.includes("--controls-check");
const controlsStudy =
  process.argv.includes("--controls-study") || controlsCheck;
const scopeCheck = process.argv.includes("--scope-check");
const scopeStudy = process.argv.includes("--scope-study") || scopeCheck;
const nativeZoom = Number(process.env.OPEN_EPM_NATIVE_ZOOM || 0);
if (nativeZoom && ![2, 4].includes(nativeZoom))
  throw new Error("INVALID_NATIVE_ZOOM");
const widths = JSON.parse(
  process.env.OPEN_EPM_GRID_WIDTHS || "[1280,650,651,684,950,951,320]",
);
if (process.argv.includes("--context-study"))
  throw new Error(
    "The obsolete context prototype is retired. Use --controls-study, --scope-study or --context-layout.",
  );
const contextLayoutOnly = process.argv.includes("--context-layout");
const cellLayoutOnly = process.argv.includes("--cell-layout");
const mutationsOnly = process.argv.includes("--mutations-only");
const densityOnly = process.argv.includes("--density");
const automaticContext = process.argv.includes("--automatic-context");
const designReview =
  process.argv.includes("--design-review") ||
  automaticContext ||
  scopeStudy ||
  controlsStudy;
const compositionStudy = process.argv.includes("--composition-study");
const canonicalLayoutOnly =
  pagingCheck ||
  columnsStudy ||
  process.argv.includes("--canonical-layout") ||
  densityOnly ||
  designReview ||
  contextLayoutOnly;
const viewportHeight = Number(process.env.OPEN_EPM_GRID_HEIGHT || 1000);
const root = process.cwd(),
  web = resolve(root, "web-ui");
const require = createRequire(resolve(web, "package.json"));
const { chromium } = require(
  resolve(
    execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim(),
    "playwright",
  ),
);
const { createServer } = await import(
  resolve(web, "node_modules/vite/dist/node/index.js")
);
const scratch = await mkdtemp(resolve(tmpdir(), "openepm-ip13-grid-"));
const compiled = process.env.OPEN_EPM_GRID_SERVE === "preview";
const dist = resolve(web, "dist");
const staticServer = compiled
  ? createHttpServer(async (req, res) => {
      try {
        const pathname = new URL(req.url, "http://fixture.local").pathname;
        const file =
          pathname === "/"
            ? resolve(dist, "index.html")
            : resolve(dist, pathname.replace(/^\/ui\//, ""));
        if (!file.startsWith(dist + sep)) {
          res.writeHead(404).end();
          return;
        }
        const mime = {
          ".html": "text/html",
          ".js": "text/javascript",
          ".css": "text/css",
          ".ttf": "font/ttf",
          ".woff2": "font/woff2",
          ".svg": "image/svg+xml",
          ".json": "application/json",
        };
        res.writeHead(200, {
          "Content-Type": mime[extname(file)] || "application/octet-stream",
        });
        res.end(await readFile(file));
      } catch {
        res.writeHead(404).end();
      }
    })
  : null;
const server = compiled
  ? {
      httpServer: staticServer,
      listen: () =>
        new Promise((done) => staticServer.listen(0, "127.0.0.1", done)),
      close: () => new Promise((done) => staticServer.close(done)),
    }
  : await createServer({
      root: web,
      cacheDir: scratch,
      configLoader: "runner",
      server: { host: "127.0.0.1", port: 0 },
      clearScreen: false,
      logLevel: "error",
    });
const files = [
  "web-ui/src/Analyze.tsx",
  "web-ui/src/AnalyzeInteraction.browser.mjs",
  "tests/ui_ux_grid_controls_study.mjs",
  "tests/ui_ux_grid_columns_study.mjs",
  "tests/ui_ux_grid_pagination.mjs",
  "web-ui/src/grid-pagination.ts",
  "web-ui/src/grid-focus.ts",
  "web-ui/src/exact-cell-mutation.tsx",
  "web-ui/src/App.tsx",
  "web-ui/src/unsaved-work.ts",
  "web-ui/src/grid-read-contract.ts",
  "web-ui/src/styles.css",
  "web-ui/src/data-workspaces.css",
];
const manifest = async () =>
  Promise.all(
    files.map(async (path) => ({
      path,
      sha256: createHash("sha256")
        .update(await readFile(resolve(root, path)))
        .digest("hex"),
    })),
  );
const before = await manifest();
async function artifactManifest(directory = dist) {
  const entries = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = resolve(directory, entry.name);
    if (entry.isDirectory()) entries.push(...(await artifactManifest(file)));
    else
      entries.push({
        path: relative(dist, file),
        sha256: createHash("sha256")
          .update(await readFile(file))
          .digest("hex"),
      });
  }
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}
const artifactBefore = compiled ? await artifactManifest() : null;
const report = {
  compiledArtifact: compiled,
  artifactFiles: artifactBefore,
  method:
    "Read-only source assessment with real Chromium App/Analyze and intercepted synthetic APIs only. Mock conflict and lost-response paths cause no server effect.",
  sourceFiles: before,
  sourceChanged: false,
  pageErrors: [],
  unknownApi: [],
  observations: [],
  nativeZoom: [],
  nativeZoomHarness: nativeZoom
    ? {
        method:
          "Chromium tabs.setZoom / getZoom in a fresh persistent profile per case; no user browser or shared backend",
        helperSha256: createHash("sha256")
          .update(
            await readFile(resolve(root, "tests/browser_native_zoom.mjs")),
          )
          .digest("hex"),
      }
    : null,
  qualificationGaps: [
    nativeZoom
      ? "Actual native Chromium tab zoom is exercised in a disposable profile; human assistive-technology observations remain separate."
      : "Recorded CSS viewport sizes are layout observations; they do not by themselves establish native browser zoom or assistive-technology behavior.",
    designReview
      ? "Synthetic eight-dimension forecast is a populated presentation fixture, not production-scale, domain or security qualification."
      : "Synthetic grid fixtures exercise only their recorded layout/interaction scenarios, not domain/security/whole-grain qualification.",
  ],
};
const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
let browser;
const describe = (page) =>
  page.evaluate(() => {
    const x = document.activeElement;
    return {
      tag: x?.tagName,
      role: x?.getAttribute("role"),
      label:
        x?.getAttribute("aria-label") || x?.textContent?.trim().slice(0, 180),
      row: x?.getAttribute("data-grid-row"),
      column: x?.getAttribute("data-grid-column"),
      tabIndex: x?.tabIndex,
      disabled: x?.disabled ?? false,
    };
  });
try {
  await server.listen();
  const base = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = nativeZoom
    ? await nativeZoomBrowser(chromium, scratch, nativeZoom)
    : await chromium.launch({ headless: true });
  report.browserVersion = browser.version();
  const fixedCellMembers =
    cellLayoutOnly || contextLayoutOnly
      ? {
          Entity: "Corporate",
          Scenario: "Budget",
          Year: "FY2027",
          View: "Periodic",
          DataType: "Amount",
          Value: "Input",
        }
      : {};
  async function setup(
    width,
    longLabels = false,
    mutation = "none",
    flat = false,
    presentationProbe = null,
    pagingProbe = null,
  ) {
    const context = await browser.newContext({
        viewport: { width, height: viewportHeight },
      }),
      page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (e) => report.pageErrors.push(e.message));
    page.on("dialog", (d) => d.accept());
    const rowIds =
      presentationProbe?.rowIds ||
      (presentationProbe
        ? Array.from(
            { length: Math.max(1, presentationProbe.values.length) },
            (_, i) => `Metric-${i}`,
          )
        : longLabels
          ? [
              "Department_" + "LongBusinessLabel_".repeat(7) + "Cost",
              "Department_" + "LongBusinessLabel_".repeat(7) + "Hours",
              "Department_" + "LongBusinessLabel_".repeat(7) + "Rate",
            ]
          : ["Cost", "Hours", "Rate"]);
    const columnIds =
      presentationProbe?.columnIds ||
      (presentationProbe
        ? ["Jan"]
        : longLabels
          ? Array.from(
              { length: 4 },
              (_, i) =>
                "FinancialYear2026_" +
                "LongReportingPeriod_".repeat(5) +
                (i + 1),
            )
          : ["Jan", "Feb", "Mar", "Apr"]);
    const dimensionIds =
      cellLayoutOnly || contextLayoutOnly
        ? ["Account", "Period", ...Object.keys(fixedCellMembers)]
        : presentationProbe?.definition
          ? presentationProbe.definition.selection.dimensions.map(
              (axis) => axis.dimensionId,
            )
          : longLabels
            ? [
                "Account_" + "LongDimensionName_".repeat(7),
                "Period_" + "LongDimensionName_".repeat(7),
              ]
            : ["Account", "Period"];
    const application = {
      workspaceId: "fixture",
      applicationId: "grid",
      name: "Dense grid fixture",
      status: "Active",
      kind: "blank",
    };
    const catalog = {
      applicationAccess: {
        role: "Editor",
        workspaceAdministrator: false,
        issuer: "fixture",
        subjectId: "operator",
      },
      enabledCapabilities: [],
      functions: Object.fromEntries(
        [
          "metadata.dimension.list",
          "metadata.member.list",
          "facts.cube.scan",
          "facts.numeric.batch",
          "facts.cell.editability.read",
        ].map((k) => [k, {}]),
      ),
      revisions: { metadata: 2, data: 2, policy: 1, security: 1, commit: 2 },
    };
    if (cellLayoutOnly || contextLayoutOnly) {
      catalog.functions["grid.definition.save"] = {};
      catalog.functions["facts.text.batch"] = {};
    }
    if (mutation === "reader-layout") {
      catalog.applicationAccess.role = "Reader";
      delete catalog.functions["facts.numeric.batch"];
      delete catalog.functions["facts.text.batch"];
    }
    const definition =
      presentationProbe &&
      (presentationProbe.definition || {
        format: "openepm-cube-view-v1",
        viewId: "presentation",
        name: "Presentation fixture",
        selection: {
          format: "openepm-cube-selection-v1",
          metadataRevision: 2,
          dimensions: dimensionIds.map((dimensionId, i) => ({
            dimensionId,
            include: { kind: "members", memberIds: i ? columnIds : rowIds },
            exclude: null,
          })),
        },
        layout: {
          pages: [],
          rows: [dimensionIds[0]],
          columns: [dimensionIds[1]],
          filters: [],
        },
        dataSource: { kind: "raw", resultKey: null },
        suppression: { missing: false, zero: false },
        pageSize: presentationProbe.pageSize || 100,
      });
    if (presentationProbe) {
      catalog.functions["grid.definition.list"] = {};
      catalog.functions["facts.cube.resolved.read"] = {
        canonicalViewRead: "openepm-cube-view-read-v1",
      };
      if (
        (scopeStudy || controlsStudy) &&
        presentationProbe.persona === "creator"
      ) {
        for (const fn of [
          "facts.slice.copy.prepare",
          "facts.source.preview",
          "facts.source.publish",
        ])
          catalog.functions[fn] = {};
      }
      if (presentationProbe.persona === "creator") {
        catalog.functions["grid.definition.save"] = {};
        catalog.functions["grid.definition.delete"] = {};
      } else if (presentationProbe.persona === "reader") {
        catalog.applicationAccess.role = "Reader";
        delete catalog.functions["facts.numeric.batch"];
      }
    }
    let releasePendingRead = null;
    let signalPendingRead;
    let pendingReadReady = new Promise((resolve) => {
      signalPendingRead = resolve;
    });
    let gridReads = 0,
      effectCalls = 0,
      admissions = 0,
      firstPacket = null;
    const cells = (next = false) =>
      rowIds.flatMap((r, i) =>
        columnIds.map((c, j) => ({
          members: {
            ...fixedCellMembers,
            [dimensionIds[0]]: next ? r + "Next" : r,
            [dimensionIds[1]]: c,
          },
          kind: mutation === "text-layout" ? "text" : "numeric",
          text:
            mutation === "text-layout"
              ? "Recruitment assumptions\nThree new positions from July.\nRetain the full explanation and its line breaks."
              : undefined,
          textChangeId: mutation === "text-layout" ? "fixture-text" : undefined,
          amount: `${100 + i * 10 + j}.00000000`,
          numericChangeId: "fixture-cell-" + i + "-" + j,
          lastRevision: 2,
        })),
      );
    await page.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== base) return route.abort();
      if (!u.pathname.startsWith("/api/")) return route.continue();
      const body = route.request().postDataJSON(),
        path = u.pathname;
      if (path === "/api/applications")
        return route.fulfill(
          json({ applications: [application], nextAfter: null }),
        );
      if (path === "/api/session-identity")
        return route.fulfill(
          json({
            issuer: "fixture",
            subject: "operator",
            identityBinding: "a".repeat(64),
            displayIdentity: "Fixture operator",
          }),
        );
      if (path === "/api/runtime")
        return route.fulfill(
          json({
            readOnlyReview: false,
            build: { sourceCommit: "a".repeat(40), packagedSchema: 381 },
          }),
        );
      if (path === "/api/platform/browser/catalog")
        return route.fulfill(json({ languageVersion: 2, functions: {} }));
      if (path === "/api/catalog") return route.fulfill(json(catalog));
      if (path === "/api/tasks")
        return route.fulfill(
          json({ tasks: [], nextSequence: 0, hasMore: false }),
        );
      if (path === "/api/preview")
        return route.fulfill(
          json({
            previewToken: "fixture-exact-preview-token",
            programDigest: "b".repeat(64),
            revisionVector: { data_revision: 2 },
          }),
        );
      if (path === "/api/operation-admission") {
        admissions++;
        return route.fulfill(
          json({
            operationId: `oa1_zz_${"a".repeat(32)}_${"A".repeat(43)}`,
            expiresAt: Math.floor(Date.now() / 1000) + 900,
            intentDigest: "c".repeat(64),
          }),
        );
      }
      if (path === "/api/submit") {
        effectCalls++;
        if (!firstPacket) firstPacket = body;
        else
          assert.deepEqual(
            body,
            firstPacket,
            "Reconcile must replay exact original packet",
          );
        if (effectCalls > 1)
          return route.fulfill(
            json({ jobId: "d".repeat(32), status: "ready" }),
          );
        if (mutation === "conflict")
          return route.fulfill(
            json({ code: "STALE_OR_MISMATCHED_V2_PREVIEW" }, 400),
          );
        if (mutation === "unknown") return route.abort("failed");
        throw new Error("Unexpected fixture effect");
      }
      if (path === "/api/job" && mutation === "unknown") {
        assert.deepEqual(body, {
          workspaceId: application.workspaceId,
          applicationId: application.applicationId,
          operationId: firstPacket.idempotencyKey,
        });
        return route.fulfill(json({ job_id: "d".repeat(32), status: "ready" }));
      }
      if (path === "/api/read") {
        const fn = body.program.function,
          args = body.program.arguments;
        if (presentationProbe && fn === "grid.definition.list")
          return route.fulfill(
            json({
              result: {
                grids: [
                  {
                    gridId: definition.viewId,
                    name: definition.name,
                    definition,
                    stateToken: "c".repeat(64),
                    metadataRevision: 2,
                    canonicalDigest: "fixture-view-digest",
                    creator: { issuer: "fixture", subjectId: "operator" },
                  },
                ],
                nextAfterGridId: null,
                collectionToken: "d".repeat(64),
              },
            }),
          );
        if (presentationProbe && fn === "facts.cube.resolved.read") {
          gridReads++;
          assert.deepEqual(
            args.view,
            presentationProbe.expectedView && gridReads > 1
              ? presentationProbe.expectedView
              : definition,
          );
          const readPolicy = {
            semantics:
              presentationProbe.policySequence?.[gridReads - 1] ||
              (definition.dataSource.kind === "raw" ? "own" : "stored"),
          };
          assert.deepEqual(args.readPolicy, readPolicy);
          const outcome = await new Promise((resolve) => {
            assert.equal(
              releasePendingRead,
              null,
              "Only one canonical read may be pending",
            );
            releasePendingRead = resolve;
            signalPendingRead();
          });
          releasePendingRead = null;
          if (outcome === "failure")
            return route.fulfill(
              json({ code: "CUBE_VIEW_READ_BUDGET_EXCEEDED" }, 400),
            );
          const values =
            outcome === "text"
              ? [
                  [
                    {
                      present: true,
                      value: "",
                      unit: "text",
                      origin: "input",
                      currentness: "current",
                      resultStateToken: null,
                    },
                  ],
                ]
              : presentationProbe.values;
          return route.fulfill(
            json({
              result: {
                format: "openepm-cube-view-read-v1",
                dataSource: definition.dataSource,
                readPolicy,
                complete: true,
                snapshot: { commitRevision: 2 },
                presentation: {
                  pageSize: definition.pageSize,
                  rowCount: values.length,
                },
                rows: values.map((raw, i) => ({
                  members:
                    presentationProbe.coordinates?.[i] ||
                    (presentationProbe.definition
                      ? Object.fromEntries(
                          definition.selection.dimensions.map((axis) => [
                            axis.dimensionId,
                            axis.include.kind === "member"
                              ? axis.include.memberId
                              : axis.include.memberIds[0],
                          ]),
                        )
                      : { Account: rowIds[i], Period: "Jan" }),
                  values:
                    definition.dataSource.kind === "calculated"
                      ? { calculated: raw }
                      : definition.dataSource.kind === "combined"
                        ? { raw, calculated: raw }
                        : { raw },
                })),
              },
            }),
          );
        }
        if (fn === "metadata.dimension.list")
          return route.fulfill(
            json({
              result: {
                rows: dimensionIds.map((id, index) => ({
                  dimension_id: id,
                  name: id,
                  model_role:
                    cellLayoutOnly ||
                    contextLayoutOnly ||
                    scopeStudy ||
                    controlsStudy ||
                    columnsStudy ||
                    pagingCheck
                      ? id
                      : index === 0
                        ? "Account"
                        : "Period",
                  status: "Active",
                })),
                nextAfterDimensionId: null,
                metadataRevision: 2,
              },
            }),
          );
        if (fn === "metadata.member.list")
          return route.fulfill(
            json({
              result: {
                rows: (presentationProbe?.definition
                  ? (() => {
                      const axis = definition.selection.dimensions.find(
                        (item) =>
                          item.dimensionId ===
                          (args.dimensionId || args.dimension),
                      );
                      return axis.include.kind === "member"
                        ? [axis.include.memberId]
                        : axis.include.memberIds;
                    })()
                  : fixedCellMembers[args.dimensionId || args.dimension]
                    ? [fixedCellMembers[args.dimensionId || args.dimension]]
                    : (args.dimensionId || args.dimension) === dimensionIds[0]
                      ? rowIds
                      : columnIds
                ).map((id) => ({
                  member_id: id,
                  name:
                    presentationProbe?.labels?.[id] ||
                    (contextLayoutOnly &&
                    longLabels &&
                    fixedCellMembers[args.dimensionId || args.dimension]
                      ? `${id} — North America consolidated operations and shared services planning scope with a complete descriptive member name`
                      : id),
                  status: "Active",
                })),
                nextAfterMemberId: null,
                metadataRevision: 2,
              },
            }),
          );
        if (fn === "facts.cell.editability.read") {
          if (presentationProbe?.denyInspection)
            return route.fulfill(
              json({ code: "APPLICATION_GRANT_REQUIRED" }, 403),
            );
          return route.fulfill(
            json({
              result: {
                editable:
                  presentationProbe?.persona !== "reader" &&
                  mutation !== "reader-layout" &&
                  args.source !== "calculated",
                reasonCode:
                  mutation === "reader-layout"
                    ? "WRITE_GRANT_REQUIRED"
                    : args.source === "calculated"
                      ? "CALCULATED_RESULT_READ_ONLY"
                      : "RAW_INPUT_EDITABLE",
                message:
                  mutation === "reader-layout"
                    ? "You can read this value; editing is not available."
                    : args.source === "calculated"
                      ? "Calculated results are read only."
                      : "Current raw input is editable.",
              },
            }),
          );
        }
        if (fn === "facts.cube.scan") {
          if (args.includeMissing)
            return route.fulfill(
              json({
                result: {
                  rows: cells().filter((c) =>
                    Object.entries(args.members).every(
                      ([k, v]) => c.members[k] === v,
                    ),
                  ),
                  snapshotRevision: 2,
                  nextCursor: null,
                  source: "raw",
                },
              }),
            );
          gridReads++;
          if (pagingProbe) {
            const result = await pagingProbe(args, cells);
            return route.fulfill(json(result.body, result.status || 200));
          }
          return route.fulfill(
            json({
              result: {
                rows: flat
                  ? [
                      ...cells(Boolean(args.cursor)),
                      {
                        ...cells(Boolean(args.cursor))[0],
                        kind: "text",
                        text: "A note",
                      },
                    ]
                  : cells(Boolean(args.cursor)),
                snapshotRevision: 2,
                nextCursor: args.cursor ? null : "fixture-page-2",
                source: "raw",
              },
            }),
          );
        }
      }
      report.unknownApi.push({ path, fn: body?.program?.function });
      return route.fulfill(json({ code: "UNEXPECTED_FIXTURE_API" }, 400));
    });
    await page.goto(base + "/#/grid/0?workspace=fixture&application=grid");
    if (nativeZoom) {
      report.nativeZoom.push(await browser.apply(page));
      report.browserVersion = browser.version();
    }
    if (presentationProbe) {
      const opener = page.getByRole("button", {
        name: "Open view",
        exact: true,
      });
      await opener.waitFor();
      if (!presentationProbe.deferOpen) await opener.click();
      return {
        context,
        page,
        counts: () => ({ gridReads, effectCalls, admissions }),
        releaseRead: async (outcome = "success") => {
          let timeout;
          try {
            await Promise.race([
              pendingReadReady,
              new Promise((_, reject) => {
                timeout = setTimeout(
                  () =>
                    reject(
                      new Error(
                        "Canonical read did not reach the intercepted API",
                      ),
                    ),
                  8000,
                );
              }),
            ]);
            assert.ok(
              releasePendingRead,
              "Expected one pending canonical read",
            );
            pendingReadReady = new Promise((resolve) => {
              signalPendingRead = resolve;
            });
            releasePendingRead(outcome);
          } finally {
            clearTimeout(timeout);
          }
        },
        readPending: () => Boolean(releasePendingRead),
      };
    }
    await page.getByRole("button", { name: "New view", exact: true }).click();
    await page
      .getByRole("button", { name: "Suggest layout", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Apply layout", exact: true })
      .click();
    await page.locator('[data-grid-row="0"][data-grid-column="0"]').waitFor();
    return {
      context,
      page,
      counts: () => ({ gridReads, effectCalls, admissions }),
    };
  }
  if (contextLayoutOnly) {
    const variants = ["implemented"];
    for (const role of ["planner", "reader"])
      for (const { width, longLabels } of [
        { width: 1280, longLabels: false },
        { width: 390, longLabels: false },
        { width: 320, longLabels: false },
        { width: 1280, longLabels: true },
        { width: 390, longLabels: true },
      ])
        for (const variant of variants) {
          const { context, page, counts } = await setup(
            width,
            longLabels,
            role === "reader" ? "reader-layout" : "none",
          );
          await page.setViewportSize({
            width,
            height: width === 390 ? 844 : 800,
          });
          await page.waitForLoadState("networkidle");
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.evaluate(
            () =>
              new Promise((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(resolve)),
              ),
          );
          const metrics = await page.evaluate(() => {
            const bounds = (selector) => {
              const r = document
                .querySelector(selector)
                .getBoundingClientRect();
              return {
                top: r.top,
                height: r.height,
                bottom: r.bottom,
                width: r.width,
              };
            };
            return {
              viewport: { width: innerWidth, height: innerHeight },
              scrollY,
              pageWidth: document.documentElement.scrollWidth,
              pov: bounds(".pov-bar"),
              firstCell: bounds("[data-grid-row='0'][data-grid-column='0']"),
              grid: bounds(".grid-panel"),
              footer: bounds(".grid-status"),
              context: document.querySelector(".pov-bar").innerText,
              visibleContextControls: [
                ...document.querySelectorAll(".pov-selector-control"),
              ].filter((e) => e.getBoundingClientRect().height > 0).length,
            };
          });
          assert.equal(metrics.pageWidth, width);
          assert.equal(
            metrics.scrollY,
            0,
            "Initial-view comparison starts at the page top",
          );
          assert.equal(counts().effectCalls, 0);
          assert.equal(metrics.visibleContextControls, 6);
          report.observations.push({
            kind: "grid-context-layout",
            role,
            variant,
            longLabels,
            metrics,
            counts: counts(),
            prototype: false,
          });
          await page.screenshot({
            path: resolve(
              process.env.OPEN_EPM_GRID_SCREENSHOTS,
              `context-${role}-${width}-${variant}${longLabels ? "-long" : ""}.png`,
            ),
            fullPage: true,
            animations: "disabled",
          });
          {
            const values = await page
              .locator(".react-cube-grid tbody td")
              .allTextContents();
            for (const label of await page
              .locator(".pov-dimension-name")
              .all()) {
              const height = await label.evaluate(
                (el) => el.getBoundingClientRect().height,
              );
              assert(
                height < 19,
                "Short dimension names must stay readable when their member description is long",
              );
            }
            const controls = page.locator(".pov-selector-control > button");
            for (let i = 0; i < (await controls.count()); i++) {
              const control = controls.nth(i);
              await control.click();
              const dialog = page.getByRole("dialog");
              await dialog.waitFor();
              await dialog.press("Escape");
              await dialog.waitFor({ state: "detached" });
              assert.equal(
                await control.evaluate((el) => el === document.activeElement),
                true,
                "Context picker returns focus to its visible trigger",
              );
            }
            assert.deepEqual(
              await page.locator(".react-cube-grid tbody td").allTextContents(),
              values,
            );
            assert.equal(counts().gridReads, 1);
            assert.equal(counts().effectCalls, 0);
            assert(
              metrics.grid.bottom - metrics.footer.bottom < 3,
              "No forced empty panel below the table footer",
            );
            if (!longLabels)
              assert(
                metrics.firstCell.bottom < (width === 1280 ? 500 : 760),
                "Ordinary context leaves data in the initial viewport",
              );
            report.observations.at(-1).allContextPickersAndReturnVerified =
              true;
          }
          await context.close();
        }
  }
  if (cellLayoutOnly) {
    for (const kind of ["numeric", "long-labels", "text", "reader"]) {
      const { context, page, counts } = await setup(
        1440,
        kind === "long-labels",
        kind === "text"
          ? "text-layout"
          : kind === "reader"
            ? "reader-layout"
            : "none",
      );
      const cell = page.locator('[data-grid-row="0"][data-grid-column="0"]');
      await cell.click();
      if (kind === "reader") {
        await page
          .getByRole("heading", { name: "Read only", exact: true })
          .waitFor();
        assert.equal(
          await page
            .getByRole("button", { name: "Save changes", exact: true })
            .count(),
          0,
        );
        assert.equal(await page.locator(".cell-value-field").count(), 0);
        await page.getByText("Value details", { exact: true }).click();
        await page.getByText("Present numeric", { exact: true }).waitFor();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForFunction(
          () =>
            getComputedStyle(document.querySelector(".grid-panel")).display ===
            "none",
        );
        await page.screenshot({
          animations: "disabled",
          path: resolve(
            process.env.OPEN_EPM_GRID_SCREENSHOTS,
            "editor-reader-narrow.png",
          ),
          fullPage: true,
        });
        await page.getByRole("button", { name: "Back to grid" }).click();
        await cell.waitFor();
        assert.equal(
          await cell.evaluate((el) => el === document.activeElement),
          true,
        );
        assert.equal(counts().effectCalls, 0);
        report.observations.push({
          kind: "cell-editing-layout",
          variant: kind,
          readerActionsAndDetailsVerified: true,
          counts: counts(),
        });
        await context.close();
        continue;
      }
      const value = page.getByLabel("Value", { exact: true });
      await value.waitFor();
      await page.waitForFunction(
        () =>
          !document.querySelector(
            ".cell-value-field input,.cell-value-field textarea",
          )?.disabled,
      );
      const original = await value.inputValue();
      const draft =
        kind === "text"
          ? original + "\nPreserve this additional line."
          : "125.25000001";
      await value.fill(draft);
      const metrics = async () =>
        page.evaluate(() => {
          const bounds = (selector) => {
            const r = document.querySelector(selector).getBoundingClientRect();
            return {
              x: r.x,
              y: r.y,
              width: r.width,
              height: r.height,
              bottom: r.bottom,
              right: r.right,
            };
          };
          return {
            viewport: { width: innerWidth, height: innerHeight },
            editor: bounds(".writeback-drawer"),
            value: bounds(".cell-value-field"),
            save: bounds(".writeback-drawer .primary"),
            coordinateCount: document.querySelectorAll(".coordinate-list > div")
              .length,
            pageWidth: document.documentElement.scrollWidth,
            gridDisplay: getComputedStyle(document.querySelector(".grid-panel"))
              .display,
            focused:
              document.activeElement?.getAttribute("aria-label") ||
              document.activeElement?.textContent?.trim().slice(0, 70),
          };
        });
      const desktop = await metrics();
      assert.equal(desktop.coordinateCount, 8);
      assert.equal(desktop.pageWidth, 1440);
      if (kind !== "long-labels")
        assert(
          desktop.save.bottom <= viewportHeight,
          "Normal editor Save must fit the desktop viewport",
        );
      await page.screenshot({
        animations: "disabled",
        path: resolve(
          process.env.OPEN_EPM_GRID_SCREENSHOTS,
          `editor-${kind}-desktop.png`,
        ),
        fullPage: true,
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(
        () =>
          getComputedStyle(document.querySelector(".grid-panel")).display ===
          "none",
      );
      assert.equal(
        await value.inputValue(),
        draft,
        "Breakpoint change retains exact draft",
      );
      assert.equal(
        await value.evaluate((el) => el === document.activeElement),
        true,
        "The same field keeps focus after resizing",
      );
      const narrow = await metrics();
      assert.equal(narrow.pageWidth, 390);
      if (kind !== "long-labels")
        assert(
          narrow.save.bottom <= 844,
          "Normal editor Save must fit the narrow viewport",
        );
      await page.screenshot({
        animations: "disabled",
        path: resolve(
          process.env.OPEN_EPM_GRID_SCREENSHOTS,
          `editor-${kind}-narrow.png`,
        ),
        fullPage: true,
      });
      await page.getByRole("button", { name: "Back to grid" }).click();
      const prompt = page.getByRole("alertdialog");
      await prompt.waitFor();
      await prompt.getByRole("button").first().click();
      assert.equal(
        await value.inputValue(),
        draft,
        "Keep editing retains the draft",
      );
      await page.getByRole("button", { name: "Back to grid" }).click();
      await prompt.getByRole("button").last().click();
      await cell.waitFor();
      assert.equal(
        await cell.evaluate((el) => el === document.activeElement),
        true,
        "Return targets the original grid cell",
      );
      assert.equal(counts().effectCalls, 0);
      report.observations.push({
        kind: "cell-editing-layout",
        variant: kind,
        desktop,
        narrow,
        draftAndReturnVerified: true,
        counts: counts(),
      });
      await context.close();
    }
  }
  for (const width of canonicalLayoutOnly || mutationsOnly || cellLayoutOnly
    ? []
    : widths)
    for (const longLabels of [false, true])
      for (const flat of [false, true]) {
        const { context, page, counts } = await setup(
          width,
          longLabels,
          "none",
          flat,
        );
        for (const retired of ["KPI", "Chart", "Generic Facts"]) {
          assert.equal(
            await page
              .getByRole("button", { name: retired, exact: true })
              .count(),
            0,
            `${retired} must not be a Grid presentation`,
          );
        }
        assert.equal(
          await page
            .getByText("Aggregate large cube selection", { exact: true })
            .count(),
          0,
        );
        const item = {
          widthCssPixels: width,
          heightCssPixels: viewportHeight,
          longLabels,
          flat,
          cases: {},
        };
        report.inProgressCase = item;
        const first = page.locator('[data-grid-row="0"][data-grid-column="0"]');
        await first.focus();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        item.cases.afterArrows = await describe(page);
        assert.equal(item.cases.afterArrows.row, "1");
        assert.equal(item.cases.afterArrows.column, flat ? "0" : "2");
        assert.equal(item.cases.afterArrows.tabIndex, 0);
        item.cases.tabStops = await page
          .locator('.cell-button[tabindex="0"]')
          .evaluateAll((xs) =>
            xs.map((x) => ({
              row: x.dataset.gridRow,
              column: x.dataset.gridColumn,
            })),
          );
        item.cases.layout = await page.evaluate(() => {
          const b = document.activeElement,
            r = b.getBoundingClientRect(),
            s = b.closest(".react-grid-scroll"),
            g = s.getBoundingClientRect();
          const left = Math.max(r.left, g.left, 0),
            right = Math.min(r.right, g.right, innerWidth),
            top = Math.max(r.top, g.top, 0),
            bottom = Math.min(r.bottom, g.bottom, innerHeight);
          const hit =
            right > left && bottom > top
              ? document.elementFromPoint(
                  (left + right) / 2,
                  (top + bottom) / 2,
                )
              : null;
          return {
            viewport: innerWidth,
            pageScrollWidth: document.documentElement.scrollWidth,
            gridClientWidth: s.clientWidth,
            gridScrollWidth: s.scrollWidth,
            gridScrollLeft: s.scrollLeft,
            stickyHeaderWidth: b
              .closest("tr")
              .querySelector("th")
              .getBoundingClientRect().width,
            focusedCellRect: {
              left: r.left,
              right: r.right,
              top: r.top,
              bottom: r.bottom,
            },
            focusedCellHitVisible: Boolean(
              hit && (hit === b || b.contains(hit)),
            ),
            coveringElement: hit?.tagName,
            coveringText: hit?.textContent?.slice(0, 80),
          };
        });
        assert.equal(
          item.cases.layout.pageScrollWidth,
          width,
          "Page must not overflow",
        );
        assert.equal(
          item.cases.layout.focusedCellHitVisible,
          true,
          "Focused value must remain visible beside sticky labels",
        );
        assert.equal(item.cases.tabStops.length, 1);
        await page.keyboard.press("Tab");
        item.cases.afterTab = await describe(page);
        await page.keyboard.press("Shift+Tab");
        item.cases.afterReturnTab = await describe(page);
        assert.equal(
          item.cases.afterReturnTab.label,
          item.cases.afterArrows.label,
          "Grid re-entry retains coordinate",
        );
        if (!longLabels) {
          await page
            .getByRole("button", { name: "Refresh data", exact: true })
            .focus();
          await page.keyboard.press("Enter");
          await page
            .getByRole("button", { name: "Refresh data", exact: true })
            .waitFor();
          await page.waitForFunction(
            () =>
              !Array.from(document.querySelectorAll("button")).find(
                (b) => b.textContent === "Refresh data",
              )?.disabled,
          );
          item.cases.afterRefresh = await describe(page);
          assert.equal(item.cases.afterRefresh.label, "Refresh data");
          await page
            .getByRole("button", { name: "Next page", exact: true })
            .focus();
          await page.keyboard.press("Enter");
          await page
            .locator(".cell-button")
            .first()
            .getAttribute("aria-label")
            .then(async () => {
              await page.waitForFunction(() =>
                document
                  .querySelector(".cell-button")
                  ?.getAttribute("aria-label")
                  ?.includes("Next"),
              );
            });
          item.cases.afterPage = await describe(page);
          assert.equal(item.cases.afterPage.row, "1");
          assert.equal(item.cases.afterPage.column, flat ? "0" : "2");
          assert.ok(item.cases.afterPage.label.includes("Next"));
        }
        item.counts = counts();
        report.observations.push(item);
        delete report.inProgressCase;
        await context.close();
      }
  for (const width of canonicalLayoutOnly || cellLayoutOnly ? [] : widths)
    for (const mutation of ["conflict", "unknown"]) {
      const { context, page, counts } = await setup(width, false, mutation);
      const item = {
        widthCssPixels: width,
        heightCssPixels: viewportHeight,
        mutation,
        cases: {},
      };
      await page.locator('[data-grid-row="1"][data-grid-column="1"]').focus();
      await page.keyboard.press("Enter");
      await page
        .getByRole("heading", {
          name: "Cell details",
          exact: true,
        })
        .waitFor();
      item.cases.openInspector = await describe(page);
      await page.getByLabel("Value", { exact: true }).fill("5.00000001");

      await page
        .getByRole("button", { name: "Save changes", exact: true })
        .focus();
      await page.keyboard.press("Enter");
      if (mutation === "conflict")
        await page
          .getByText(
            /Reload the current value and review your edit before saving again/,
          )
          .waitFor();
      else await page.getByText(/Unable to confirm the save/).waitFor();
      item.cases.afterOutcome = await describe(page);
      if (mutation === "conflict") {
        assert.equal(item.cases.afterOutcome.role, "alert");
        assert.match(
          item.cases.afterOutcome.label,
          /The application or cell changed/,
        );
        await page.keyboard.press("Tab");
        item.cases.nextFocus = await describe(page);
        assert.equal(item.cases.nextFocus.label, "Reload cell");
        assert.equal(
          await page.getByLabel("Value", { exact: true }).inputValue(),
          "5.00000001",
        );
      } else {
        assert.equal(item.cases.afterOutcome.label, "Retry connection");
        await page.keyboard.press("Enter");
        await page
          .getByRole("button", {
            name: "Check original save status",
            exact: true,
          })
          .waitFor();
        item.cases.afterReconnect = await describe(page);
        assert.equal(
          await page
            .locator("[data-grid-focus-outcome]")
            .evaluate((el) => el === document.activeElement),
          true,
          "Restored current-owner recovery receives focus",
        );
        await page.keyboard.press("Tab");
        assert.equal(
          (await describe(page)).label,
          "Check original save status",
        );
        await page.keyboard.press("Enter");
        await page.getByText(/Changes submitted/).waitFor();
        item.cases.afterReconcile = await describe(page);
        assert.equal(
          await page
            .locator("[data-grid-focus-outcome]")
            .evaluate((el) => el === document.activeElement),
          true,
          "Confirmed reconciliation receives outcome focus",
        );
        await page.keyboard.press("Tab");
        assert.equal((await describe(page)).label, "Save details");
        assert.equal(counts().admissions, 1);
        assert.equal(counts().effectCalls, 1);
      }
      item.counts = counts();
      report.observations.push(item);
      delete report.inProgressCase;
      await context.close();
    }
  const value = (amount, unit = "amount") => ({
    present: amount !== null,
    value: amount,
    unit,
    origin: "input",
    currentness: "current",
    resultStateToken: null,
  });
  for (const width of canonicalLayoutOnly || mutationsOnly || cellLayoutOnly
    ? []
    : nativeZoom
      ? widths
      : [1280, 320])
    for (const scenario of [
      { name: "empty", values: [] },
      { name: "missing", values: [[value(null)]] },
      { name: "text", values: [[value("", "text")]] },
      {
        name: "paged",
        values: [[value("1.00000000")], [value("2.00000000")]],
        pageSize: 1,
      },
      { name: "read-failure", values: [], outcome: "failure" },
    ]) {
      const { context, page, counts, releaseRead, readPending } = await setup(
        width,
        false,
        "none",
        false,
        scenario,
      );
      const item = {
        kind: "lean-read-state",
        widthCssPixels: width,
        scenario: scenario.name,
      };
      report.inProgressCase = item;
      for (let attempt = 0; !readPending() && attempt < 300; attempt++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(readPending(), true, "Open must start one pending read");
      assert.equal(counts().gridReads, 1);
      assert.equal(
        await page.getByLabel("Loaded grid read", { exact: true }).count(),
        0,
      );
      await releaseRead(scenario.outcome);
      if (scenario.name === "read-failure") {
        await page
          .getByRole("alert")
          .filter({ hasText: "CUBE_VIEW_READ_BUDGET_EXCEEDED" })
          .waitFor();
        assert.equal(await page.locator(".cell-button").count(), 0);
      } else {
        await page.getByLabel("Loaded grid read", { exact: true }).waitFor();
        if (scenario.name === "empty") {
          assert.match(
            await page.getByLabel("Current empty result").innerText(),
            /requested view was read successfully/i,
          );
          assert.equal(await page.locator(".cell-button").count(), 0);
        } else if (scenario.name === "paged") {
          assert.equal(await page.locator(".cell-button").count(), 1);
          await page.getByRole("button", { name: "Next page" }).click();
          await page.getByText("2.00000000", { exact: true }).waitFor();
          assert.equal(counts().gridReads, 1);
        } else {
          assert.equal(await page.locator(".cell-button").count(), 1);
        }
      }
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
      );
      assert.equal(counts().effectCalls, 0);
      assert.equal(counts().admissions, 0);
      item.counts = counts();
      report.observations.push(item);
      delete report.inProgressCase;
      await context.close();
    }
  for (const width of pagingCheck ||
  columnsStudy ||
  densityOnly ||
  designReview ||
  mutationsOnly ||
  cellLayoutOnly ||
  contextLayoutOnly
    ? []
    : widths)
    for (const kind of ["calculated", "combined"]) {
      const rowAxes = [
        "Company",
        "Region",
        "Product",
        "Channel",
        "Measure",
        "Currency",
      ];
      const columnAxes = ["Year", "Month"];
      const filters = [
        "Version",
        "CostCenter",
        "ServiceClass",
        "Location",
        "PlanStage",
        "FiscalBasis",
      ];
      const definition = {
        format: "openepm-cube-view-v1",
        viewId: "complete-view",
        name: "Complete canonical view",
        selection: {
          format: "openepm-cube-selection-v1",
          metadataRevision: 2,
          dimensions: [...rowAxes, ...columnAxes, "Scenario", ...filters].map(
            (dimensionId) => ({
              dimensionId,
              include: {
                kind: "members",
                memberIds: [`${dimensionId}-member`],
              },
              exclude:
                dimensionId === "Region"
                  ? { kind: "member", memberId: "Region-excluded" }
                  : null,
            }),
          ),
        },
        layout: {
          rows: rowAxes,
          columns: columnAxes,
          pages: ["Scenario"],
          filters,
        },
        dataSource: { kind, resultKey: "forecast.result" },
        suppression: { missing: true, zero: true },
        pageSize: 37,
      };
      const expectedView = {
        ...structuredClone(definition),
        layout: {
          rows: [
            "Region",
            "Company",
            "Product",
            "Channel",
            "Scenario",
            "Measure",
          ],
          columns: ["Month", "Year"],
          pages: [],
          filters: [...filters, "Currency"],
        },
      };
      const probe = {
        definition,
        expectedView,
        values: [[value("125.00000000")]],
      };
      const { context, page, counts, releaseRead, readPending } = await setup(
        width,
        false,
        "none",
        false,
        probe,
      );
      const item = {
        kind: "canonical-reshape",
        source: kind,
        widthCssPixels: width,
        observations: {},
      };
      report.inProgressCase = item;
      const layout = page.getByLabel("Current grid layout", { exact: true });
      const snapshotStatus = page.getByLabel("Grid snapshot status", {
        exact: true,
      });
      const loadedRead = page.getByLabel("Loaded grid read", { exact: true });
      for (let attempt = 0; !readPending() && attempt < 300; attempt++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(readPending(), true, "Opening the view starts a data read");
      assert.equal(counts().gridReads, 1);
      await releaseRead();
      await loadedRead.waitFor();
      assert.deepEqual(await layout.locator("strong").allTextContents(), [
        `6 axes · ${rowAxes.join(" / ")}`,
        `2 axes · ${columnAxes.join(" / ")}`,
        "1 axis · Scenario",
        `6 axes · ${filters.join(" / ")}`,
      ]);
      assert.match(await snapshotStatus.innerText(), /^1 loaded cells/i);
      await page
        .getByRole("button", { name: "Edit layout", exact: true })
        .click();
      assert.match(
        await page
          .getByLabel("Pages, rows, columns and filters", { exact: true })
          .innerText(),
        /swapping its position/,
      );
      await page.getByLabel("Rows", { exact: true }).selectOption("Region");
      await page.getByLabel("Columns", { exact: true }).selectOption("Month");
      const currency = page.getByLabel("Currency axis location", {
        exact: true,
      });
      await currency.focus();
      await currency.selectOption("filters");
      assert.equal(
        await currency.evaluate((node) => document.activeElement === node),
        true,
      );
      await page
        .getByLabel("Scenario axis location", { exact: true })
        .selectOption("rows");
      await page
        .getByRole("button", {
          name: "Move Scenario earlier in Rows",
          exact: true,
        })
        .click();
      assert.deepEqual(await layout.locator("strong").allTextContents(), [
        `6 axes · ${expectedView.layout.rows.join(" / ")}`,
        "2 axes · Month / Year",
        "None",
        `7 axes · ${expectedView.layout.filters.join(" / ")}`,
      ]);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
      );
      await page
        .getByRole("button", { name: "Apply layout", exact: true })
        .click();
      for (let attempt = 0; !readPending() && attempt < 300; attempt++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(readPending(), true);
      assert.match(await snapshotStatus.innerText(), /^Reading grid/i);
      assert.match(
        await page.locator(".grid-status").innerText(),
        /^Reading grid/i,
      );
      assert.equal(await loadedRead.count(), 0);
      assert.equal(await page.locator(".cell-button").count(), 0);
      const configure = page.getByRole("button", {
        name: "Edit layout",
        exact: true,
      });
      await configure.focus();
      await releaseRead();
      const cell = page.locator(".cell-button").first();
      await cell.waitFor();
      assert.match(await snapshotStatus.innerText(), /^1 loaded cells/i);
      assert.equal(
        await loadedRead.innerText(),
        kind === "calculated"
          ? "Loaded: Stored calculated result"
          : "Loaded: Separate raw and calculated values",
      );
      assert.equal(
        await configure.evaluate((node) => document.activeElement === node),
        true,
      );
      await cell.click();
      await page
        .getByRole("button", { name: "Close cell details", exact: true })
        .click();
      assert.equal(
        await cell.evaluate((node) => document.activeElement === node),
        true,
      );
      await page
        .getByText("About source and read policy", { exact: true })
        .click();
      assert.match(
        await page
          .getByLabel("Configured grid source", { exact: true })
          .innerText(),
        new RegExp(kind),
      );
      await page
        .getByText("About source and read policy", { exact: true })
        .click();
      // A layout edit remains unpublished through cell navigation; the shell must
      // still disclose and guard it before sign-out, without creating any effect.
      await page.getByRole("button", { name: "Account", exact: true }).click();
      await page.getByRole("button", { name: "Sign out", exact: true }).click();
      await page
        .getByRole("alertdialog", { name: "Discard unsaved changes?" })
        .waitFor();
      await page
        .getByRole("button", { name: "Keep editing", exact: true })
        .click();
      item.observations = {
        exactCanonicalRead: true,
        sourceSelectionExclusionSuppressionPageSizePreserved: true,
        crossRoleMoveAndReorder: true,
        moveRetainsFocus: true,
        inspectorReturnsFocusAndDraft: true,
        unsavedLayoutStillGuarded: true,
        documentReflow: true,
        configuredAxes: { rows: 6, columns: 2, fixed: 7 },
        pendingSnapshotEmpty: true,
        readCompletionRetainsFocus: true,
        snapshotRevision: 2,
      };
      probe.denyInspection = true;
      await cell.focus();
      await page.keyboard.press("Enter");
      await page
        .getByRole("alert")
        .filter({
          hasText: "Current access to this cell could not be confirmed.",
        })
        .waitFor();
      assert.equal(await page.locator(".cell-button").count(), 0);
      assert.equal(await loadedRead.count(), 0);
      assert.equal(await page.getByLabel("Cell details").count(), 0);
      assert.equal(
        await page.getByLabel("Calculated result provenance").count(),
        0,
      );
      assert.doesNotMatch(
        await page.locator("main").innerText(),
        /125\.00000000/,
      );
      assert.match(await snapshotStatus.innerText(), /read|configure/i);
      item.observations.deniedInspectorWithdrawsExactSnapshot = true;
      item.counts = counts();
      assert.deepEqual(item.counts, {
        gridReads: 2,
        effectCalls: 0,
        admissions: 0,
      });
      report.observations.push(item);
      delete report.inProgressCase;
      await context.close();
    }
  if (pagingCheck)
    await reviewGridPagination({
      setup,
      report,
      directory: process.env.OPEN_EPM_GRID_SCREENSHOTS,
      browser,
      nativeZoom,
    });
  if (columnsStudy)
    await reviewGridColumns({
      setup,
      report,
      directory: process.env.OPEN_EPM_GRID_SCREENSHOTS,
      browser,
      nativeZoom,
      implemented: columnsCheck,
    });
  if (designReview) {
    const accounts = reviewMembers
      .filter((row) => row.status === "Active")
      .slice(1, 25);
    const periods = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    const fixed = {
      Entity: "EMEA",
      Year: "FY2027",
      View: "Periodic",
      Value: "Local",
      Scenario: "Forecast",
      DataType: "Input",
    };
    const coordinates = accounts.flatMap((account) =>
      periods.map((period) => ({
        ...fixed,
        Account: account.member_id,
        Period: period,
      })),
    );
    const definition = {
      format: "openepm-cube-view-v1",
      viewId: "operating-forecast",
      name: "Operating forecast · EMEA",
      selection: {
        format: "openepm-cube-selection-v1",
        metadataRevision: 2,
        dimensions: [
          {
            dimensionId: "Account",
            include: {
              kind: "members",
              memberIds: accounts.map((row) => row.member_id),
            },
            exclude: null,
          },
          {
            dimensionId: "Period",
            include: { kind: "members", memberIds: periods },
            exclude: null,
          },
          ...Object.entries(fixed).map(([dimensionId, memberId]) => ({
            dimensionId,
            include: { kind: "member", memberId },
            exclude: null,
          })),
        ],
      },
      layout: {
        rows: ["Account"],
        columns: ["Period"],
        pages: ["Scenario"],
        filters: ["Entity", "Year", "View", "Value", "DataType"],
      },
      dataSource: { kind: "raw", resultKey: null },
      suppression: { missing: false, zero: false },
      pageSize: 500,
    };
    const labels = {
      ...Object.fromEntries(accounts.map((row) => [row.member_id, row.name])),
      EMEA: "Europe, Middle East and Africa",
      Local: "Local currency",
      FY2027: "FY 2027",
    };
    const values = coordinates.map((_, i) => [
      value(
        i % 29 === 0
          ? null
          : (
              (i % 19 === 0 ? -1 : 1) *
              (21845 + Math.floor(i / 12) * 832.75 + (i % 12) * 432.125)
            ).toFixed(8),
      ),
    ]);
    report.designReview = {
      method:
        "Actual App/Analyze with synthetic eight-dimension forecast, 24 accounts and 12 months. Reader and creator are explicit capability fixtures; no business effects or participant observations.",
      coordinates: coordinates.length,
      fixtureSha256: createHash("sha256")
        .update(JSON.stringify({ definition, coordinates, labels, values }))
        .digest("hex"),
    };
    for (const persona of ["reader", "creator"]) {
      const { context, page, counts, releaseRead } = await setup(
        1366,
        false,
        "none",
        false,
        {
          definition,
          coordinates,
          rowIds: accounts.map((row) => row.member_id),
          columnIds: periods,
          labels,
          values,
          persona,
          deferOpen: true,
          policySequence:
            automaticContext || controlsCheck
              ? ["own", "stored", "own"]
              : undefined,
        },
      );
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.waitForLoadState("networkidle");
      await page.screenshot({
        animations: "disabled",
        path: resolve(
          process.env.OPEN_EPM_GRID_SCREENSHOTS,
          `grid-${persona}-entry.png`,
        ),
      });
      await page
        .getByRole("button", { name: "Open view", exact: true })
        .click();
      await page
        .getByLabel("Grid snapshot status", { exact: true })
        .getByText("Reading grid…", { exact: true })
        .waitFor();
      await releaseRead();
      await page.getByLabel("Loaded grid read", { exact: true }).waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
      const measure = () =>
        page.locator(".analyze-page").evaluate((root) => {
          const table = root.querySelector(".analytical-grid-scroll table");
          return {
            tableTop: table.getBoundingClientRect().top,
            tableRows: table.querySelectorAll("tbody tr").length,
            visibleRows: [...table.querySelectorAll("tbody tr")].filter(
              (row) => {
                const r = row.getBoundingClientRect();
                const clip = table.parentElement.getBoundingClientRect();
                return (
                  r.top >= Math.max(0, clip.top) &&
                  r.bottom <= Math.min(innerHeight, clip.bottom)
                );
              },
            ).length,
            viewport: { width: innerWidth, height: innerHeight },
            documentWidth: document.documentElement.scrollWidth,
            visibleColumns: [...table.querySelectorAll("thead th")].filter(
              (cell) => {
                const r = cell.getBoundingClientRect();
                const clip = table.parentElement.getBoundingClientRect();
                return (
                  r.left >= Math.max(0, clip.left) &&
                  r.right <= Math.min(innerWidth, clip.right)
                );
              },
            ).length,
            regions: Object.fromEntries(
              [
                ".data-workspace-header",
                ".saved-grid-browser",
                ".layout-summary",
                ".grid-read-context",
                ".pov-bar",
                ".grid-toolbar",
              ].map((selector) => {
                const element = root.querySelector(selector),
                  r = element?.getBoundingClientRect();
                return [selector, r ? { top: r.top, height: r.height } : null];
              }),
            ),
            loaded: root.querySelector('[aria-label="Loaded grid read"]')
              .textContent,
          };
        });
      const metrics = await measure();
      assert.equal(metrics.documentWidth, 1366);
      assert.equal(counts().effectCalls, 0);
      report.observations.push({
        kind: "populated-design-review",
        persona,
        metrics,
        counts: counts(),
      });
      await page.screenshot({
        animations: "disabled",
        path: resolve(
          process.env.OPEN_EPM_GRID_SCREENSHOTS,
          `grid-${persona}-opened.png`,
        ),
      });
      if (controlsStudy) {
        await reviewGridControls({
          page,
          persona,
          counts,
          releaseRead,
          report,
          directory: process.env.OPEN_EPM_GRID_SCREENSHOTS,
          implemented: controlsCheck,
        });
        await context.close();
        continue;
      }
      if (scopeStudy) {
        await reviewGridScope({
          page,
          persona,
          counts,
          report,
          directory: process.env.OPEN_EPM_GRID_SCREENSHOTS,
          implemented: scopeCheck,
        });
        await context.close();
        continue;
      }
      if (
        !compositionStudy &&
        (await page.getByRole("button", { name: "Codes", exact: true }).count())
      ) {
        const cells = await page
          .locator(".react-cube-grid tbody td")
          .allTextContents();
        assert.equal(
          await page.locator(".react-cube-grid tbody th").first().innerText(),
          accounts[0].name,
        );
        assert.equal(
          await page.locator(".react-cube-grid tbody th").nth(2).innerText(),
          accounts[2].name,
        );
        const readsBeforeLabels = counts();
        await page.getByRole("button", { name: "Codes", exact: true }).click();
        assert.equal(
          await page.locator(".react-cube-grid tbody th").first().innerText(),
          accounts[0].member_id,
        );
        assert.deepEqual(
          await page.locator(".react-cube-grid tbody td").allTextContents(),
          cells,
        );
        assert.deepEqual(counts(), readsBeforeLabels);
        report.observations.push({
          kind: "label-presentation-only",
          persona,
          metrics: await measure(),
          exactValuesUnchanged: true,
          additionalReads: 0,
        });
        await page.screenshot({
          animations: "disabled",
          path: resolve(
            process.env.OPEN_EPM_GRID_SCREENSHOTS,
            `grid-${persona}-codes.png`,
          ),
        });
        await page.getByRole("button", { name: "Names", exact: true }).click();
        await page.getByRole("button", { name: "Views", exact: true }).click();
        await page
          .getByRole("button", { name: "Open view", exact: true })
          .waitFor();
        await page.getByRole("button", { name: "Views", exact: true }).click();
        assert.deepEqual(counts(), readsBeforeLabels);
      }
      if (automaticContext) {
        await page.locator(".grid-value-settings > summary").click();
        for (const [offset, semantics] of ["stored", "own"].entries()) {
          await page
            .getByRole("combobox", { name: "Values to show", exact: true })
            .selectOption(semantics);
          await page
            .getByLabel("Grid snapshot status", { exact: true })
            .getByText("Reading grid…", { exact: true })
            .waitFor();
          await releaseRead();
          assert.equal(counts().gridReads, offset + 2);
          await page.getByLabel("Loaded grid read", { exact: true }).waitFor();
          assert.match(
            await page
              .getByLabel("Loaded grid read", { exact: true })
              .innerText(),
            semantics === "own" ? /Own input/ : /Stored raw/,
          );
        }
        assert.deepEqual(counts(), {
          gridReads: 3,
          effectCalls: 0,
          admissions: 0,
        });
        report.observations.push({
          kind: "automatic-policy-read",
          persona,
          policySequence: ["own", "stored", "own"],
          manualRefreshClicks: 0,
          canonicalViewUnchanged: true,
          counts: counts(),
        });
      }
      if (compositionStudy) {
        await prepareGridStudy(page);
        await page.addStyleTag({ content: gridStudyCommonCss });
        report.compositionStudy = {
          source: await readFile(
            new URL(
              "../../tests/ui_ux_grid_composition_study.mjs",
              import.meta.url,
            ),
            "utf8",
          ),
          applicability:
            "Layout comparison with the same exact loaded slice. No prototype controls are exercised and no human usability outcome is claimed.",
        };
        for (const alternative of gridCompositionAlternatives) {
          const style = await page.addStyleTag({ content: alternative.css });
          report.observations.push({
            kind: "grid-composition",
            persona,
            alternative: alternative.id,
            hypothesis: alternative.hypothesis,
            objection: alternative.objection,
            metrics: await measure(),
          });
          await page.screenshot({
            animations: "disabled",
            path: resolve(
              process.env.OPEN_EPM_GRID_SCREENSHOTS,
              `grid-${persona}-${alternative.id}.png`,
            ),
          });
          await style.evaluate((element) => element.remove());
        }
      }
      await context.close();
    }
  }
  assert.deepEqual(
    await manifest(),
    before,
    "Product source changed during probe",
  );
  if (compiled)
    assert.deepEqual(
      await artifactManifest(),
      artifactBefore,
      "Compiled artifact changed during probe",
    );
  assert.deepEqual(report.unknownApi, []);
  assert.deepEqual(report.pageErrors, []);
  if (densityOnly)
    for (const width of widths)
      for (const longLabels of [false, true]) {
        const axes = [
          "Account",
          "Entity",
          "Year",
          "Period",
          "View",
          "Value",
          "Scenario",
          "DataType",
        ];
        const definition = {
          format: "openepm-cube-view-v1",
          viewId: "operating",
          name: "Operating forecast",
          selection: {
            format: "openepm-cube-selection-v1",
            metadataRevision: 2,
            dimensions: axes.map((dimensionId) => ({
              dimensionId,
              include: {
                kind: "members",
                memberIds: [
                  longLabels
                    ? `${dimensionId}-` + "Long_business_member_name_".repeat(5)
                    : `${dimensionId}-member`,
                ],
              },
              exclude: null,
            })),
          },
          layout: {
            rows: ["Account"],
            columns: ["Period"],
            pages: ["Scenario"],
            filters: ["Entity", "Year", "View", "Value", "DataType"],
          },
          dataSource: { kind: "combined", resultKey: "forecast.result" },
          suppression: { missing: false, zero: false },
          pageSize: 100,
        };
        const { context, page, counts, releaseRead } = await setup(
          width,
          false,
          "none",
          false,
          { definition, values: [[value("12.50000000")]] },
        );
        const height = width === 1280 ? 800 : 900;
        await page.setViewportSize({ width, height });
        await page
          .getByLabel("Grid snapshot status", { exact: true })
          .getByText("Reading grid…", { exact: true })
          .waitFor();
        await releaseRead();
        await page.getByLabel("Loaded grid read", { exact: true }).waitFor();
        await page.evaluate(() => window.scrollTo(0, 0));
        const metrics = await page.locator(".analyze-page").evaluate((root) => {
          const table = root.querySelector(".analytical-grid-scroll table"),
            cell = table.querySelector("tbody td"),
            scope = root.querySelector(".pov-bar");
          return {
            tableTop: table.getBoundingClientRect().top,
            firstCellBottom: cell.getBoundingClientRect().bottom,
            scopeTop: scope.getBoundingClientRect().top,
            controls: Object.fromEntries(
              [
                ".saved-grid-browser .shared-grid-row > label",
                '[aria-label="Grid value semantics"] > label',
                ".grid-toolbar",
              ].map((selector) => {
                const element = root.querySelector(selector),
                  css = getComputedStyle(element);
                return [
                  selector,
                  {
                    display: css.display,
                    direction: css.flexDirection,
                    height: element.getBoundingClientRect().height,
                    minHeight: css.minHeight,
                    padding: css.padding,
                    boxSizing: css.boxSizing,
                  },
                ];
              }),
            ),
            documentWidth: document.documentElement.scrollWidth,
            viewportWidth: innerWidth,
            viewportHeight: innerHeight,
            layoutExpanded: root
              .querySelector('[aria-controls="grid-layout-drawer"]')
              .getAttribute("aria-expanded"),
            source: root.querySelector('[aria-label="Loaded grid read"]')
              .textContent,
          };
        });
        assert.equal(metrics.layoutExpanded, "false");
        assert.equal(metrics.documentWidth, width);
        assert(
          metrics.firstCellBottom < height,
          "Resting eight-dimension view must show its first row without page scrolling",
        );
        assert.equal(counts().effectCalls, 0);
        report.observations.push({
          kind: "eight-foundation-dimension-density",
          longLabels,
          width,
          height,
          metrics,
          counts: counts(),
        });
        if (process.env.OPEN_EPM_GRID_SCREENSHOTS)
          await page.screenshot({
            animations: "disabled",
            path: resolve(
              process.env.OPEN_EPM_GRID_SCREENSHOTS,
              `grid-resting-${width}${longLabels ? "-long-labels" : ""}.png`,
            ),
          });
        await context.close();
      }
  assert.deepEqual(
    await manifest(),
    before,
    "Product source changed during probe",
  );
  assert.deepEqual(report.unknownApi, []);
  assert.deepEqual(report.pageErrors, []);
  report.completed = true;
} catch (e) {
  report.completed = false;
  report.error = e.message;
  report.body = await browser
    ?.contexts()
    .at(-1)
    ?.pages()
    .at(-1)
    ?.locator("body")
    .innerText();
  throw e;
} finally {
  await browser?.close();
  await server.close();
  await rm(scratch, { recursive: true, force: true });
  report.cleanup = {
    browserClosed: true,
    serverClosed: true,
    temporaryCacheRemoved: true,
    sharedBackendUsed: false,
  };
  report.harnessSource = await readFile(new URL(import.meta.url), "utf8");
  await writeFile(
    process.env.OPEN_EPM_GRID_REPORT || "/tmp/openepm-ip13-grid-after.json",
    JSON.stringify(report, null, 2) + "\n",
  );
}
console.log(
  JSON.stringify(
    {
      completed: report.completed,
      caseCount: report.observations.length,
      pageErrors: report.pageErrors,
      unknownApi: report.unknownApi,
      cleanup: report.cleanup,
    },
    null,
    2,
  ),
);
