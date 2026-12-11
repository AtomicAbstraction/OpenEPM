// Actual shared step-results and job inspector; only loopback fixture reads.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeZoomBrowser } from "../../tests/browser_native_zoom.mjs";
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(webRoot, "..");
const require = createRequire(import.meta.url);
let playwright, expect;
try {
  playwright = require("playwright");
  ({ expect } = require("playwright/test"));
} catch {
  const path = resolve(
    execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim(),
    "playwright",
  );
  playwright = require(path);
  ({ expect } = require(resolve(path, "test.js")));
}
const { createServer } = await import(
  resolve(webRoot, "node_modules/vite/dist/node/index.js")
);
const out = resolve(process.env.EPM_UI_INSPECTION_DIR);
const factor = Number(process.env.EPM_UI_ZOOM || "1");
assert.ok([1, 2, 4].includes(factor));
await mkdir(out, { recursive: true });
const scratch = await mkdtemp(resolve(tmpdir(), "openepm-step-inspection-"));
const digest = (value) => createHash("sha256").update(value).digest("hex");
const scope = { workspaceId: "fixture", applicationId: "step-inspection" };
const jobId = "b".repeat(32);
const catalog = {
  applicationAccess: {
    issuer: "fixture",
    subjectId: "operator",
    role: "Editor",
    authorizationModel: "legacy",
    workspaceAdministrator: false,
  },
  functions: {},
  enabledCapabilities: [],
  ownedJobOperations: ["read"],
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};
const workflow = {
  workflowId: "a".repeat(32),
  planDigest: "c".repeat(64),
  status: "failed",
  unitCount: 1,
  committedUnits: 0,
  remainingUnits: 1,
  checkpoints: [{ ordinal: 1, jobId, committed: false, receiptId: null }],
};
const entry = `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{WorkflowCheckpointEvidence}from'/src/WorkflowCheckpointEvidence.tsx';import'/src/styles.css';
const scope=${JSON.stringify(scope)},catalog=${JSON.stringify(catalog)},workflow=${JSON.stringify(workflow)};
function Fixture(){const[allowed,setAllowed]=useState(true);return React.createElement('main',{style:{padding:16}},
React.createElement('h1',null,'Forecast calculation'),
React.createElement('button',{onClick:()=>setAllowed(!allowed)},allowed?'Use group-assigned access':'Use direct application access'),
React.createElement(WorkflowCheckpointEvidence,{scope,catalog:{...catalog,applicationAccess:{...catalog.applicationAccess,authorizationModel:allowed?'legacy':'group_assignments'}},workflow,lineage:[{ordinal:1,unitName:'Calculate regional forecast and shared service allocation',function:'facts.numeric.transform',jobId:workflow.checkpoints[0].jobId,jobStatus:'failed',committed:false,receiptId:null,receiptRevision:null}]}));}
createRoot(document.getElementById('root')).render(React.createElement(Fixture));`;
const report = {
  completed: false,
  method:
    "Actual shared React components with synthetic API reads; no shared backend or participant research.",
  cases: [],
  nativeZoom: [],
  pageErrors: [],
  unexpectedApi: [],
  sourceFiles: [],
  cleanup: {},
};
for (const path of [
  "web-ui/src/WorkflowCheckpointEvidence.tsx",
  "web-ui/src/WorkflowCheckpointEvidence.browser.mjs",
  "web-ui/src/TaskJob.tsx",
  "web-ui/src/ReceiptInspector.tsx",
  "web-ui/src/CalculationFailure.tsx",
  "web-ui/src/python-authoring.ts",
  "web-ui/src/workflow-results.css",
  "web-ui/src/styles.css",
  "web-ui/src/api.ts",
  "tests/browser_native_zoom.mjs",
])
  report.sourceFiles.push({
    path,
    sha256: digest(await readFile(resolve(root, path))),
  });
const server = await createServer({
  root: webRoot,
  cacheDir: resolve(scratch, "cache"),
  server: { host: "127.0.0.1", port: 0 },
  logLevel: "error",
  plugins: [
    {
      name: "owned-step-inspection",
      enforce: "pre",
      resolveId(id) {
        if (id === "virtual:step-inspection") return "\0step-inspection";
      },
      load(id) {
        if (id === "\0step-inspection") return entry;
      },
    },
  ],
});
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0].replace(/\/$/, "");
  browser =
    factor === 1
      ? await playwright.chromium.launch({ headless: true })
      : await nativeZoomBrowser(playwright.chromium, scratch, factor);
  const sizes =
    factor === 1
      ? [
          { width: 1440, height: 1000 },
          { width: 390, height: 844 },
        ]
      : [{ width: 1440 / factor, height: 1000 / factor }];
  for (const viewport of sizes) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const reads = [];
    let denied = false;
    page.on("pageerror", (error) => report.pageErrors.push(String(error)));
    try {
      await page.route("**/step-inspection.html", async (route) => {
        const html = await server.transformIndexHtml(
          "/step-inspection.html",
          '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/@id/virtual:step-inspection"></script>',
        );
        await route.fulfill({ contentType: "text/html", body: html });
      });
      await page.route("**/api/**", (route) => {
        const request = route.request(),
          path = new URL(request.url()).pathname;
        if (path !== "/api/job" || request.method() !== "POST") {
          report.unexpectedApi.push(path);
          return route.fulfill({
            status: 400,
            json: { code: "UNEXPECTED_FIXTURE_CALL" },
          });
        }
        assert.deepEqual(request.postDataJSON(), { ...scope, jobId });
        reads.push({ path, body: request.postDataJSON(), denied });
        return route.fulfill({
          status: denied ? 403 : 200,
          contentType: "application/json",
          body: JSON.stringify(
            denied
              ? {
                  code: "JOB_UNAVAILABLE",
                  message:
                    "This job is unavailable in the current application context.",
                }
              : {
                  job_id: jobId,
                  status: "failed",
                  error_code: "NUMERIC_SEQUENCE_DIVISION_BY_ZERO",
                },
          ),
        });
      });
      await page.goto(base + "/step-inspection.html");
      if (factor !== 1) report.nativeZoom.push(await browser.apply(page));
      const inspect = page.getByRole("button", {
        name: "Inspect step 1",
        exact: true,
      });
      await inspect.focus();
      await inspect.press("Enter");
      const heading = page.getByRole("heading", {
        name: "Step 1",
        exact: true,
      });
      await expect(heading).toBeFocused();
      const cause = page.getByText("A calculation divided by zero.", {
        exact: true,
      });
      await expect(cause).toBeVisible();
      const actionFont = await page
        .getByRole("button", { name: "Check current job", exact: true })
        .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
      assert.ok(
        actionFont >= 12,
        "Job actions must retain the standard readable control size",
      );
      await expect(
        page.getByRole("button", { name: "Request cancellation", exact: true }),
      ).toHaveCount(0);
      await page
        .locator(".job-record p")
        .filter({ hasText: "Correct the denominator" })
        .scrollIntoViewIfNeeded();
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        true,
      );
      const file = `step-inspection-${viewport.width}-zoom${factor}.png`,
        path = resolve(out, file);
      let last,
        stable = false;
      for (let attempt = 0; attempt < 6; attempt++) {
        await page.evaluate(() => document.fonts.ready);
        if (factor === 1)
          await page.screenshot({ path, animations: "disabled" });
        else await browser.screenshot(page, path);
        const current = digest(await readFile(path));
        if (current === last) {
          stable = true;
          break;
        }
        last = current;
      }
      assert.ok(stable, "Viewport must settle before visual review");
      const close = page.getByRole("button", {
        name: "Close step inspection",
        exact: true,
      });
      await close.focus();
      await close.press("Enter");
      await expect(inspect).toBeFocused();
      const bounds = await inspect.boundingBox();
      assert.ok(
        bounds &&
          bounds.y >= 0 &&
          bounds.y + bounds.height <= viewport.height + 1,
      );
      assert.equal(reads.length, 1);
      denied = true;
      await inspect.press("Enter");
      await expect(page.getByRole("alert")).toContainText(
        "This job is unavailable",
      );
      await expect(cause).toHaveCount(0);
      await page
        .getByRole("button", {
          name: "Use group-assigned access",
          exact: true,
        })
        .click();
      await expect(inspect).toHaveCount(0);
      await expect(
        page.getByRole("region", { name: "Step 1 inspection", exact: true }),
      ).toHaveCount(0);
      assert.equal(reads.length, 2);
      report.cases.push({
        passed: true,
        viewport,
        screenshot: file,
        sha256: last,
        stableConsecutiveCaptures: 2,
        actionFont,
        keyboardReturn: true,
        returnBounds: bounds,
        deniedReadClearsCause: true,
        permissionWithdrawsInspection: true,
        noEffectRequests: true,
        reads,
      });
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.unexpectedApi, []);
  report.sourceChanged = false;
  for (const source of report.sourceFiles)
    assert.equal(
      digest(await readFile(resolve(root, source.path))),
      source.sha256,
    );
  report.completed = true;
} catch (error) {
  report.error = String(error.stack || error);
  throw error;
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
  await writeFile(
    resolve(out, "browser.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
}
