// Rendered integration of the real App and CSV import workspace. Every API response
// is an in-memory fixture; no product backend, database or shared identity is used.
// Run: node web-ui/src/DataLoad.browser.mjs [result.json]
import assert from "node:assert/strict";
import {
  inspectImportOutcome,
  inspectScopeSwitch,
} from "../../tests/ui_ux_transfer_flow_study.mjs";
import { fieldContrast } from "../../tests/ui_ux_field_contrast.mjs";
import { nativeZoomBrowser } from "../../tests/browser_native_zoom.mjs";
import { measureImportPreparation } from "../../tests/ui_ux_import_responsiveness.mjs";
import { measureImportCorrection } from "../../tests/ui_ux_import_correction.mjs";
import { measurePreparedSourceEdit } from "../../tests/ui_ux_import_source_edit.mjs";
import { createServer as createHttpServer } from "node:http";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  rm,
  writeFile,
  readFile,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve, sep, extname } from "node:path";
import { fileURLToPath } from "node:url";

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
const cacheDir = await mkdtemp(resolve(tmpdir(), "openepm-import-review-"));
const compiled = Boolean(process.env.OPEN_EPM_UX_COMPILED);
const diagnosticsStudy = Boolean(process.env.OPEN_EPM_UX_IMPORT_DIAGNOSTICS);
const correctSourceStudy = Boolean(
  process.env.OPEN_EPM_UX_IMPORT_CORRECT_SOURCE,
);
const diagnosticsBaseline = Boolean(process.env.OPEN_EPM_UX_IMPORT_BASELINE);
const pointerRecovery = Boolean(process.env.OPEN_EPM_UX_IMPORT_POINTER);
const dist = process.env.OPEN_EPM_UX_COMPILED_DIR
  ? resolve(process.env.OPEN_EPM_UX_COMPILED_DIR)
  : resolve(webRoot, "dist");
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
      configLoader: "runner",
      server: { host: "127.0.0.1", port: 0 },
      clearScreen: false,
      logLevel: "error",
    });
const application = {
  workspaceId: "fixture",
  applicationId: "import",
  name: "Import fixture",
  status: "Active",
  kind: "blank",
};
const inputRejections = {
  format: "openepm-csv-input-rejections-v1",
  phase: "before_chunk_write",
  httpStatus: 400,
  firstDispatchOnly: true,
  priorUncertainty: "retain_original",
  changedInput: "new_admission",
  codes: ["SOURCE_AMOUNT_INVALID", "SOURCE_DUPLICATE_COORDINATE"],
};
const batchId = "b".repeat(32),
  digest = "d".repeat(64),
  requestId = "1".repeat(32);
const catalog = {
  applicationAccess: {
    role: "Administrator",
    workspaceAdministrator: false,
    issuer: "fixture",
    subjectId: "operator",
  },
  enabledCapabilities: [],
  functions: Object.fromEntries(
    [
      "facts.source.begin",
      "facts.source.csv.append",
      "facts.source.seal",
      "facts.source.manifest.attach",
      "facts.source.preview",
      "facts.source.staging.read",
      "facts.transfer.import.request",
      "facts.transfer.import.read",
      "facts.transfer.import.diagnostics.read",
      "application.operation.receipt.read",
    ].map((name) => [name, {}]),
  ),
  revisions: { metadata: 7, data: 9, policy: 1, security: 1, commit: 12 },
};
catalog.functions["facts.source.csv.append"] = { inputRejections };
const sourcePaths = [
  "../../tests/ui_ux_transfer_flow_study.mjs",
  "../../tests/ui_ux_import_responsiveness.mjs",
  "../../tests/ui_ux_import_correction.mjs",
  "../../tests/ui_ux_import_source_edit.mjs",
  "../../tests/export_bundle_fixture.mjs",
  "TransferScope.tsx",
  "DataLoad.tsx",
  "import-source.ts",
  "import-source-work.ts",
  "import-preparation.ts",
  "import-bundle.worker.ts",
  "ImportDiagnostics.tsx",
  "data-transfer-action.ts",
  "useTransferStatusObserver.ts",
  "data-workspaces.css",
  "import-workspace.css",
  "import-change-review.css",
  "ImportChangeReview.tsx",
  "ImportCorrectionEditor.tsx",
  "metadata-text.tsx",
  "ReceiptInspector.tsx",
  "api.ts",
  "App.tsx",
  "CapabilityArea.tsx",
  "unsaved-work.ts",
  "DataLoad.browser.mjs",
  "styles.css",
];
const sourceManifest = async () =>
  Promise.all(
    sourcePaths.map(async (name) => ({
      path: "web-ui/src/" + name,
      sha256: createHash("sha256")
        .update(await readFile(resolve(webRoot, "src", name)))
        .digest("hex"),
    })),
  );
const capturedSource = await sourceManifest();
async function compiledManifest(dir = dist) {
  const files = {};
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = resolve(dir, item.name);
    if (item.isDirectory()) Object.assign(files, await compiledManifest(path));
    else
      files[path.slice(dist.length + 1)] = createHash("sha256")
        .update(await readFile(path))
        .digest("hex");
  }
  return files;
}
const compiledFilesBefore = compiled ? await compiledManifest() : null;
const nativeZoom = Number(process.env.OPEN_EPM_UX_NATIVE_ZOOM || 0);
if (nativeZoom && ![2, 4].includes(nativeZoom))
  throw new Error("INVALID_NATIVE_ZOOM");
const screenshotDir = process.env.OPEN_EPM_UX_SCREENSHOT_DIR;
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
const report = {
  startedAt: new Date().toISOString(),
  sourceFiles: capturedSource,
  compiledFilesBefore,
  method:
    "Real Chromium App/CapabilityArea/DataLoad; all API calls intercepted with isolated in-memory fixtures. No server publication claimed.",
  compiled: Boolean(process.env.OPEN_EPM_UX_COMPILED),
  screenshots: [],
  zoom: [],
  accessibility: [],
  pageErrors: [],
  unknownApi: [],
  cases: [],
};
const json = (value, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(value),
});
function pauseResponse() {
  const request = Promise.withResolvers();
  const response = Promise.withResolvers();
  return {
    requested: request.promise,
    hold: () => {
      request.resolve();
      return response.promise;
    },
    release: response.resolve,
  };
}
let browser;
try {
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = nativeZoom
    ? await nativeZoomBrowser(chromium, cacheDir, nativeZoom)
    : await chromium.launch({ headless: true });
  report.browserVersion = browser.version();
  for (const width of (process.env.OPEN_EPM_UX_VIEWPORTS || "650,1280")
    .split(",")
    .map(Number)) {
    const context = await browser.newContext({
      viewport: nativeZoom
        ? { width: 1280 / nativeZoom, height: 800 / nativeZoom }
        : { width, height: 1000 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const capture = async (name) => {
      if (!screenshotDir) return;
      if (
        nativeZoom &&
        ["changes", "completed", "ready-for-review"].includes(name)
      )
        await page.locator(".data-load-review").scrollIntoViewIfNeeded();
      else if (nativeZoom && name === "correction")
        await page
          .getByRole("textbox", { name: "Rejected and remaining CSV" })
          .scrollIntoViewIfNeeded();
      else await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(250);
      const path = resolve(screenshotDir, `import-${name}-${width}.png`);
      if (nativeZoom) await browser.screenshot(page, path);
      else
        await page.screenshot({
          path,
          fullPage: false,
          animations: "disabled",
        });
      report.screenshots.push({
        name,
        width,
        ...(process.env.OPEN_EPM_UX_FIELD_CONTRAST
          ? { fieldContrast: await fieldContrast(page) }
          : {}),
        geometry: await page.evaluate(() => {
          const rail = document.querySelector(".sidebar");
          return {
            pageWidth: document.documentElement.clientWidth,
            contentWidth: document.documentElement.scrollWidth,
            railWidth: rail?.getBoundingClientRect().width,
            railClass: rail?.className,
            railAnimations: rail?.getAnimations().map((animation) => ({
              state: animation.playState,
              time: animation.currentTime,
              frames: animation.effect?.getKeyframes(),
            })),
            railStyle: rail
              ? {
                  width: getComputedStyle(rail).width,
                  minWidth: getComputedStyle(rail).minWidth,
                  maxWidth: getComputedStyle(rail).maxWidth,
                  transition: getComputedStyle(rail).transition,
                  transform: getComputedStyle(rail).transform,
                }
              : null,
            shellClass: document.querySelector(".shell")?.className,
          };
        }),
      });
    };
    page.on("pageerror", (error) => report.pageErrors.push(error.message));
    let admissionCount = 0,
      publicationAdmissions = 0;
    const publications = [];
    const staging = [];
    const stagingReads = [];
    const previews = [];
    const reads = [];
    const receiptReads = [];
    const diagnosticReads = [];
    const pausedStage = pauseResponse();
    const pausedRecovery = pauseResponse();
    const pausedPreview = pauseResponse();
    const pausedPublication = pauseResponse();
    const pausedStatus = pauseResponse();
    const pausedReceiptDenial = pauseResponse();
    const lostStage =
      width === 650
        ? "facts.source.csv.append"
        : "facts.source.manifest.attach";
    const withCorrection = width === 1280;
    let lostStaging = false;
    let clockOffsetMs = 0;
    let securityRevision = 1;
    let refusePreviewForAccess = false;
    let largeContent = false;
    const longText =
      "The forecast includes the renewal of the multi-country services agreement, phased hiring in the second quarter and the reduction in discretionary travel. ".repeat(
        3,
      ) +
      "\nOwner note: retain the exact wording, including this second paragraph.";
    const previewAccessMessage =
      "Access changed while preparing the import preview. Refresh the application and preview again under current access.";
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const path = url.pathname,
        body = route.request().postDataJSON();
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
      if (path === "/api/catalog")
        return route.fulfill(
          json({
            ...catalog,
            revisions: { ...catalog.revisions, security: securityRevision },
          }),
        );
      if (
        path === "/api/read" &&
        body?.program?.function === "application.operation.receipt.read"
      ) {
        receiptReads.push({ securityRevision, body });
        if (securityRevision === 2) {
          await pausedReceiptDenial.hold();
          return route.fulfill(
            json(
              {
                code: "APPLICATION_GRANT_REQUIRED",
                message: "private outcome detail",
              },
              403,
            ),
          );
        }
        return route.fulfill(
          json({
            result: {
              operationId: batchId,
              actorId: "fixture-publisher",
              commandDigest: "a".repeat(64),
              committedRevision: 13,
              committedAt: "2026-11-19T00:00:00Z",
              outcome: {
                setCount: securityRevision === 1 ? 501 : 702,
                batchId,
              },
            },
          }),
        );
      }
      if (path === "/api/tasks")
        return route.fulfill(
          json({ tasks: [], nextSequence: 0, hasMore: false }),
        );
      if (path === "/api/operation-admission") {
        admissionCount++;
        if (body.program.function === "facts.transfer.import.request")
          publicationAdmissions++;
        return route.fulfill(
          json({
            operationId: `oa1_zz_${admissionCount.toString(16).repeat(32)}_${"A".repeat(43)}`,
            expiresAt: Math.floor((Date.now() + clockOffsetMs) / 1000) + 900,
            intentDigest: "a".repeat(64),
          }),
        );
      }
      if (path === "/api/source-load") {
        const status = body.program.function === "facts.source.staging.read";
        const original = status
          ? staging.find(
              (packet) =>
                packet.idempotencyKey === body.program.arguments.operationId,
            )
          : body;
        if (status) {
          assert.deepEqual(
            body.program.arguments.originalProgram,
            original.program,
          );
          assert.equal(body.idempotencyKey, undefined);
          stagingReads.push(body);
          await pausedRecovery.hold();
        }
        const fn = original.program.function;
        if (
          !status &&
          [
            "facts.source.begin",
            "facts.source.csv.append",
            "facts.source.seal",
            "facts.source.manifest.attach",
          ].includes(fn)
        ) {
          staging.push(body);
          if (
            fn === "facts.source.csv.append" &&
            body.program.arguments.csvText.includes(",wrong,")
          )
            return route.fulfill(json({ error: "SOURCE_AMOUNT_INVALID" }, 400));
          if (fn === lostStage && !lostStaging) {
            lostStaging = true;
            return route.abort("connectionreset");
          }
        }
        let result;
        if (fn === "facts.source.begin") {
          await pausedStage.hold();
          result = {
            batchId,
            status: "staging",
            rowCount: 0,
            contentDigest: digest,
            duplicate: false,
          };
        } else if (fn === "facts.source.csv.append")
          result = {
            batchId,
            chunkIndex: 0,
            rowCount: 3,
            contentDigest: digest,
            duplicate: false,
          };
        else if (fn === "facts.source.seal")
          result = {
            batchId,
            status: "ready",
            rowCount: 3,
            contentDigest: digest,
          };
        else if (fn === "facts.source.manifest.attach")
          result = {
            batchId,
            requestKey: original.idempotencyKey,
            schemaVersion: "openepm.typed-csv.v1",
            contentDigest: digest,
            manifestDigest: "e".repeat(64),
          };
        else if (fn === "facts.source.preview") {
          previews.push(body);
          if (refusePreviewForAccess) {
            return route.fulfill(
              json(
                {
                  code: "SOURCE_PREVIEW_AUTHORIZATION_STALE",
                  message: previewAccessMessage,
                  details: {},
                },
                409,
              ),
            );
          }
          await pausedPreview.hold();
          result = {
            batchId,
            contentDigest: digest,
            previewToken: "original-review",
            setCount: 3,
            clearCount: 0,
            review: {
              format: "openepm-source-change-review-v1",
              mode: "merge",
              scopeMembers: {},
              scopeAll: true,
              periodSelection: null,
              metadataRevision: 7,
              dataRevision: 9,
              commitRevision: 12,
              sampleLimitPerAction: 20,
              setsComplete: true,
              clearsComplete: true,
              readRestricted: false,
              examples: [
                {
                  action: "set",
                  members: { Account: "Revenue" },
                  valueKind: "numeric",
                  sourceRef: "row1",
                  before: { present: false },
                  after: { present: true, amount: "0.00000000" },
                },
                {
                  action: "set",
                  members: { Account: "Comment" },
                  valueKind: "text",
                  sourceRef: "row2",
                  before: largeContent
                    ? { present: true, text: longText }
                    : { present: false },
                  after: { present: true, text: "" },
                },
                {
                  action: "set",
                  members: { Account: "Cost" },
                  valueKind: "detail",
                  sourceRef: "row3",
                  before: { present: false },
                  after: {
                    present: true,
                    amount: "100.00000001",
                    items: [{ description: "Travel", amount: "100.00000001" }],
                  },
                },
              ],
            },
          };
          if (diagnosticsStudy && previews.length === 2)
            result.diagnostics = {
              artifactId: "6".repeat(32),
              errorCount: 4,
              warningCount: 1,
            };
          if (previews.length === 1) {
            if (width === 650) {
              result.setCount = 4;
              result.review.setsComplete = false;
            } else {
              result.review.examples[0].members = { FormerAccount: "Revenue" };
            }
          }
        } else if (fn === "facts.transfer.import.diagnostics.read") {
          assert.deepEqual(body.program.arguments, {
            artifactId: "6".repeat(32),
          });
          assert.equal(body.confirmed, undefined);
          diagnosticReads.push(body);
          result = {
            artifactId: "6".repeat(32),
            expired: false,
            artifact: {
              contractVersion: "openepm-source-import-diagnostics-v1",
              omittedCount: 2,
              diagnostics: [
                {
                  severity: "error",
                  code: "UNKNOWN_MEMBER",
                  rowIndex: 2,
                  field: "Account",
                  coordinate: {
                    Account: "SERVICE_REVENUE_INTERNATIONAL_LONG_MEMBER_CODE",
                    Department: "Central operations",
                    Entity: "International services — Northern Europe",
                  },
                  message: "A coordinate member cannot be resolved.",
                },
                {
                  severity: "error",
                  code: "ROW_OUTSIDE_SCOPE",
                  rowIndex: 3,
                  field: "Department",
                  coordinate: {
                    Account: "Costs",
                    Department: "External operations",
                  },
                  message:
                    "The resolved coordinate is outside the declared transfer scope.",
                },
                {
                  severity: "warning",
                  code: "DIAGNOSTICS_TRUNCATED",
                  message:
                    "Additional diagnostics were omitted by configured response bounds.",
                },
              ],
            },
          };
        } else if (fn === "facts.transfer.import.request") {
          publications.push(body);
          assert.equal(publications.length, 1);
          await pausedPublication.hold();
          return route.abort("connectionreset");
        } else if (
          fn === "facts.transfer.import.read" &&
          body.program.arguments.operationId
        ) {
          assert.deepEqual(body.program.arguments, {
            operationId: publications[0].idempotencyKey,
          });
          result = {
            requestId,
            batchId,
            status: "Accepted",
            claimGeneration: 0,
            cancelRequested: false,
            result: null,
            errorCode: null,
          };
        } else if (fn === "facts.transfer.import.read") {
          reads.push(body);
          await pausedStatus.hold();
          result = {
            requestId,
            batchId,
            status: "Completed",
            claimGeneration: 1,
            cancelRequested: false,
            errorCode: null,
            result: {
              batchId,
              mode: "merge",
              setCount: 3,
              clearCount: 0,
              changedCount: 3,
              committedRevision: 13,
              contentDigest: digest,
            },
          };
        } else {
          report.unknownApi.push({ path, fn });
          return route.fulfill(json({ error: "FIXTURE_UNAVAILABLE" }, 400));
        }
        return route.fulfill(
          json({
            result: status ? { originalFunction: fn, outcome: result } : result,
          }),
        );
      }
      report.unknownApi.push({ path, fn: body?.program?.function });
      return route.fulfill(json({ error: "FIXTURE_UNAVAILABLE" }, 400));
    });
    await page.goto(
      base + "/#/data?section=import&workspace=fixture&application=import",
    );
    await page.getByRole("heading", { name: "Import CSV data" }).waitFor();
    if (nativeZoom) report.zoom.push(await browser.apply(page));
    if (process.env.OPEN_EPM_UX_SOURCE_EDIT_TIMING) {
      report.cases.push(await measurePreparedSourceEdit(page));
      assert.equal(staging.length, 0);
      assert.equal(publications.length, 0);
      await context.close();
      continue;
    }
    if (process.env.OPEN_EPM_UX_IMPORT_CORRECTION_TIMING) {
      report.cases.push(await measureImportCorrection(page));
      assert.equal(staging.length, 0);
      assert.equal(publications.length, 0);
      await context.close();
      continue;
    }
    if (process.env.OPEN_EPM_UX_IMPORT_RESPONSIVENESS) {
      report.cases.push(await measureImportPreparation(page));
      assert.equal(staging.length, 0);
      assert.equal(publications.length, 0);
      await context.close();
      continue;
    }
    if (process.env.OPEN_EPM_UX_FILE_ENCODING) {
      await page
        .getByLabel("Choose CSV or Open EPM export bundle")
        .setInputFiles({
          name: "planning.csv",
          mimeType: "text/csv",
          buffer: Buffer.concat([
            Buffer.from(
              "axis.Account,literalType,value,sourceRef\nComment,TextLiteral,caf",
            ),
            Buffer.from([0xe9]),
            Buffer.from(",source\n"),
          ]),
        });
      const error = page.getByText(
        "This CSV file contains invalid UTF-8 text. Save it as CSV UTF-8 and choose it again.",
        { exact: true },
      );
      await error.waitFor();
      const geometry = await error.evaluate((node) => {
        const r = node.getBoundingClientRect();
        return {
          top: r.top,
          bottom: r.bottom,
          height: innerHeight,
          inViewport: r.top >= 0 && r.bottom <= innerHeight,
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: innerWidth,
          fontSize: Number.parseFloat(getComputedStyle(node).fontSize),
        };
      });
      assert.equal(staging.length, 0);
      assert.equal(publications.length, 0);
      assert.equal(
        geometry.inViewport,
        true,
        "File error must be visible beside the chooser",
      );
      assert.equal(geometry.documentWidth, geometry.viewportWidth);
      assert.ok(geometry.fontSize >= 13, "Use readable shared error text");
      assert.equal(
        await page
          .getByLabel("Choose CSV or Open EPM export bundle")
          .getAttribute("aria-describedby"),
        await error.getAttribute("id"),
      );
      await capture("file-encoding");
      report.cases.push({
        width,
        invalidFileRejected: true,
        noEffectDispatched: true,
        geometry,
      });
      await context.close();
      continue;
    }
    const validCsv =
      'axis.Account,literalType,value,sourceRef\nRevenue,AmountLiteral,0.00000000,row1\nComment,TextLiteral,,row2\nCost,LineDetailLiteral,"[{""description"":""Travel"",""decimal"":""100.00000001""}]",row3';
    await page
      .getByLabel("UTF-8 CSV text")
      .fill(
        withCorrection ? validCsv.replace("0.00000000", "wrong") : validCsv,
      );
    await page.getByRole("button", { name: "Prepare pasted CSV" }).click();
    await page.getByText(/Prepared \d+ bytes/).waitFor();
    if (process.env.OPEN_EPM_UX_TRANSFER_FLOW === "final")
      await inspectScopeSwitch(page, capture, "Whole application scope");
    else await page.getByLabel("Whole application scope").check();

    const observedStates = [];
    const inspectPending = async (action, expected, count, paused) => {
      const origin = await action.elementHandle();
      await action.press("Enter");
      await paused.requested;
      const badge = page.locator(".data-load-journey .task-state");
      const observation = {
        focused: await origin.evaluate(
          (node) => document.activeElement === node,
        ),
        liveStatus: (await badge.getAttribute("role")) === "status",
        message: await badge.innerText(),
      };
      report.pendingObservation = observation;
      assert.deepEqual(observation, {
        focused: true,
        liveStatus: true,
        message: expected,
      });
      const before = count();
      await page.keyboard.press("Enter");
      assert.equal(count(), before);
      paused.release();
      observedStates.push(observation);
      delete report.pendingObservation;
      return origin;
    };
    await capture("source-target");
    await inspectPending(
      page.getByRole("button", { name: "Validate input" }),
      "Validating input…",
      () => staging.length,
      pausedStage,
    );
    if (withCorrection) {
      await page
        .getByText("CSV correction required", { exact: true })
        .waitFor();
      const rejected = page.getByRole("textbox", {
        name: "Rejected and remaining CSV",
      });
      await rejected.waitFor();
      await capture("correction");
      assert.match(
        await rejected.evaluate((field) =>
          (field.getAttribute("aria-describedby") || "")
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent || "")
            .join(" "),
        ),
        /SOURCE_AMOUNT_INVALID/,
      );
      await rejected.fill(validCsv);
      const correction = page.getByRole("button", {
        name: "Review corrected remainder",
      });
      const origin = await correction.elementHandle();
      await correction.press("Enter");
      await page
        .getByText("Staging ready to continue", { exact: true })
        .waitFor();
      assert.equal(
        await origin.evaluate((node) => document.activeElement === node),
        true,
      );
      assert.equal(await correction.isDisabled(), true);
      assert.equal(staging.length, 2);
      observedStates.push({
        focused: true,
        liveStatus: true,
        message: "CSV correction reviewed",
      });
      const continuation = page.getByRole("button", {
        name: "Continue original staging",
      });
      if (pointerRecovery) await continuation.click();
      else await continuation.press("Enter");
    }
    await page
      .getByRole("button", { name: "Retry connection", exact: true })
      .waitFor();
    clockOffsetMs += 3600_000;
    await page.evaluate(() => {
      const now = Date.now();
      Date.now = () => now + 3600_000;
    });
    await page
      .getByRole("button", { name: "Retry connection", exact: true })
      .click();
    const stagedRecovery = await inspectPending(
      page.getByRole("button", { name: "Check original staging status" }),
      "Checking the original staging step…",
      () => stagingReads.length,
      pausedRecovery,
    );
    const stagedStatus =
      lostStage === "facts.source.manifest.attach"
        ? "Staging complete"
        : "Staging ready to continue";
    if (lostStage !== "facts.source.manifest.attach")
      await page.getByText(stagedStatus, { exact: true }).waitFor();
    else await pausedPreview.requested;
    assert.equal(
      await stagedRecovery.evaluate((node) => document.activeElement === node),
      true,
    );
    assert.equal(await stagedRecovery.getAttribute("aria-disabled"), "true");
    if (lostStage !== "facts.source.manifest.attach") {
      const continuation = page.getByRole("button", {
        name: "Continue original staging",
      });
      if (pointerRecovery) await continuation.click();
      else await continuation.press("Enter");
    }
    await page.getByRole("button", { name: "Preview exact changes" }).waitFor();
    const submitted = staging.filter(
      (body) => body.program.function === lostStage,
    );
    assert.equal(submitted.length, 1);
    assert.equal(stagingReads.length, 1);
    assert.deepEqual(stagingReads[0].program.arguments, {
      operationId: submitted[0].idempotencyKey,
      originalProgram: submitted[0].program,
    });
    assert.equal(
      staging.filter((body) => body.program.function === "facts.source.begin")
        .length,
      1,
    );
    const stageAdmissions = withCorrection ? 5 : 4;
    assert.equal(admissionCount, stageAdmissions);
    if (withCorrection) {
      const [denied, continued] = staging.filter(
        (body) => body.program.function === "facts.source.csv.append",
      );
      assert.notEqual(denied.idempotencyKey, continued.idempotencyKey);
      assert.equal(
        denied.program.arguments.batchId,
        continued.program.arguments.batchId,
      );
    }
    assert.equal(await page.getByLabel("UTF-8 CSV text").isDisabled(), true);
    await capture("ready-for-review");
    await pausedPreview.requested;
    assert.equal(
      previews.length,
      1,
      "The completed input automatically loads exactly one preview",
    );
    assert.equal(publications.length, 0);
    const previewButton = page.getByRole("button", {
      name: "Preview exact changes",
    });
    await previewButton.focus();
    const previewAction = await previewButton.elementHandle();
    await page.keyboard.press("Enter");
    assert.equal(
      previews.length,
      1,
      "Pending automatic preview cannot be duplicated",
    );
    pausedPreview.release();
    const previewFault =
      width === 650
        ? "The preview set count does not match the sealed row count."
        : "A change example does not match the selected fact dimensions.";
    await page.getByRole("alert").filter({ hasText: previewFault }).waitFor();
    assert.equal(
      await page
        .getByRole("region", { name: "Import change examples" })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "Import changes" })
        .getAttribute("aria-disabled"),
      "true",
    );
    assert.equal(previews.length, 1);
    assert.equal(publications.length, 0);
    await previewAction.press("Enter");
    await page.getByText("Empty text (present)", { exact: true }).waitFor();
    assert.equal(previews.length, 2);
    assert.deepEqual(previews[0], previews[1]);
    assert.equal(
      staging.filter(({ program }) => program.function === "facts.source.seal")
        .length,
      1,
    );
    assert.equal(
      await previewAction.evaluate((node) => document.activeElement === node),
      true,
    );
    assert.equal(
      await page.getByRole("cell", { name: "0.00000000", exact: true }).count(),
      1,
    );
    assert.equal(
      await page.getByRole("cell", { name: "Absent", exact: true }).count(),
      3,
    );
    await capture("changes");
    if (diagnosticsStudy) {
      assert.equal(
        await page
          .getByRole("button", { name: "Import changes", exact: true })
          .getAttribute("aria-disabled"),
        "true",
      );
      if (diagnosticsBaseline) {
        assert.equal(diagnosticReads.length, 0);
        await capture("problems-hidden");
        await page
          .getByRole("button", {
            name: "Read validation diagnostics",
            exact: true,
          })
          .click();
      }
      await page
        .getByText("A coordinate member cannot be resolved.", { exact: true })
        .waitFor();
      assert.equal(diagnosticReads.length, 1);
      if (!diagnosticsBaseline) {
        await page
          .getByRole("button", { name: "Warnings (1)", exact: true })
          .click();
        assert.equal(
          await page
            .getByText("A coordinate member cannot be resolved.", {
              exact: true,
            })
            .count(),
          0,
        );
        await page
          .getByRole("button", { name: "All messages (3)", exact: true })
          .click();
        await page
          .getByRole("searchbox", {
            name: "Find validation messages",
            exact: true,
          })
          .fill("INTERNATIONAL_LONG");
        assert.equal(
          await page
            .getByText(
              "The resolved coordinate is outside the declared transfer scope.",
              { exact: true },
            )
            .count(),
          0,
        );
        await page.getByText("Message details", { exact: true }).click();
        await page
          .getByText("SERVICE_REVENUE_INTERNATIONAL_LONG_MEMBER_CODE", {
            exact: true,
          })
          .waitFor();
        await page
          .getByRole("searchbox", {
            name: "Find validation messages",
            exact: true,
          })
          .fill("");
        assert.equal(
          diagnosticReads.length,
          1,
          "Local triage must not refetch the artifact",
        );
        await page
          .getByRole("region", { name: "Validation messages", exact: true })
          .scrollIntoViewIfNeeded();
      } else
        await page
          .getByRole("table", {
            name: "CSV validation diagnostics",
            exact: true,
          })
          .scrollIntoViewIfNeeded();
      const diagnosticsPath = resolve(
        screenshotDir,
        `import-problems-${width}.png`,
      );
      if (nativeZoom) await browser.screenshot(page, diagnosticsPath);
      else
        await page.screenshot({
          path: diagnosticsPath,
          fullPage: false,
          animations: "disabled",
        });
      report.screenshots.push({
        name: "validation-problems",
        width,
        path: diagnosticsPath,
      });
    }
    if (correctSourceStudy) {
      const before = staging.length;
      await page
        .getByRole("button", { name: "Edit source", exact: true })
        .click();
      const input = page.getByRole("textbox", {
        name: "UTF-8 CSV text",
        exact: true,
      });
      await input.waitFor();
      assert.equal(await input.inputValue(), validCsv);
      assert.equal(await input.isEnabled(), true);
      assert.equal(
        await input.evaluate((node) => document.activeElement === node),
        true,
      );
      assert.equal(
        await page
          .getByRole("region", { name: "Validation messages", exact: true })
          .count(),
        0,
      );
      assert.equal(
        await page
          .getByRole("button", { name: "Import changes", exact: true })
          .count(),
        0,
      );
      assert.equal(
        await page
          .getByRole("button", { name: "Validate input", exact: true })
          .getAttribute("aria-disabled"),
        "true",
      );
      assert.equal(staging.length, before);
      assert.equal(publications.length, 0);
      await input.scrollIntoViewIfNeeded();
      const path = resolve(
        screenshotDir,
        `import-source-correction-${width}.png`,
      );
      if (nativeZoom) await browser.screenshot(page, path);
      else
        await page.screenshot({
          path,
          fullPage: false,
          animations: "disabled",
        });
      report.cases.push({
        width,
        sourceCorrection: {
          retainedCsv: true,
          focusedEditableSource: true,
          oldPreviewRemoved: true,
          noNewEffects: true,
          requiresNewPreparation: true,
        },
      });
      await context.close();
      continue;
    }
    const frame = report.screenshots.findLast(
      (entry) => entry.name === "changes",
    )?.geometry;
    if (!nativeZoom && width === 1280)
      assert.ok(
        Math.abs(
          frame.railWidth -
            (frame.shellClass.includes("collapsed") ? 112 : 220),
        ) < 1,
        "Desktop navigation retains its usable width",
      );
    assert.equal(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
      true,
      "Only the comparison table may scroll horizontally",
    );
    await page.addScriptTag({
      path: resolve(webRoot, "node_modules/axe-core/axe.min.js"),
    });
    const accessibility = await page.evaluate(async () => {
      const result = await axe.run(
        document.querySelector(".data-load-journey"),
        { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } },
      );
      return result.violations.map(({ id, impact, nodes }) => ({
        id,
        impact,
        targets: nodes.map(({ target }) => target),
      }));
    });
    report.accessibility.push({ width, nativeZoom, violations: accessibility });
    if (!diagnosticsBaseline) assert.deepEqual(accessibility, []);
    await page.getByText("Supporting detail items", { exact: true }).click();
    assert.equal(
      await page.getByText("Travel: 100.00000001", { exact: true }).isVisible(),
      true,
    );
    refusePreviewForAccess = true;
    await previewAction.press("Enter");
    await page
      .getByRole("alert")
      .filter({ hasText: previewAccessMessage })
      .waitFor();
    assert.equal(
      await page
        .getByRole("region", { name: "Import change examples" })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "Import changes" })
        .getAttribute("aria-disabled"),
      "true",
    );
    assert.equal(publications.length, 0);
    assert.equal(previews.length, 3);
    refusePreviewForAccess = false;
    await previewAction.press("Enter");
    await page.getByText("Empty text (present)", { exact: true }).waitFor();
    assert.equal(previews.length, 4);
    assert.deepEqual(previews[2], previews[3]);
    assert.equal(
      staging.filter(({ program }) => program.function === "facts.source.seal")
        .length,
      1,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "Import changes" })
        .getAttribute("aria-disabled"),
      null,
    );
    largeContent = true;
    await previewAction.press("Enter");
    const textToggle = page.getByRole("button", {
      name: /^Read full text: Before change · /,
    });
    await textToggle.waitFor();
    const longValue = textToggle.locator("..");
    const textContent = longValue.locator(".metadata-text-content");
    assert.equal(await textContent.textContent(), longText);
    await textToggle.press("Enter");
    const reader = page.getByRole("dialog", { name: "Full text" });
    assert.equal(
      await reader.getByRole("region", { name: "Text value" }).textContent(),
      longText,
    );
    if (screenshotDir) {
      const path = resolve(screenshotDir, `import-long-text-${width}.png`);
      if (nativeZoom) await browser.screenshot(page, path);
      else
        await page.screenshot({
          path,
          fullPage: false,
          animations: "disabled",
        });
    }
    await reader.getByRole("button", { name: "Close", exact: true }).click();
    assert(await textToggle.evaluate((e) => e === document.activeElement));
    assert.equal(previews.length, 5);
    assert.equal(publications.length, 0);

    await inspectPending(
      page.getByRole("button", { name: "Import changes" }),
      "Submitting import…",
      () => publications.length,
      pausedPublication,
    );
    await page
      .getByText("Publication outcome unknown", { exact: true })
      .waitFor();
    assert.equal(await page.getByLabel("UTF-8 CSV text").isDisabled(), true);
    // Advance the simulated admission clocks without waiting or creating a new intent.
    clockOffsetMs += 3600_000;
    await page.evaluate(() => {
      const now = Date.now();
      Date.now = () => now + 3600_000;
    });
    await page
      .getByRole("button", { name: "Retry connection", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Check original publication status" })
      .click();
    await page.getByText("Import accepted", { exact: true }).waitFor();
    assert.equal(publicationAdmissions, 1);
    assert.equal(publications.length, 1);
    const statusAction = await page.locator(":focus").elementHandle();
    await pausedStatus.requested;
    assert.equal(reads.length, 1);
    assert.equal(
      await page
        .getByText("Checking publication status…", { exact: true })
        .count(),
      0,
    );
    assert.equal(
      await statusAction.evaluate((node) => document.activeElement === node),
      true,
    );
    pausedStatus.release();
    await page.getByText("Import completed", { exact: true }).waitFor();
    await capture("completed");
    if (process.env.OPEN_EPM_UX_TRANSFER_FLOW)
      await inspectImportOutcome(page, capture, report);
    assert.equal(
      await statusAction.evaluate((node) => document.activeElement === node),
      true,
    );
    const openReceipt = page.getByRole("button", {
      name: "View publication outcome",
    });
    await openReceipt.press("Enter");
    const inspector = page.locator(".receipt-inspector");
    await inspector.getByText("501", { exact: true }).waitFor();
    const receiptHeading = inspector.getByRole("heading", {
      name: "Activity outcome",
    });
    assert.equal(
      await receiptHeading.evaluate((node) => node === document.activeElement),
      true,
    );
    const revalidate = async (revision) => {
      securityRevision = revision;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
    };
    await revalidate(2);
    await pausedReceiptDenial.requested;
    await inspector.getByText("Reading outcome…", { exact: true }).waitFor();
    assert.equal(await inspector.getByText("501", { exact: true }).count(), 0);
    pausedReceiptDenial.release();
    await inspector
      .getByRole("alert")
      .filter({ hasText: "Current access does not allow" })
      .waitFor();
    assert.equal(
      await inspector
        .getByText(/private outcome detail|fixture-publisher|501/)
        .count(),
      0,
    );
    await revalidate(3);
    await inspector.getByText("702", { exact: true }).waitFor();
    assert.equal(await inspector.getByRole("alert").count(), 0);
    await inspector.getByRole("button", { name: "Close" }).press("Enter");
    assert.equal(
      await openReceipt.evaluate((node) => node === document.activeElement),
      true,
    );
    // The Vite development app mounts each new read under React StrictMode.
    const attemptsPerRevision = [1, 2, 3].map(
      (revision) =>
        receiptReads.filter((read) => read.securityRevision === revision)
          .length,
    );
    assert.ok(attemptsPerRevision.every((count) => count >= 1 && count <= 2));
    for (const { body } of receiptReads) {
      assert.deepEqual(body, {
        workspaceId: "fixture",
        applicationId: "import",
        program: {
          languageVersion: 2,
          function: "application.operation.receipt.read",
          arguments: { operationId: batchId },
        },
      });
    }
    report.cases.push({
      width,
      recoveryInput: pointerRecovery ? "pointer" : "keyboard",
      exactPresenceAndDetail: "passed",
      explicitReviewGate: "passed",
      invalidPreviewPreservedSealedInput: previewFault,
      stagingReplay: {
        lostStep: lostStage,
        exactOriginalPacket: "passed",
        beginCount: 1,
        stageAdmissions,
        rejectedInputCorrected: withCorrection,
        inputFrozenUntilPublication: "passed",
      },
      originalStatusReadAfterClientExpiry: "passed",
      acceptedToCompleted: "passed",
      publicationAdmissions,
      diagnosticReads,
      observedStates,
      previewAuthorization: {
        oldExamplesCleared: true,
        publicationRemainedDisabled: true,
        freshPreviewKeptSealedBatch: true,
      },
      outcomeRevalidation: {
        clearedWhileReading: true,
        currentDenialWithoutPriorDetails: true,
        regrantLoadsNewOutcome: true,
        exactScopedReadAttempts: attemptsPerRevision,
        focusReturnedToOrigin: true,
      },
    });
    await context.close();
  }
  assert.deepEqual(report.unknownApi, []);
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(
    await sourceManifest(),
    capturedSource,
    "Source changed during rendered qualification",
  );
  report.compiledFilesAfter = compiled ? await compiledManifest() : null;
  assert.deepEqual(report.compiledFilesAfter, compiledFilesBefore);
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = error.message;
  report.body = await browser
    ?.contexts()
    .at(-1)
    ?.pages()
    .at(-1)
    ?.locator("body")
    .innerText();
  throw error;
} finally {
  await browser?.close();
  await server.close();
  await rm(cacheDir, { recursive: true, force: true });
  report.cleanup = {
    browserClosed: true,
    serverClosed: true,
    temporaryCacheRemoved: true,
    sharedBackendUsed: false,
  };
  if (process.argv[2])
    await writeFile(process.argv[2], JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
