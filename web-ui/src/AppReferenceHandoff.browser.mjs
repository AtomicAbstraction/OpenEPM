// Rendered integration of the real App, Analyze and Monitor. Every API response
// is an in-memory fixture; no product backend, database or shared identity is used.
// Run: node web-ui/src/AppReferenceHandoff.browser.mjs [result.json]
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";

const viewportReview = process.argv.includes("--model-viewport");
const directoryControlsReview = process.argv.includes("--dimension-controls");
const scaleReview =
  process.argv.includes("--model-scale") ||
  viewportReview ||
  directoryControlsReview;
const modelScale = scaleReview
  ? await import(
      directoryControlsReview
        ? "../../tests/ui_ux_dimension_controls_study.mjs"
        : "../../tests/ui_ux_model_scale_study.mjs"
    )
  : null;
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
let playwrightModule = process.env.OPEN_EPM_PLAYWRIGHT_MODULE;
if (!playwrightModule) {
  try {
    playwrightModule = require.resolve("playwright");
  } catch {
    playwrightModule = resolve(
      execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim(),
      "playwright",
    );
  }
}
const { chromium } = require(playwrightModule);
const { createServer } = await import(
  resolve(webRoot, "node_modules/vite/dist/node/index.js")
);
const sources = [
  "src/App.tsx",
  "src/ViewActions.tsx",
  "src/view-actions.css",
  "src/UiIcon.tsx",
  "src/AppReferenceHandoff.browser.mjs",
  ...(scaleReview ? ["../tests/ui_ux_model_scale_study.mjs"] : []),
  ...(directoryControlsReview
    ? ["../tests/ui_ux_dimension_controls_study.mjs"]
    : []),
  "src/Analyze.tsx",
  "src/Breadcrumbs.tsx",
  "src/CapabilityArea.tsx",
  "src/GenericWorkflow.tsx",
  "src/MetadataWorkspace.tsx",
  ...((viewportReview || directoryControlsReview) &&
  !process.env.OPEN_EPM_UX_DIST
    ? ["src/metadata-viewport.ts"]
    : []),
  ...(scaleReview
    ? [
        "src/MetadataHierarchyTree.tsx",
        "src/MetadataRelationships.tsx",
        "src/MetadataMemberGrid.tsx",
        "src/metadata-view-memory.ts",
        "src/view-memory.tsx",
      ]
    : []),
  "src/Monitor.tsx",
  "src/activity-workspace.css",
  "src/task-list.ts",
  "src/MyWork.tsx",
  "src/PythonProgramRun.tsx",
  "src/api.ts",
  "src/metadata-navigation.ts",
  "src/reference-handoff.ts",
  "src/workflow-destination.ts",
  "src/workflow-view.ts",
  "src/styles.css",
  "src/data-workspaces.css",
  "src/focused-workspaces.css",
  "src/metadata-workspace.css",
  "package-lock.json",
  "vite.config.ts",
];
async function sourceHashes() {
  return Object.fromEntries(
    await Promise.all(
      sources.map(async (name) => [
        name,
        createHash("sha256")
          .update(await readFile(resolve(webRoot, name)))
          .digest("hex"),
      ]),
    ),
  );
}
const cacheDir = await mkdtemp(resolve(tmpdir(), "openepm-reference-handoff-"));
await mkdir(resolve(cacheDir, "node_modules"));
const configFile = resolve(cacheDir, "qualification.vite.config.mjs");
await writeFile(
  configFile,
  `import original from ${JSON.stringify(resolve(webRoot, "vite.config.ts"))};\nexport default original;\n`,
);
const dist =
  process.env.OPEN_EPM_UX_DIST && resolve(process.env.OPEN_EPM_UX_DIST);
const compiled = Boolean(dist);
const staticServer = compiled
  ? createHttpServer(async (req, res) => {
      try {
        const path = new URL(req.url, "http://fixture.local").pathname;
        const file =
          path === "/"
            ? resolve(dist, "index.html")
            : resolve(dist, path.replace(/^\/ui\//, ""));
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
      root: webRoot,
      cacheDir,
      configFile,
      server: { host: "127.0.0.1", port: 0 },
      clearScreen: false,
      logLevel: "error",
    });
async function compiledFileManifest() {
  const files = {};
  async function walk(directory, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (entry.isDirectory())
        await walk(resolve(directory, entry.name), name + "/");
      else
        files[name] = createHash("sha256")
          .update(await readFile(resolve(directory, entry.name)))
          .digest("hex");
    }
  }
  await walk(dist);
  return Object.fromEntries(
    Object.entries(files).sort(([a], [b]) => a.localeCompare(b)),
  );
}
const application = {
  workspaceId: "fixture",
  applicationId: "handoff",
  name: "Handoff fixture",
  status: "Active",
  kind: "blank",
};
const createLocation = process.argv.includes("--saved-view-create-location");
const saveLocation = process.argv.includes("--saved-view-save-location");
let grid = {
  gridId: "capacity_by_team",
  name: "Capacity by team",
  stateToken: "c".repeat(64),
  canonicalDigest: "d".repeat(64),
  metadataRevision: 11,
  definition: {
    format: "openepm-cube-view-v1",
    viewId: "capacity_by_team",
    name: "Capacity by team",
    selection: {
      format: "openepm-cube-selection-v1",
      metadataRevision: 11,
      dimensions: ["Account", "Period"].map((dimensionId) => ({
        dimensionId,
        include: { kind: "members", memberIds: [`${dimensionId}-member`] },
        exclude: null,
      })),
    },
    layout: { rows: ["Account"], columns: ["Period"], pages: [], filters: [] },
    dataSource: { kind: "raw", resultKey: null },
    suppression: { missing: false, zero: false },
    pageSize: 100,
  },
};
const fixtureViews = new Map([[grid.gridId, grid]]);
let admissionCount = 0;
const monitorTask = {
  taskId: "a:" + "2".repeat(32),
  sequence: 1,
  function: "Review the period close",
  sourceFamily: "Job",
  sourceId: "2".repeat(32),
  status: "Succeeded",
  progressState: "succeeded",
  interruptible: false,
  rerunSupported: false,
  events: [],
};
const workflowOrigin = {
  kind: "workflowActivity",
  occurrenceId: "b".repeat(32),
  activityId: "review",
};
const originActivity = {
  activityId: workflowOrigin.activityId,
  name: "Review the original period close",
  kind: "Review",
  dependsOn: [],
  returnTo: null,
  destination: {
    kind: "CubeView",
    viewId: grid.gridId,
    digest: grid.canonicalDigest,
  },
  evidenceContract: {
    kind: "ManualAttestation",
    statement: "Reviewed the period close",
  },
};
const readyWork = {
  ...workflowOrigin,
  ...originActivity,
  flowId: "period-close",
  flowStateToken: "a".repeat(64),
  definitionDigest: "b".repeat(64),
  occurrenceStateToken: "c".repeat(64),
  activityStateToken: "d".repeat(64),
  assignmentResolution: { assignmentId: "reviewer", kind: "Review" },
};
const catalog = {
  ...(scaleReview ? { metadataReadContext: "a".repeat(64) } : {}),
  applicationAccess: {
    role: "Administrator",
    issuer: "fixture",
    workspaceAdministrator: false,
  },
  enabledCapabilities: [],
  functions: {
    ...(modelScale?.modelScaleFunctions || {}),
    "metadata.dimension.list": {},
    "metadata.member.list": {},
    "grid.definition.read": {},
    "grid.definition.list": {},
    ...(process.argv.includes("--saved-view-location") ||
    saveLocation ||
    createLocation
      ? { "grid.definition.save": {} }
      : {}),
    "application.workflow.worklist": {},
    "application.workflow.occurrence.read": {},
    "application.workflow.read": {},
    "facts.cube.resolved.read": {
      canonicalViewRead: "openepm-cube-view-read-v1",
    },
  },
  revisions: { metadata: 11, data: 1, policy: 1, security: 1, commit: 11 },
};
const handoff = {
  format: "openepm.reference-handoff/v1",
  scope: { workspaceId: "fixture", applicationId: "handoff" },
  origin: { kind: "task", taskId: "a:" + "1".repeat(32) },
  target: { kind: "savedView", viewId: grid.gridId },
  returnTo: { kind: "task", taskId: "a:" + "1".repeat(32) },
  observed: { viewDigest: grid.canonicalDigest },
  pendingOperation: null,
  analyticalRead: { semantics: "stored" },
};
const legacyId = "legacy-ordered-fixture";
const legacyReference = {
  ...handoff,
  target: {
    kind: "definition",
    artifactKind: "ApplicationSequence",
    artifactId: legacyId,
  },
  returnTo: workflowOrigin,
  observed: { stateToken: "a".repeat(64), definitionDigest: "b".repeat(64) },
  analyticalRead: undefined,
};
const unavailableSequenceOwner = {
  availability: {
    version: 1,
    kind: "current-definition-owner",
    ownerFunction: "rules.numeric_sequence.template",
    status: "unsupported",
    code: "ORDERED_RULE_CURRENT_OWNER_UNSUPPORTED",
  },
};
const sourceProgram = {
  programId: "general-plan",
  stateToken: "b".repeat(64),
  sourceToken: "c".repeat(64),
  status: "Active",
  entryPoint: "build",
  environmentId: "approved",
  environmentStateToken: "d".repeat(64),
  sourceDigest: "a".repeat(64),
  declaredOutput: null,
};
const hash = (value) =>
  `#/reference?${new URLSearchParams({ handoff: JSON.stringify(value) })}`;
const report = {
  method: `Chromium real App/Analyze/Monitor over ${compiled ? "exact compiled UI" : "current Vite source"}; all API calls intercepted with isolated read fixtures`,
  compiledFilesBefore: compiled ? await compiledFileManifest() : null,
  apiRequests: [],
  pageErrors: [],
  unknownApi: [],
  mutations: 0,
  cases: [],
  taskNavigation: [],
  workspaceNavigation: [],
  sourceBefore: await sourceHashes(),
};
const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
let browser;
let holdTaskRead;
let holdTaskList;
let holdPythonSourceRead;
let exposeAssignedWork = false;
let exposeWorkspaceRoutes = false;
let exposeAuthorityRead = true;
let exposePartialManagement = false;
try {
  await server.listen();
  const base = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await chromium.launch({ headless: true });
  report.browserVersion = browser.version();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 908 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => report.pageErrors.push(error.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const body = route.request().postDataJSON();
    const path = url.pathname;
    report.apiRequests.push({ path, body });
    if (
      (saveLocation || createLocation) &&
      path === "/api/operation-admission"
    ) {
      assert.equal(body.program.function, "grid.definition.save");
      return route.fulfill(
        json({
          operationId: `oa1_zz_${(++admissionCount).toString(16).padStart(32, "0")}_${"A".repeat(43)}`,
          expiresAt: Math.floor(Date.now() / 1000) + 900,
          intentDigest: "a".repeat(64),
        }),
      );
    }
    if ((saveLocation || createLocation) && path === "/api/metadata-action") {
      assert.equal(body.program.function, "grid.definition.save");
      assert.equal(
        body.program.arguments.expectedStateToken,
        fixtureViews.get(body.program.arguments.gridId)?.stateToken,
      );
      const definition = body.program.arguments.definition;
      grid = {
        ...grid,
        gridId: definition.viewId,
        definition,
        name: definition.name,
        stateToken: admissionCount.toString(16).padStart(64, "0"),
        canonicalDigest: (admissionCount + 5).toString(16).padStart(64, "0"),
      };
      fixtureViews.set(grid.gridId, grid);
      report.fixtureSaveEffects = (report.fixtureSaveEffects || 0) + 1;
      return route.fulfill(json({ result: grid }));
    }
    if (path === "/api/applications")
      return route.fulfill(
        json({ applications: [application], nextAfter: null }),
      );
    if (path === "/api/session-identity")
      return route.fulfill(
        json({
          issuer: "fixture",
          subject: "receiver",
          identityBinding: "a".repeat(64),
          displayIdentity: "Fixture receiver",
        }),
      );
    if (path === "/api/runtime")
      return route.fulfill(
        json({
          readOnlyReview: true,
          build: { sourceCommit: "a".repeat(40), packagedSchema: 1 },
        }),
      );
    if (path === "/api/platform/browser/catalog")
      return route.fulfill(json({ languageVersion: 2, functions: {} }));
    if (path === "/api/catalog")
      return route.fulfill(
        json(
          exposeWorkspaceRoutes
            ? {
                ...catalog,
                functions: {
                  ...catalog.functions,
                  "rules.numeric_sequence.list": unavailableSequenceOwner,
                  "rules.numeric_sequence.read": unavailableSequenceOwner,
                  "application.rule.list": {},
                  "application.rule.read": {},
                  "python.program.list": {},
                  "python.program.read": {},
                  "python.program.build": {},
                  "python.program.run": {},
                  "execution.delegation.list": {},
                  ...(exposeAuthorityRead
                    ? { "execution.delegation.read": {} }
                    : {}),
                  ...(exposePartialManagement
                    ? {
                        "python.schedule.list": {},
                        "security.application.subject.list": {},
                        "security.identity.current.read": {},
                      }
                    : {}),
                },
              }
            : catalog,
        ),
      );
    if (path === "/api/python-program") {
      const { function: fn, arguments: args } = body.program;
      if (fn === "python.program.list")
        return route.fulfill(
          json({
            result: { programs: [sourceProgram], nextAfterProgramId: null },
          }),
        );
      if (fn === "python.program.read") {
        assert.equal(args.programId, sourceProgram.programId);
        const held = holdPythonSourceRead;
        holdPythonSourceRead = undefined;
        if (held) await held;
        return route.fulfill(
          json({
            result: {
              ...sourceProgram,
              defined: true,
              sourceText:
                "def build(context, parameters):\n    return Program()",
              parameterSchema: { type: "object" },
            },
          }),
        );
      }
    }
    if (
      path === "/api/execution-delegation" &&
      body.program.function === "execution.delegation.list"
    ) {
      assert(exposeAuthorityRead);
      return route.fulfill(
        json({ result: { delegations: [], nextAfterDelegationId: null } }),
      );
    }
    if (path === "/api/tasks") {
      const held = holdTaskList;
      holdTaskList = undefined;
      const result = held
        ? await held
        : { tasks: [monitorTask], nextSequence: 1, hasMore: false };
      return route.fulfill(json(result));
    }
    if (path === "/api/task") {
      if (body?.taskId !== monitorTask.taskId)
        return route.fulfill(json({ error: "TASK_UNAVAILABLE" }, 403));
      const held = holdTaskRead;
      holdTaskRead = undefined;
      if (held) await held;
      return route.fulfill(json(monitorTask));
    }
    if (scaleReview && ["/api/read", "/api/security"].includes(path)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: await modelScale.modelScaleResponse(body),
      });
    }
    if (path === "/api/read") {
      assert.equal(body.workspaceId, "fixture");
      assert.equal(body.applicationId, "handoff");
      const fn = body.program.function;
      if (fn === "application.rule.list")
        return route.fulfill(
          json({
            result: {
              rows: [],
              hasMore: false,
              nextAfterRuleId: null,
              metadataRevision: 11,
              policyRevision: 1,
            },
          }),
        );
      if (fn === "metadata.dimension.list")
        return route.fulfill(
          json({
            result: {
              rows: [
                ...["Account", "Period"].map((id) => ({
                  dimension_id: id,
                  name:
                    id === "Account" && exposeWorkspaceRoutes
                      ? "Planning accounts"
                      : id,
                  model_role: id,
                  status: "Active",
                })),
                ...(exposeWorkspaceRoutes
                  ? [
                      {
                        dimension_id: "Archive",
                        name: "Retired years",
                        model_role: "Standard",
                        status: "Inactive",
                      },
                    ]
                  : []),
              ],
              nextAfterDimensionId: null,
              metadataRevision: 11,
            },
          }),
        );
      if (fn === "metadata.member.list")
        return route.fulfill(
          json({
            result: {
              rows: [
                {
                  member_id: `${body.program.arguments.dimension}-member`,
                  name: "Fixture member",
                  status: "Active",
                },
              ],
              nextAfterMemberId: null,
              metadataRevision: 11,
            },
          }),
        );
      if (fn === "grid.definition.read") {
        grid = fixtureViews.get(body.program.arguments.gridId);
        assert.ok(grid);
        return route.fulfill(json({ result: grid }));
      }
      if (fn === "facts.cube.resolved.read") {
        assert.deepEqual(body.program.arguments.view, grid.definition);
        const readPolicy = body.program.arguments.readPolicy;
        assert.ok(["own", "stored"].includes(readPolicy.semantics));
        return route.fulfill(
          json({
            result: {
              format: "openepm-cube-view-read-v1",
              dataSource: grid.definition.dataSource,
              readPolicy,
              complete: true,
              snapshot: { commitRevision: 11 },
              presentation: { pageSize: grid.definition.pageSize, rowCount: 1 },
              rows: [
                {
                  members: {
                    Account: "Account-member",
                    Period: "Period-member",
                  },
                  values: {
                    raw: [
                      {
                        present: true,
                        value: "12.50",
                        unit: "number",
                        origin: "input",
                        currentness: "current",
                        resultStateToken: null,
                      },
                    ],
                  },
                },
              ],
            },
          }),
        );
      }
      if (fn === "grid.definition.list")
        return route.fulfill(
          json({
            result: {
              grids: [...fixtureViews.values()],
              nextAfterGridId: null,
              collectionToken: "b".repeat(64),
            },
          }),
        );
      if (fn === "application.workflow.worklist") {
        const items = exposeAssignedWork
          ? body.program.arguments.occurrenceId
            ? [readyWork]
            : Array.from({ length: 50 }, (_, i) => ({
                ...readyWork,
                occurrenceId: (i + 1).toString(16).padStart(32, "0"),
                name: `Routine activity ${i + 1}`,
              })).concat(readyWork)
          : [];
        return route.fulfill(json({ result: { items, nextCursor: null } }));
      }
      if (fn === "application.workflow.occurrence.read") {
        assert.equal(
          body.program.arguments.occurrenceId,
          workflowOrigin.occurrenceId,
        );
        return route.fulfill(
          json({
            result: {
              occurrenceId: workflowOrigin.occurrenceId,
              flowId: "period-close",
              flowStateToken: "a".repeat(64),
              definitionDigest: "b".repeat(64),
              occurrenceStateToken: "c".repeat(64),
              status: exposeAssignedWork ? "Active" : "Completed",
              lastEventOrdinal: 1,
              activities: [
                {
                  activityId: workflowOrigin.activityId,
                  kind: "Review",
                  status: exposeAssignedWork ? "Ready" : "Completed",
                  activityStateToken: "d".repeat(64),
                },
              ],
              events: [],
              currentReturns: [],
              nextEventOrdinal: null,
            },
          }),
        );
      }
      if (fn === "application.workflow.read") {
        assert.equal(body.program.arguments.flowId, "period-close");
        return route.fulfill(
          json({
            result: {
              flowId: "period-close",
              stateToken: "a".repeat(64),
              definitionDigest: "b".repeat(64),
              definition: {
                name: "Original period close",
                activities: [originActivity],
              },
            },
          }),
        );
      }
    }
    if (["/api/program", "/api/authorize", "/api/cancel"].includes(path))
      report.mutations += 1;
    report.unknownApi.push({ path, body });
    return route.fulfill(
      json({ error: { code: "FIXTURE_READ_NOT_DEFINED" } }, 400),
    );
  });

  async function journeys() {
    if (scaleReview)
      return modelScale[
        directoryControlsReview
          ? "reviewDimensionControls"
          : viewportReview
            ? "reviewModelViewport"
            : "reviewModelScale"
      ]({
        page,
        base,
        report,
        output: process.argv[2],
      });
    await page.goto(base + "/" + hash(handoff));
    async function openViewActions() {
      const trigger = page.getByRole("button", {
        name: "View actions",
        exact: true,
      });
      if ((await trigger.getAttribute("aria-expanded")) !== "true")
        await trigger.click();
    }
    const copy = page.getByRole("button", { name: "Copy client references" });
    await page
      .getByRole("heading", { name: "Capacity by team", exact: true })
      .waitFor();
    await page
      .getByLabel("Grid snapshot status")
      .getByText("1 loaded cells", { exact: true })
      .waitFor();
    await openViewActions();
    await copy.waitFor({ state: "visible" });
    await copy.click();
    const copied = JSON.parse(
      await page.evaluate(() => navigator.clipboard.readText()),
    );
    assert.deepEqual(copied, handoff);
    await page.getByRole("button", { name: "Copy link to this view" }).click();
    const copiedLink = await page.evaluate(() =>
      navigator.clipboard.readText(),
    );
    assert.deepEqual(
      JSON.parse(
        new URLSearchParams(new URL(copiedLink).hash.split("?")[1]).get(
          "handoff",
        ),
      ),
      handoff,
    );
    report.cases.push({
      name: "real saved-view resolution and separate stored-policy JSON/link copy",
      status: "passed",
    });

    if (createLocation) {
      const initialUrl = page.url();
      report.savedViewCreateLocation = {
        baseline: process.env.OPEN_EPM_SAVED_VIEW_CREATE_BASELINE === "1",
        cases: [],
      };
      for (const mode of ["copy", "new"]) {
        if (mode === "new") {
          await page.goto(initialUrl);
          await page
            .getByRole("heading", { name: "Capacity by team", exact: true })
            .waitFor();
        }
        await page.getByRole("button", { name: "Views", exact: true }).click();
        await page
          .getByRole("button", {
            name: mode === "copy" ? "Save as" : "New view",
            exact: true,
          })
          .click();
        assert.ok(!page.url().includes("handoff="));
        const draftUrl = page.url();
        const historyLength = await page.evaluate(() => history.length);
        const documentTime = await page.evaluate(() => performance.timeOrigin);
        if (mode === "new") {
          await page
            .getByRole("combobox", { name: "Rows", exact: true })
            .selectOption("Account");
          await page
            .getByRole("combobox", { name: "Columns", exact: true })
            .selectOption("Period");
        }
        const details = page.locator("details.saved-grid-save");
        if ((await details.getAttribute("open")) === null)
          await details.locator("summary").click();
        const name =
          mode === "copy" ? "Capacity copy saved" : "New capacity saved";
        await page.getByLabel("Display name", { exact: true }).fill(name);
        await page
          .getByRole("button", { name: "Save view", exact: true })
          .click();
        await page.getByText(`Saved ${name}.`, { exact: true }).waitFor();
        await page.getByRole("heading", { name, exact: true }).waitFor();
        await page
          .getByLabel("Grid snapshot status")
          .getByText("1 loaded cells", { exact: true })
          .waitFor();
        const savedUrl = page.url();
        const item = { mode, name, draftUrl, savedUrl };
        assert.equal(await page.evaluate(() => history.length), historyLength);
        assert.equal(
          await page.evaluate(() => performance.timeOrigin),
          documentTime,
        );
        if (report.savedViewCreateLocation.baseline) {
          assert.equal(savedUrl, draftUrl);
          await page.reload();
          await page
            .getByRole("button", { name: "Open view", exact: true })
            .waitFor();
          assert.equal(
            await page.getByRole("heading", { name, exact: true }).count(),
            0,
          );
          item.reloadLosesSavedView = true;
        } else {
          assert.notEqual(savedUrl, draftUrl);
          const ref = JSON.parse(
            new URLSearchParams(new URL(savedUrl).hash.split("?")[1]).get(
              "handoff",
            ),
          );
          assert.equal(ref.target.viewId, grid.gridId);
          assert.deepEqual(ref.observed, {});
          assert.deepEqual(ref.returnTo, handoff.returnTo);
          const policy = await page.getByLabel("Values to show").inputValue();
          assert.equal(ref.analyticalRead.semantics, policy);
          await openViewActions();
          await copy.click();
          const exact = JSON.parse(
            await page.evaluate(() => navigator.clipboard.readText()),
          );
          assert.deepEqual(exact, {
            ...ref,
            observed: { viewDigest: grid.canonicalDigest },
          });
          await page.reload();
          await page.getByRole("heading", { name, exact: true }).waitFor();
          await page
            .getByRole("region", { name: "Grid results", exact: true })
            .getByText("12.50", { exact: true })
            .waitFor();
          assert.equal(
            await page.getByLabel("Values to show").inputValue(),
            policy,
          );
          await page
            .getByRole("button", { name: "Return to task", exact: true })
            .click();
          await page
            .getByRole("alert")
            .filter({ hasText: "TASK_UNAVAILABLE" })
            .waitFor();
          assert.equal(
            report.apiRequests.filter((r) => r.path === "/api/task").at(-1).body
              .taskId,
            handoff.returnTo.taskId,
          );
          await page.goBack();
          await page.getByRole("heading", { name, exact: true }).waitFor();
          await page
            .getByRole("region", { name: "Grid results", exact: true })
            .getByText("12.50", { exact: true })
            .waitFor();
          item.reloadAndHistoryRestoreSavedView = true;
          item.exactCopyAndWorkReturn = true;
        }
        await page.screenshot({
          path: process.argv[2].replace(/\.json$/, `-${mode}-reloaded.png`),
          fullPage: true,
        });
        report.savedViewCreateLocation.cases.push(item);
      }
      assert.equal(report.fixtureSaveEffects, 2);
      return;
    }

    if (saveLocation) {
      const oldUrl = page.url();
      const historyLength = await page.evaluate(() => history.length);
      const documentTime = await page.evaluate(() => performance.timeOrigin);
      await page
        .getByRole("button", { name: "Edit layout", exact: true })
        .click();
      const details = page.locator("details.saved-grid-save");
      if ((await details.getAttribute("open")) === null)
        await details.locator("summary").click();
      await page
        .getByLabel("Display name", { exact: true })
        .fill("Capacity by team revised");
      const beforeSaveReads = Object.fromEntries(
        ["grid.definition.read", "facts.cube.resolved.read"].map((fn) => [
          fn,
          report.apiRequests.filter((row) => row.body?.program?.function === fn)
            .length,
        ]),
      );
      await page
        .getByRole("button", { name: "Save view", exact: true })
        .click();
      await page
        .getByText("Saved Capacity by team revised.", { exact: true })
        .waitFor();
      await page
        .getByLabel("Grid snapshot status")
        .getByText("1 loaded cells", { exact: true })
        .waitFor();
      const savedUrl = page.url();
      assert.equal(
        report.apiRequests.filter(
          (row) => row.body?.program?.function === "grid.definition.read",
        ).length,
        beforeSaveReads["grid.definition.read"],
      );
      assert.equal(
        report.apiRequests.filter(
          (row) => row.body?.program?.function === "facts.cube.resolved.read",
        ).length,
        beforeSaveReads["facts.cube.resolved.read"] + 1,
      );
      const baseline = process.env.OPEN_EPM_SAVED_VIEW_SAVE_BASELINE === "1";
      report.savedViewSaveLocation = { baseline, oldUrl, savedUrl };
      await page.screenshot({
        path: process.argv[2].replace(/\.json$/, "-saved.png"),
        fullPage: true,
      });
      if (baseline) assert.equal(savedUrl, oldUrl);
      else {
        assert.notEqual(savedUrl, oldUrl);
        const current = JSON.parse(
          new URLSearchParams(new URL(savedUrl).hash.split("?")[1]).get(
            "handoff",
          ),
        );
        assert.deepEqual(current, { ...handoff, observed: {} });
        assert.equal(await page.evaluate(() => history.length), historyLength);
        assert.equal(
          await page.evaluate(() => performance.timeOrigin),
          documentTime,
        );
        await openViewActions();
        await copy.click();
        assert.deepEqual(
          JSON.parse(await page.evaluate(() => navigator.clipboard.readText())),
          { ...handoff, observed: { viewDigest: grid.canonicalDigest } },
        );
        report.savedViewSaveLocation.currentAddressAndExactCopy = true;
      }
      await page.reload();
      if (baseline) {
        await page
          .getByRole("button", { name: "Open current view", exact: true })
          .waitFor();
        report.savedViewSaveLocation.reloadRejectsOwnSave = true;
      } else {
        await page
          .getByRole("heading", { name: grid.name, exact: true })
          .waitFor();
        await page
          .getByLabel("Grid snapshot status")
          .getByText("1 loaded cells", { exact: true })
          .waitFor();
        assert.equal(
          await page.getByLabel("Values to show").inputValue(),
          "stored",
        );
        await page
          .getByRole("region", { name: "Grid results", exact: true })
          .getByText("12.50", { exact: true })
          .waitFor();
        report.savedViewSaveLocation.reloadRestoresSavedView = true;
        await page.screenshot({
          path: process.argv[2].replace(/\.json$/, "-current-reloaded.png"),
          fullPage: true,
        });
        await page.goto(oldUrl);
        await page
          .getByRole("button", { name: "Open current view", exact: true })
          .waitFor();
        report.savedViewSaveLocation.originalExactLinkStillRejected = true;
      }
      assert.equal(report.fixtureSaveEffects, 1);
      report.savedViewSaveLocation.oneExplicitFixtureSave = true;
      await page.screenshot({
        path: process.argv[2].replace(/\.json$/, "-reloaded.png"),
        fullPage: true,
      });
      return;
    }

    await page
      .getByRole("button", { name: "Return to task", exact: true })
      .click();
    await page
      .getByRole("alert")
      .filter({ hasText: "TASK_UNAVAILABLE" })
      .waitFor();
    assert.equal(
      await page
        .getByRole("complementary", { name: "Selected task detail" })
        .count(),
      0,
    );
    const taskReads = report.apiRequests.filter(
      (row) => row.path === "/api/task",
    );
    assert.deepEqual(
      taskReads.map((row) => row.body),
      [
        {
          ...handoff.scope,
          taskId: handoff.returnTo.taskId,
          afterEvent: 0,
          eventLimit: 100,
        },
      ],
    );
    report.cases.push({
      name: "return uses exact authorized read and refuses revoked origin without fallback",
      status: "passed",
    });

    await page.goto(
      base +
        "/" +
        hash({ ...handoff, observed: { viewDigest: "e".repeat(64) } }),
    );
    await page
      .getByRole("alert")
      .filter({ hasText: "This saved view has changed since it was opened." })
      .waitFor();
    await openViewActions();
    assert.equal(
      await page
        .getByRole("button", { name: "Copy client references" })
        .count(),
      0,
    );
    report.cases.push({
      name: "changed owner digest is refused before publishing a copyable view context",
      status: "passed",
    });
    if (process.argv.includes("--saved-view-location")) {
      await page
        .getByRole("button", { name: "View actions", exact: true })
        .click();
      const originalUrl = page.url();
      const open = page.getByRole("button", { name: "Open view", exact: true });
      if (!(await open.isVisible()))
        await page.getByRole("button", { name: "Views", exact: true }).click();
      await open.click();
      await page
        .getByLabel("Grid snapshot status")
        .getByText("1 loaded cells", { exact: true })
        .waitFor();
      const currentUrl = page.url();
      const selectedPolicy = await page
        .getByLabel("Values to show")
        .inputValue();
      report.savedViewLocation = {
        originalUrl,
        currentUrl,
        selectedPolicy,
        currentDefinition: grid.canonicalDigest,
        baseline: process.env.OPEN_EPM_SAVED_VIEW_LOCATION_BASELINE === "1",
      };
      await page.screenshot({
        path: process.argv[2].replace(/\.json$/, "-opened.png"),
        fullPage: true,
      });
      await page.reload();
      if (report.savedViewLocation.baseline) {
        assert.equal(currentUrl, originalUrl);
        await page
          .getByRole("alert")
          .filter({
            hasText: "This saved view has changed since it was opened.",
          })
          .waitFor();
        report.savedViewLocation.reloadRepeatsRejection = true;
      } else {
        assert.notEqual(currentUrl, originalUrl);
        await page
          .getByLabel("Grid snapshot status")
          .getByText("1 loaded cells", { exact: true })
          .waitFor();
        report.savedViewLocation.reloadRestoresCurrentView = true;
        const current = JSON.parse(
          new URLSearchParams(new URL(page.url()).hash.split("?")[1]).get(
            "handoff",
          ),
        );
        assert.deepEqual(current.observed, {});
        assert.deepEqual(current.returnTo, handoff.returnTo);
        assert.deepEqual(current.analyticalRead, { semantics: "own" });
        // Choosing the same current view again must reopen it, rather than
        // becoming a no-op because the address already matches.
        await page.getByRole("button", { name: "Views", exact: true }).click();
        const beforeSame = report.apiRequests.filter(
          (row) => row.body?.program?.function === "facts.cube.resolved.read",
        ).length;
        await page
          .getByRole("button", { name: "Open view", exact: true })
          .click();
        await page.waitForFunction(
          () =>
            document.querySelector('[aria-label="Loaded grid read"]') !== null,
        );
        await page
          .getByLabel("Grid snapshot status")
          .getByText("1 loaded cells", { exact: true })
          .waitFor();
        assert.equal(
          report.apiRequests.filter(
            (row) => row.body?.program?.function === "facts.cube.resolved.read",
          ).length,
          beforeSame + 1,
        );
        assert.equal(page.url(), currentUrl);
        await page.goto(originalUrl);
        await page
          .getByRole("button", { name: "Open current view", exact: true })
          .waitFor();
        await page.screenshot({
          path: process.argv[2].replace(/\.json$/, "-recovery.png"),
          fullPage: true,
        });
        assert.equal(
          await page
            .getByLabel("Configured read policy", { exact: true })
            .isVisible(),
          false,
        );
        assert.equal(
          await page.getByLabel("Display name", { exact: true }).isVisible(),
          false,
        );
        assert.equal(
          await page
            .getByRole("region", { name: "Grid results", exact: true })
            .isVisible(),
          false,
        );
        const viewport = page.viewportSize();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => window.scrollTo(0, 0));
        const recoveryBounds = await page
          .getByRole("button", { name: "Open current view", exact: true })
          .boundingBox();
        assert.ok(recoveryBounds.y + recoveryBounds.height < 400);
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        );
        await page.screenshot({
          path: process.argv[2].replace(/\.json$/, "-recovery-narrow.png"),
          fullPage: true,
        });
        await page.setViewportSize(viewport);
        const recoveryStart = report.apiRequests.length;
        await page
          .getByRole("button", { name: "Open current view", exact: true })
          .click();
        await page
          .getByLabel("Grid snapshot status")
          .getByText("1 loaded cells", { exact: true })
          .waitFor();
        const recovered = JSON.parse(
          new URLSearchParams(new URL(page.url()).hash.split("?")[1]).get(
            "handoff",
          ),
        );
        assert.deepEqual(recovered, { ...handoff, observed: {} });
        assert.equal(
          await page.getByLabel("Values to show").inputValue(),
          "stored",
        );
        await page.screenshot({
          path: process.argv[2].replace(/\.json$/, "-reloaded.png"),
          fullPage: true,
        });
        for (const fn of ["grid.definition.read", "facts.cube.resolved.read"])
          assert.equal(
            report.apiRequests
              .slice(recoveryStart)
              .filter((row) => row.body?.program?.function === fn).length,
            1,
          );
        await page.screenshot({
          path: process.argv[2].replace(/\.json$/, "-direct.png"),
          fullPage: true,
        });
        await page.reload();
        await page
          .getByLabel("Grid snapshot status")
          .getByText("1 loaded cells", { exact: true })
          .waitFor();
        assert.equal(
          await page.getByLabel("Values to show").inputValue(),
          "stored",
        );
        await page.goBack();
        await page
          .getByRole("button", { name: "Open current view", exact: true })
          .waitFor();
        await page.goForward();
        await page
          .getByLabel("Grid snapshot status")
          .getByText("1 loaded cells", { exact: true })
          .waitFor();
        await openViewActions();
        await copy.click();
        assert.deepEqual(
          JSON.parse(await page.evaluate(() => navigator.clipboard.readText())),
          handoff,
        );
        await page
          .getByRole("button", { name: "Return to task", exact: true })
          .click();
        await page
          .getByRole("alert")
          .filter({ hasText: "TASK_UNAVAILABLE" })
          .waitFor();
        assert.equal(
          report.apiRequests.filter((row) => row.path === "/api/task").at(-1)
            .body.taskId,
          handoff.returnTo.taskId,
        );
        await page.goto(base + "/" + hash(recovered));
        await page
          .getByLabel("Grid snapshot status")
          .getByText("1 loaded cells", { exact: true })
          .waitFor();
        await page
          .getByRole("button", { name: "Edit layout", exact: true })
          .click();
        const saveDetails = page.locator("details.saved-grid-save");
        if ((await saveDetails.getAttribute("open")) === null)
          await saveDetails.locator("summary").click();
        await page
          .getByLabel("Display name", { exact: true })
          .fill("Edited layout");
        await page
          .getByRole("button", { name: "Close layout", exact: true })
          .click();
        await page.getByRole("button", { name: "Views", exact: true }).click();
        await page
          .getByRole("button", { name: "Save as", exact: true })
          .click();
        assert.equal(
          await page.getByLabel("Display name", { exact: true }).inputValue(),
          "Edited layout copy",
        );
        assert.ok(!page.url().includes("handoff="));
        assert.equal(await page.getByRole("dialog").count(), 0);
        await page
          .getByRole("button", { name: "Return to task", exact: true })
          .waitFor();
        // Re-enter the same view through the real discard guard. Reloading here
        // would conceal a route restoration that incorrectly retained a draft.
        const originalDocument = await page.evaluate(
          () => performance.timeOrigin,
        );
        await page.evaluate((target) => {
          window.location.hash = target;
        }, hash(recovered));
        await page
          .getByRole("alertdialog")
          .getByRole("button", { name: "Discard and continue", exact: true })
          .click();
        await page
          .getByLabel("Grid snapshot status")
          .getByText("1 loaded cells", { exact: true })
          .waitFor();
        assert.equal(
          await page.evaluate(() => performance.timeOrigin),
          originalDocument,
        );
        await page.getByRole("button", { name: "Views", exact: true }).click();
        await page
          .getByRole("button", { name: "New view", exact: true })
          .click();
        assert.ok(!page.url().includes("handoff="));
        await page
          .getByRole("button", { name: "Return to task", exact: true })
          .waitFor();
        report.savedViewLocation.directRecovery = {
          storedModeRetained: true,
          oneDefinitionAndDataRead: true,
          backRejectsOldLink: true,
          forwardAndReloadRestoreCurrent: true,
          copyStillExact: true,
          returnTaskPreserved: true,
          newDraftClearsSavedAddress: true,
          saveAsPreservesEditedLayoutAndClearsSavedAddress: true,
          recoveryNearHeadingWithoutStaleControls: true,
          discardedDraftReentersSameViewWithoutReload: true,
        };
      }
      await page.screenshot({
        path: process.argv[2].replace(
          /\.json$/,
          report.savedViewLocation.baseline
            ? "-reloaded.png"
            : "-new-draft.png",
        ),
        fullPage: true,
      });
      return;
    }

    await page.goto(
      base +
        "/" +
        hash({
          ...handoff,
          analyticalRead: {
            semantics: "effective",
            bindingId: "binding",
            bindingStateToken: "f".repeat(64),
          },
        }),
    );
    await page
      .getByRole("alert")
      .filter({ hasText: "cannot restore an effective binding" })
      .waitFor();
    await openViewActions();
    assert.equal(
      await page
        .getByRole("button", { name: "Copy client references" })
        .count(),
      0,
    );
    report.cases.push({
      name: "unsupported saved-view/effective policy refuses semantic substitution",
      status: "passed",
    });

    // Open a canonical view through the ordinary workspace rather than a targeted
    // URL, then prove the link captures the newly opened view.
    await page.goto(base + "/#/grid/0?workspace=fixture&application=handoff");
    await page.getByRole("button", { name: "Open view", exact: true }).click();
    await page
      .getByRole("heading", { name: "Capacity by team", exact: true })
      .waitFor();
    await page
      .getByLabel("Grid snapshot status")
      .getByText("1 loaded cells", { exact: true })
      .waitFor();
    await openViewActions();
    await copy.waitFor({ state: "visible" });
    await copy.click();
    const internallyOpened = JSON.parse(
      await page.evaluate(() => navigator.clipboard.readText()),
    );
    assert.deepEqual(internallyOpened.target, handoff.target);
    assert.deepEqual(internallyOpened.scope, handoff.scope);
    assert.deepEqual(internallyOpened.analyticalRead, { semantics: "own" });
    assert.equal(internallyOpened.returnTo, null);
    report.cases.push({
      name: "view opened inside Grid exports its actual own-policy context",
      status: "passed",
    });

    const monitorUrl =
      base + "/#/monitor/0?workspace=fixture&application=handoff";
    const panel = page.getByRole("complementary", {
      name: "Selected task detail",
    });
    const row = page.getByRole("button", {
      name: monitorTask.function,
      exact: true,
    });
    const close = panel.getByRole("button", { name: "Close task detail" });
    const search = page.getByRole("searchbox", { name: "Search loaded tasks" });
    const main = page.getByRole("main");
    const focused = (locator) =>
      locator.evaluate((element) => document.activeElement === element);
    const focusVisible = (locator) =>
      locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return document.activeElement === element && element.contains(hit);
      });
    const taskLink = hash({
      ...handoff,
      origin: workflowOrigin,
      target: { kind: "task", taskId: monitorTask.taskId },
      returnTo: workflowOrigin,
      observed: {},
      analyticalRead: undefined,
    });
    const keyboardWidths = [650, 651, 684, 950, 951, 1280];
    for (const width of keyboardWidths) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(monitorUrl);
      await row.press("Enter");
      await close.waitFor();
      assert(
        await focusVisible(close),
        `visible task detail focus at ${width}px`,
      );
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      assert(await focusVisible(row), `same task row focus at ${width}px`);

      await page.goto(base + "/" + taskLink);
      await close.press("Enter");
      await page
        .getByRole("heading", { name: originActivity.name, exact: true })
        .waitFor();
      assert(await focused(main), `workflow route focus at ${width}px`);
      const returned = JSON.parse(
        new URLSearchParams(page.url().split("?").at(-1)).get("handoff"),
      );
      assert.deepEqual(returned.scope, handoff.scope);
      assert.deepEqual(returned.target, workflowOrigin);
      assert.equal(returned.returnTo, null);
    }
    report.cases.push({
      name: "Keyboard focus enters task detail, returns to the same row, and follows a linked Close to its exact workflow",
      widths: keyboardWidths,
      status: "passed",
    });

    await page.setViewportSize({ width: 684, height: 900 });
    await page.goto(monitorUrl);
    let deliverTask;
    holdTaskRead = new Promise((resolve) => {
      deliverTask = resolve;
    });
    try {
      const requestStarted = page.waitForRequest((request) =>
        request.url().endsWith("/api/task"),
      );
      const precedingReads = report.apiRequests.filter(
        (item) => item.path === "/api/task",
      ).length;
      await row.press("Enter");
      await requestStarted;
      assert(await focused(row));
      assert.equal(await row.getAttribute("aria-disabled"), "true");
      await row.press("Enter");
      await search.focus();
      deliverTask();
      await close.waitFor();
      assert(await focused(search));
      assert.equal(
        report.apiRequests.filter((item) => item.path === "/api/task").length,
        precedingReads + 1,
      );

      await search.fill("No matching loaded task");
      await row.waitFor({ state: "detached" });
      await close.press("Escape");
      await panel.waitFor({ state: "detached" });
      assert(
        await focusVisible(search),
        "Search focus after close: " +
          (await page.evaluate(() => document.activeElement?.outerHTML)),
      );
    } finally {
      deliverTask();
    }
    report.cases.push({
      name: "A delayed task read respects focus moved elsewhere and closing a filtered task returns to search",
      width: 684,
      status: "passed",
    });

    for (const width of [684, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(monitorUrl);
      await row.press("Enter");
      await close.waitFor();
      let deliverList, deliverDetail;
      holdTaskList = new Promise((resolve) => {
        deliverList = resolve;
      });
      holdTaskRead = new Promise((resolve) => {
        deliverDetail = resolve;
      });
      try {
        const listStarted = page.waitForRequest((request) =>
          request.url().endsWith("/api/tasks"),
        );
        const detailStarted = page.waitForRequest((request) =>
          request.url().endsWith("/api/task"),
        );
        await page
          .getByRole("button", { name: "Refresh", exact: true })
          .press("Enter");
        await Promise.all([listStarted, detailStarted]);
        await close.press("Escape");
        await panel.waitFor({ state: "detached" });
        assert(
          await focusVisible(search),
          "Search focus after close: " +
            (await page.evaluate(() => document.activeElement?.outerHTML)),
        );
        await page
          .getByText("Reading task results…", { exact: true })
          .waitFor();
        deliverList({ tasks: [], nextSequence: 0, hasMore: false });
        await page.getByText("0 tasks loaded.", { exact: true }).waitFor();
        assert.equal(await row.count(), 0);
        assert(
          await focusVisible(search),
          "Search focus after close: " +
            (await page.evaluate(() => document.activeElement?.outerHTML)),
        );
      } finally {
        deliverList({ tasks: [], nextSequence: 0, hasMore: false });
        deliverDetail();
      }
      await panel.waitFor({ state: "detached" });
      await page.goto(
        monitorUrl + "&task=" + encodeURIComponent(monitorTask.taskId),
      );
      await close.press("Enter");
      await panel.waitFor({ state: "detached" });
      assert.equal(
        await page
          .getByText("Checking current access to the referenced task…", {
            exact: true,
          })
          .count(),
        0,
      );
      assert(
        await focusVisible(row),
        "Closing returned detail restores the current remembered task row",
      );
      report.cases.push({
        name: "Closing a task during Refresh preserves the current list read and clears the closed reference status",
        width,
        status: "passed",
      });
    }

    const workUrl = base + "/#/work/0?workspace=fixture&application=handoff";
    const metadataUrl =
      base + "/#/metadata/0?workspace=fixture&application=handoff";
    const legacyUrl = base + "/" + hash(legacyReference);
    const authorityLink = "Open execution authorities";
    exposeAssignedWork = true;
    for (const width of [650, 651, 684, 950, 951]) {
      await page.setViewportSize({ width, height: 900 });
      for (const state of width === 650
        ? ["mobile-closed"]
        : ["expanded", "manual-collapsed"]) {
        const scenario = { width, state, controls: [] };
        report.taskNavigation.push(scenario);
        let observations = scenario.controls;
        const requestStart = report.apiRequests.length;
        async function prepareShell() {
          await page.locator(".shell").waitFor();
          if (width === 650) {
            assert.equal(
              await page.locator(".sidebar[aria-modal=true]").count(),
              0,
            );
            return;
          }
          const desired =
            state === "expanded" ? "Expand sidebar" : "Collapse sidebar";
          const toggle = page.getByRole("button", {
            name: desired,
            exact: true,
          });
          if (await toggle.isVisible()) {
            await toggle.click();
            await page
              .locator("#primary-navigation")
              .evaluate(async (sidebar) => {
                sidebar.getBoundingClientRect();
                await Promise.allSettled(
                  sidebar
                    .getAnimations()
                    .map((animation) => animation.finished),
                );
              });
          }
          assert.equal(
            await page.locator(".shell.collapsed").count(),
            state === "manual-collapsed" ? 1 : 0,
          );
        }
        async function activate(
          name,
          visibleText,
          key = "Enter",
          role = "button",
        ) {
          await prepareShell();
          const control = (
            role === "link" && ["Model", "Planning accounts"].includes(name)
              ? page.getByRole("navigation", { name: "Breadcrumb" })
              : ["View actions", "Browse data views"].includes(name)
                ? page.locator(".topbar")
                : main
          ).getByRole(role, { name, exact: true });
          await control.waitFor();
          assert(
            name === "View actions" ||
              (await control.innerText()).includes(visibleText),
            `visual cue for ${name}`,
          );
          await control.press("Shift+Tab");
          await page.keyboard.press("Tab");
          if (!(await focusVisible(control))) {
            const placement = await control.evaluate((element) => {
              const { left, top, width, height } =
                element.getBoundingClientRect();
              const hit = document.elementFromPoint(
                left + width / 2,
                top + height / 2,
              );
              const ancestors = [];
              for (
                let current = element.parentElement;
                current;
                current = current.parentElement
              ) {
                const rect = current.getBoundingClientRect();
                const { overflowX, overflowY } = getComputedStyle(current);
                if (overflowX === "visible" && overflowY === "visible")
                  continue;
                ancestors.push({
                  className: current.className,
                  left: rect.left,
                  top: rect.top,
                  width: rect.width,
                  height: rect.height,
                  overflowX,
                  overflowY,
                  scrollLeft: current.scrollLeft,
                  scrollTop: current.scrollTop,
                });
              }
              return {
                rectangle: { left, top, width, height },
                active: document.activeElement?.outerHTML.slice(0, 260),
                hit: hit?.outerHTML.slice(0, 260),
                viewport: { width: innerWidth, height: innerHeight, scrollY },
                ancestors,
              };
            });
            assert.fail(
              `visible keyboard target ${name} at ${width}px in ${state}: ${JSON.stringify(placement)}`,
            );
          }
          assert(
            await control.evaluate((element) =>
              element.matches(":focus-visible"),
            ),
          );
          await page.keyboard.press(key);
          observations.push(name);
        }

        await page.goto(
          base +
            "/#/monitor/0?workspace=fixture&application=handoff&task=" +
            encodeURIComponent(monitorTask.taskId),
        );
        await panel.waitFor();
        assert(!(await main.innerText()).includes(monitorTask.taskId));
        await activate("View actions", "View actions");
        await activate("Browse data views", "Browse data views");
        await page.waitForURL(/#\/grid\/.*returnTask=/);
        assert(
          await focused(main),
          `Open Grid leaves focus on the destination at ${width}px in ${state}`,
        );
        await activate("Return to task", "Return to task", "Space");
        await panel.waitFor();
        assert(
          await focused(main),
          `Return to task leaves focus on Monitor at ${width}px in ${state}`,
        );
        assert.equal(
          new URLSearchParams(new URL(page.url()).hash.split("?")[1]).get(
            "task",
          ),
          monitorTask.taskId,
        );

        const linkedView =
          base +
          "/" +
          hash({
            ...handoff,
            returnTo: workflowOrigin,
            pendingOperation: { kind: "task", taskId: monitorTask.taskId },
          });
        await page.goto(linkedView);
        await activate(
          "Inspect referenced operation",
          "Inspect referenced operation",
        );
        await panel.waitFor();
        assert(
          await focused(main),
          `Inspect referenced operation focuses the destination at ${width}px in ${state}`,
        );
        await page.goto(linkedView);
        await activate("Return to activity", "Return to activity");
        await page
          .getByRole("heading", { name: originActivity.name, exact: true })
          .waitFor();
        assert(
          await focused(main),
          `Linked workflow focuses the destination at ${width}px in ${state}`,
        );

        await page.goto(workUrl);
        await activate("Next ready activities", "Next", "Space");
        assert(
          await focused(
            page.getByRole("button", { name: "Next ready activities" }),
          ),
        );
        await activate(
          `Open activity ${originActivity.name}`,
          originActivity.name,
        );
        await page
          .getByRole("heading", { name: originActivity.name, exact: true })
          .waitFor();
        assert(
          await focused(main),
          `My Work opens an activity with focus at ${width}px in ${state}`,
        );
        const target = new URLSearchParams(
          new URL(page.url()).hash.split("?")[1],
        );
        assert.equal(target.get("activity"), workflowOrigin.activityId);
        assert.equal(target.get("occurrence"), workflowOrigin.occurrenceId);
        await activate("Open Capacity by team", "Open Capacity by team");
        await page.waitForURL(/#\/grid\/.*returnOccurrence=/);
        assert(
          await focused(main),
          `Workflow opens Grid with focus at ${width}px in ${state}`,
        );
        const view = new URLSearchParams(
          new URL(page.url()).hash.split("?")[1],
        );
        assert.equal(view.get("view"), grid.gridId);
        assert.equal(view.get("viewDigest"), grid.canonicalDigest);
        await activate("Return to activity", "Return to activity", "Space");
        await page
          .getByRole("heading", { name: originActivity.name, exact: true })
          .waitFor();
        assert(
          await focused(main),
          `Ordinary workflow return preserves focus at ${width}px in ${state}`,
        );
        const taskReads = report.apiRequests
          .slice(requestStart)
          .filter(({ path }) => path === "/api/task");
        assert.deepEqual(
          taskReads.map(({ body }) => body),
          Array.from({ length: 3 }, () => ({
            ...handoff.scope,
            taskId: monitorTask.taskId,
            afterEvent: 0,
            eventLimit: 100,
          })),
        );

        exposeWorkspaceRoutes = true;
        const workspaceScenario = { width, state, controls: [] };
        report.workspaceNavigation.push(workspaceScenario);
        observations = workspaceScenario.controls;
        const workspaceStart = report.apiRequests.length;
        for (const [section, name, key] of [
          ["rules", "Calculation rules", "Enter"],
          ["python", "Python programs", "Space"],
        ]) {
          await page.goto(legacyUrl);
          await activate(`Open ${name}`, `Open ${name}`, key);
          await page.waitForURL(
            new RegExp(`#/rules/.*section=${section}(?:&|$)`),
          );
          await main
            .getByRole("heading", { name, exact: true })
            .first()
            .waitFor();
          const route = new URLSearchParams(
            new URL(page.url()).hash.split("?")[1],
          );
          assert.equal(
            route.get("returnOccurrence"),
            workflowOrigin.occurrenceId,
          );
          assert.equal(route.get("returnActivity"), workflowOrigin.activityId);
          assert(!page.url().includes(legacyId));
          assert(
            await focused(main),
            `Open ${name} focuses its destination at ${width}px in ${state}`,
          );
        }
        const source = main.getByRole("region", {
          name: "Authorized Python source",
        });
        if (width === 684 && state === "expanded") {
          let deliverSource;
          holdPythonSourceRead = new Promise((resolve) => {
            deliverSource = resolve;
          });
          try {
            const started = page.waitForRequest(
              (request) =>
                request.url().endsWith("/api/python-program") &&
                request.postDataJSON()?.program?.function ===
                  "python.program.read",
            );
            await activate("View code for General Plan", "General Plan");
            await started;
            const viewCode = main.getByRole("button", {
              name: "View code for General Plan",
            });
            assert(await focused(viewCode));
            assert.equal(await viewCode.getAttribute("aria-disabled"), "true");
            await page.keyboard.press("Shift+Tab");
            assert(
              !(await focused(viewCode)),
              "Keyboard focus left View code while the read was pending",
            );
            const intendedFocus = await page.evaluateHandle(
              () => document.activeElement,
            );
            try {
              assert(
                await intendedFocus.evaluate(
                  (element) => element !== document.body,
                ),
                "The user moved to another focusable control",
              );
              deliverSource();
              await main
                .getByRole("article", { name: "Python program detail" })
                .waitFor();
              await page.evaluate(
                () =>
                  new Promise((resolve) =>
                    requestAnimationFrame(() => requestAnimationFrame(resolve)),
                  ),
              );
              assert.equal(
                await intendedFocus.evaluate((element) =>
                  element.checkVisibility(),
                ),
                false,
              );
              assert(
                await main
                  .getByRole("article", { name: "Python program detail" })
                  .evaluate((element) => document.activeElement === element),
                "Opening a focused program moves focus out of its now-hidden library",
              );
            } finally {
              await intendedFocus.dispose();
            }
          } finally {
            deliverSource();
          }
          report.cases.push({
            name: "A delayed Python source read moves hidden library focus into the opened program",
            width,
            status: "passed",
          });
        } else {
          await activate("View code for General Plan", "General Plan");
          await main
            .getByRole("article", { name: "Python program detail" })
            .waitFor();
        }
        if (width === 684 && state === "expanded") {
          await main
            .getByRole("button", { name: "All programs", exact: true })
            .click();
          let deliverSource;
          holdPythonSourceRead = new Promise((resolve) => {
            deliverSource = resolve;
          });
          try {
            const started = page.waitForRequest(
              (request) =>
                request.url().endsWith("/api/python-program") &&
                request.postDataJSON()?.program?.function ===
                  "python.program.read",
            );
            await activate("View code for General Plan", "General Plan");
            await started;
            const outside = main.getByRole("button", {
              name: "Return to activity",
              exact: true,
            });
            await outside.focus();
            deliverSource();
            await main
              .getByRole("article", { name: "Python program detail" })
              .waitFor();
            assert(
              await focused(outside),
              "A still-visible control keeps the user's deliberate focus",
            );
          } finally {
            deliverSource();
          }
        }
        const sourceDisclosure = main.getByText("Inspect program source", {
          exact: true,
        });
        await sourceDisclosure.focus();
        await sourceDisclosure.press("Enter");
        await source.waitFor();
        await sourceDisclosure.press("Enter");
        assert.equal(await source.isVisible(), false);
        await activate(authorityLink, authorityLink);
        await main
          .getByRole("article", { name: "Execution authority management" })
          .getByRole("heading", { name: "Execution authorities", exact: true })
          .waitFor();
        assert(
          await focused(main),
          `Execution authorities focus at ${width}px in ${state}`,
        );

        async function metadataDestination(section, heading) {
          await page.waitForURL(
            new RegExp(`metadataSection=${section}(?:&|$)`),
          );
          await main
            .getByRole("region", { name: `${heading} workspace`, exact: true })
            .waitFor();
          assert(
            await focused(main),
            `${heading} focus at ${width}px in ${state}`,
          );
        }
        await page.goto(metadataUrl);
        await activate("Function reference", "Function reference");
        await metadataDestination("reference", "Function reference");
        await activate("Model", "Model", "Enter", "link");
        await metadataDestination("dimensions", "Dimensions");
        await activate("Properties for Planning accounts", "Properties");
        await metadataDestination("settings", "Properties & access");
        await activate(
          "Planning accounts",
          "Planning accounts",
          "Enter",
          "link",
        );
        await metadataDestination("members", "Members");
        await activate("Model", "Model", "Enter", "link");
        await metadataDestination("dimensions", "Dimensions");
        await activate("Retired years Archive", "Retired years");
        await metadataDestination("members", "Members");
        await activate(
          "Open properties & access",
          "Open properties & access",
          "Space",
        );
        await metadataDestination("settings", "Properties & access");
        assert.equal(
          new URLSearchParams(new URL(page.url()).hash.split("?")[1]).get(
            "dimension",
          ),
          "Archive",
        );
        assert(
          !JSON.stringify(report.apiRequests.slice(workspaceStart)).includes(
            legacyId,
          ),
        );
        exposeWorkspaceRoutes = false;
      }
    }

    exposeWorkspaceRoutes = true;
    exposeAuthorityRead = false;
    await page.goto(
      base + "/#/rules/0?workspace=fixture&application=handoff&section=python",
    );
    await main
      .getByRole("button", { name: "View code for General Plan" })
      .press("Enter");
    const runSource = main.getByRole("region", {
      name: "Run current saved Python source",
    });
    await runSource.waitFor();
    assert(
      await runSource
        .getByRole("button", { name: "Run current saved source" })
        .isDisabled(),
    );
    assert.equal(
      await runSource
        .getByRole("button", {
          name: /execution authority|execution authorities/i,
        })
        .count(),
      0,
    );
    report.cases.push({
      name: "Run control stays unavailable and no authority link is offered when catalogue has list without read",
      status: "passed",
    });

    exposePartialManagement = true;
    report.partialManagementRoutes = [];
    for (const width of [650, 651, 951]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [section, label] of [
        ["authorities", "Execution authorities"],
        ["python-schedules", "Program schedules"],
      ]) {
        const start = report.apiRequests.length;
        await page.goto(
          `${base}/?partialManagement=${width}-${section}#/rules/0?workspace=fixture&application=handoff&section=${section}`,
        );
        await main.getByRole("heading", { name: label, exact: true }).waitFor();
        const status = main.getByRole("status").filter({
          hasText: `${label} are unavailable in the current application catalogue.`,
        });
        await status.waitFor();
        assert(
          (await status.innerText()).includes(
            "Choose another workspace or inspect Function reference.",
          ),
        );
        assert.equal(
          await main
            .getByRole("article", {
              name: /execution authority management|python schedule management/i,
            })
            .count(),
          0,
        );
        assert.equal(
          await main
            .getByRole("button", {
              name: /refresh programs|read schedules|read authorities/i,
            })
            .count(),
          0,
        );
        await main
          .locator("summary")
          .filter({ hasText: "Help & reference" })
          .press("Enter");
        await main
          .getByRole("button", { name: "Function reference", exact: true })
          .press("Enter");
        await main
          .getByRole("heading", {
            name: "Function reference",
            exact: true,
          })
          .waitFor();
        assert(await focused(main));
        const requests = report.apiRequests.slice(start);
        assert(requests.some(({ path }) => path === "/api/catalog"));
        assert(
          !requests.some(
            ({ path, body }) =>
              [
                "/api/python-program",
                "/api/execution-delegation",
                "/api/python-schedule",
                "/api/security",
              ].includes(path) ||
              body?.program?.function === "security.identity.current.read",
          ),
        );
        report.partialManagementRoutes.push({
          section,
          width,
          status: "passed",
        });
      }
    }
  }
  await journeys();
  assert.deepEqual(report.unknownApi, []);
  assert.deepEqual(report.pageErrors, []);
  assert.equal(report.mutations, 0);
  report.sourceAfter = await sourceHashes();
  assert.deepEqual(report.sourceBefore, report.sourceAfter);
  report.compiledFilesAfter = compiled ? await compiledFileManifest() : null;
  assert.deepEqual(report.compiledFilesAfter, report.compiledFilesBefore);
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.failure = {
    message: error.message,
    page: await browser
      ?.contexts()
      .at(-1)
      ?.pages()
      .at(-1)
      ?.locator("body")
      .innerText(),
  };
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
  await rm(cacheDir, { recursive: true, force: true });
  report.cleanup =
    "Browser/server closed and own temporary Vite cache removed; no shared backend or durable application state used.";
}
if (process.argv[2])
  await writeFile(process.argv[2], JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
