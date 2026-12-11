// Chromium qualification of program-schedule focus with isolated API fixtures.
// No authentication, backend publication or human usability study is claimed.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require("playwright");
} catch {
  playwright = require(
    resolve(
      execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim(),
      "playwright",
    ),
  );
}
const { createServer } = await import(
  resolve(webRoot, "node_modules/vite/dist/node/index.js")
);
const output = resolve(process.argv[2]);
const observing = process.argv.includes("--observe");
const refreshing = process.argv.includes("--refresh");
await mkdir(output, { recursive: true });
const cacheDir = await mkdtemp(resolve(tmpdir(), "openepm-program-schedule-"));
const token = (c) => c.repeat(64);
const app = {
  workspaceId: "owned-fixture",
  applicationId: "plan",
  name: "Forecast",
  status: "Active",
};
const catalog = {
  applicationAccess: {
    role: "Administrator",
    issuer: "fixture",
    subjectId: "owner",
    workspaceAdministrator: false,
  },
  enabledCapabilities: [],
  revisions: {
    metadata: 1,
    data: 1,
    policy: 1,
    security: 1,
    commit: 1,
    schemaEpoch: 414,
  },
  functions: Object.fromEntries(
    [
      "python.program.list",
      "python.program.read",
      "python.schedule.list",
      "python.schedule.read",
      "python.schedule.save",
      ...(refreshing
        ? [
            "python.schedule.run",
            "python.schedule.deactivate",
            "python.schedule.occurrence.list",
            "python.schedule.occurrence.read",
          ]
        : []),
      "execution.delegation.list",
      "execution.delegation.read",
      "security.application.subject.list",
      "security.identity.current.read",
    ].map((n) => [n, {}]),
  ),
};
const program = {
  programId: "forecast",
  stateToken: token("b"),
  sourceToken: token("c"),
  status: "Active",
  entryPoint: "build",
  environmentId: "approved",
  environmentStateToken: token("a"),
  sourceDigest: token("d"),
  declaredOutput: null,
};
const authority = {
  delegation_id: "forecast-runner",
  state_token: token("e"),
  status: "Active",
  issuer: "fixture",
  subject_id: "owner",
  operation_scope: ["python.program.build", "python.program.run"],
  valid_from: "2020-01-01T00:00:00Z",
  valid_until: "2099-01-01T00:00:00Z",
};
const schedule = {
  schedule_id: "nightly-forecast",
  state_token: token("f"),
  status: "Saved",
  program_id: program.programId,
  program_source_token: program.sourceToken,
  parameter_values: {},
  interval_seconds: 3600,
  first_due_at: "2030-01-01T01:00:00Z",
  catch_up_policy: "latest",
  max_catch_up: 1,
  delegation_id: authority.delegation_id,
  delegation_state_token: authority.state_token,
  last_due_at: null,
};
const operationId = `oa1_zz_${"7".repeat(32)}_${"A".repeat(43)}`;
const entry = `
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {CapabilityArea} from '/src/CapabilityArea.tsx';
import '/src/styles.css';
const initial=${JSON.stringify(catalog)},app=${JSON.stringify(app)};
function Fixture(){
 const [current,setCurrent]=useState(initial),[covered,setCovered]=useState(false),[selected,setSelected]=useState(app);
 window.changeApplication=()=>setSelected({...app,applicationId:'another',name:'Another application'});
 window.changeIdentity=()=>{window.refreshIdentity='another';setCurrent({...initial,applicationAccess:{...initial.applicationAccess,subjectId:'another'}})};
 return React.createElement(React.Fragment,null,
  React.createElement('button',{id:'elsewhere'},'Another workflow'),
  React.createElement('div',{inert:covered||undefined},React.createElement(CapabilityArea,{area:'rules',section:'python-schedules',index:0,app:selected,catalog:current,
   onRefreshCatalog:async()=>{
    setCovered(true);window.refreshStarted=true;
    const next=await new Promise((done)=>{window.releaseRefresh=()=>done({...initial,applicationAccess:{...initial.applicationAccess,subjectId:window.refreshIdentity||'owner'},revisions:{...initial.revisions,policy:2,commit:2}})});
    setCurrent(next);setCovered(false);return next;
   }
  })));
}
createRoot(document.getElementById('root')).render(React.createElement(Fixture));`;
const server = await createServer({
  root: webRoot,
  cacheDir,
  server: { host: "127.0.0.1", port: 0 },
  logLevel: "error",
  clearScreen: false,
  plugins: [
    {
      name: "owned-program-schedule",
      resolveId(id) {
        if (id === "virtual:program-schedule") return "\0program-schedule";
      },
      load(id) {
        if (id === "\0program-schedule") return entry;
      },
    },
  ],
});
const sources = [
  "CapabilityArea.tsx",
  "python-schedule-recovery.ts",
  "governed-effect-recovery.ts",
  "PythonSchedules.browser.mjs",
];
async function hashes() {
  return Object.fromEntries(
    await Promise.all(
      sources.map(async (n) => [
        n,
        createHash("sha256")
          .update(await readFile(resolve(webRoot, "src", n)))
          .digest("hex"),
      ]),
    ),
  );
}
const report = {
  passed: false,
  observing,
  refreshing,
  apiFixtures: true,
  sharedApplicationTouched: false,
  sourceBefore: await hashes(),
  cases: [],
  pageErrors: [],
};
let browser;
try {
  await server.listen();
  browser = await playwright.chromium.launch({ headless: true });
  report.browser = browser.version();
  const modes = refreshing
    ? [
        "open-failure",
        "current",
        "dirty",
        "during",
        "changed",
        "dirty-changed",
        "during-changed",
        "failure",
        "late-application",
        "late-identity",
        "unconfirmed",
      ]
    : ["same", "create", "moved", "other-application", "other-identity"];
  for (const mode of modes) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    let currentSchedule =
      mode === "create"
        ? null
        : { ...schedule, ...(refreshing ? { status: "Active" } : {}) };
    let reads = 0,
      runs = 0,
      releaseRead;
    let heldRead = false;
    await page.addInitScript(() => {
      window.focusCalls = [];
      const nativeFocus = HTMLElement.prototype.focus;
      HTMLElement.prototype.focus = function (...args) {
        const entry = {
          tag: this.tagName,
          id: this.id,
          text: this.textContent.slice(0, 50),
          inert: !!this.closest("[inert]"),
        };
        nativeFocus.apply(this, args);
        entry.received = document.activeElement === this;
        window.focusCalls.push(entry);
      };
    });
    const calls = [],
      unknown = [];
    page.on("pageerror", (error) => report.pageErrors.push(error.message));
    page.on("dialog", (dialog) => dialog.accept());
    await page.route("**/program-schedule.html", async (route) =>
      route.fulfill({
        contentType: "text/html",
        body: await server.transformIndexHtml(
          "/program-schedule.html",
          '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@id/virtual:program-schedule"></script></body></html>',
        ),
      }),
    );
    await page.route("**/api/**", async (route) => {
      const body = route.request().postDataJSON(),
        fn = body?.program?.function;
      const path = new URL(route.request().url()).pathname;
      calls.push({ path, body });
      const reply = (data, status = 200) =>
        route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify(data),
        });
      if (path === "/api/operation-admission")
        return reply({
          operationId,
          expiresAt: Math.floor(Date.now() / 1000) + 900,
          intentDigest: token("7"),
        });
      let result;
      switch (fn) {
        case "python.program.list":
          result = { programs: [program], nextAfterProgramId: null };
          break;
        case "python.program.read":
          result = {
            ...program,
            defined: true,
            parameterSchema: { type: "object" },
            sourceText: "def build(context, parameters): return Program()",
          };
          break;
        case "python.schedule.list":
          result = {
            schedules: currentSchedule ? [currentSchedule] : [],
            nextAfterScheduleId: null,
          };
          break;
        case "python.schedule.read":
          assert(currentSchedule);
          reads += 1;
          if (mode === "open-failure" && reads === 1)
            return reply(
              {
                code: "SERVICE_UNAVAILABLE",
                message: "Schedule read unavailable",
              },
              503,
            );
          result = { defined: true, schedule: currentSchedule };
          if (refreshing && reads === 2 && mode !== "open-failure") {
            heldRead = true;
            await new Promise((done) => {
              releaseRead = done;
            });
            if (mode === "failure")
              return reply(
                {
                  code: "SERVICE_UNAVAILABLE",
                  message: "Schedule read unavailable",
                },
                503,
              );
          }
          break;
        case "python.schedule.run":
          assert(refreshing);
          runs += 1;
          if (mode === "unconfirmed" && runs === 1)
            return reply({ message: "Reply interrupted" }, 502);
          if (mode.includes("changed"))
            currentSchedule = {
              ...currentSchedule,
              state_token: token("8"),
              interval_seconds: 14400,
            };
          result = {
            scheduleId: schedule.schedule_id,
            status: "Materialized",
            occurrenceId: "a".repeat(32),
            dueAt: "2030-01-01T01:00:00Z",
          };
          break;
        case "python.schedule.occurrence.list":
          result = {
            occurrences: runs
              ? [
                  {
                    occurrence_id: "a".repeat(32),
                    schedule_id: schedule.schedule_id,
                    due_at: "2030-01-01T01:00:00Z",
                    status: "published",
                  },
                ]
              : [],
            nextAfterOccurrenceId: null,
          };
          break;
        case "python.schedule.occurrence.read":
          result = {
            defined: true,
            occurrence: {
              occurrence_id: "a".repeat(32),
              schedule_id: schedule.schedule_id,
              due_at: "2030-01-01T01:00:00Z",
              status: "published",
            },
          };
          break;
        case "python.schedule.save":
          currentSchedule = {
            ...schedule,
            state_token: token("9"),
            interval_seconds: body.program.arguments.intervalSeconds,
          };
          result = {
            operationId: body.idempotencyKey,
            scheduleId: schedule.schedule_id,
            status: "Saved",
            stateToken: token("9"),
            policyRevision: body.program.arguments.expectedPolicyRevision + 1,
          };
          break;
        case "execution.delegation.list":
          result = { delegations: [authority], nextAfterDelegationId: null };
          break;
        case "execution.delegation.read":
          result = { defined: true, delegation: authority };
          break;
        case "security.application.subject.list":
          result = {
            subjects: [
              {
                selectionKey: "owner",
                displayName: "Planner",
                username: "planner",
              },
            ],
            nextAfterSelectionKey: null,
          };
          break;
        case "security.identity.current.read":
          result = { issuer: "fixture", subjectId: "owner" };
          break;
        default:
          unknown.push({ path, fn });
          return reply({ error: "Unexpected fixture request" }, 400);
      }
      return reply({ languageVersion: 2, function: fn, result });
    });
    try {
      await page.goto(server.resolvedUrls.local[0] + "program-schedule.html");
      const open = page.getByRole("button", {
        name: mode === "create" ? "Create a schedule" : "Open",
        exact: true,
      });
      await open.waitFor();
      await page.waitForFunction(
        (el) => !el.matches(":disabled"),
        await open.elementHandle(),
      );
      await open.focus();
      await open.press("Enter");
      if (refreshing) {
        const button = (name) =>
          page.getByRole("button", { name, exact: true });
        const enabled = async (locator) => {
          await locator.waitFor();
          await page.waitForFunction(
            (el) => !el.matches(":disabled"),
            await locator.elementHandle(),
          );
        };
        if (mode === "open-failure") {
          await page.getByRole("alert").waitFor();
          assert.equal(
            await page
              .locator(".program-schedule-detail:not([hidden])")
              .count(),
            0,
          );
          await open.click();
          await enabled(button("Deactivate"));
          assert.equal(reads, 2);
          assert.equal(
            calls.filter((c) => c.path === "/api/operation-admission").length,
            0,
          );
          report.cases.push({
            mode,
            expectedFocus: true,
            failedOpenVisible: true,
            retryReadOnly: true,
            reads,
          });
          continue;
        }
        const interval = page.getByLabel("Python schedule interval seconds", {
          exact: true,
        });
        const definition = page.getByRole("tab", {
          name: "Schedules",
          exact: true,
        });
        const runsTab = page.getByRole("tab", {
          name: "Scheduled runs",
          exact: true,
        });
        if (mode.startsWith("dirty")) await interval.fill("9000");
        await enabled(button("Dispatch due run…"));
        await button("Dispatch due run…").click();
        await button("Dispatch due run").click();
        if (mode === "unconfirmed") {
          await enabled(button("Retry original schedule change"));
          await runsTab.click();
          await definition.click();
          await page.waitForTimeout(150);
          assert.equal(
            reads,
            1,
            "An unknown effect outcome must not trigger a fresh schedule read",
          );
          await button("Retry original schedule change").click();
          const submitted = calls.filter(
            (c) =>
              c.body?.program?.function === "python.schedule.run" &&
              c.path === "/api/python-schedule",
          );
          assert.equal(submitted.length, 2);
          assert.deepEqual(submitted[0].body, submitted[1].body);
        }
        await page.getByText("Run Completed", { exact: true }).waitFor();
        await definition.click();
        for (let i = 0; i < 100 && !heldRead; i++)
          await page.waitForTimeout(20);
        assert(
          heldRead,
          "Returning to the saved definition should read it automatically",
        );
        await page
          .getByText("Checking saved schedule…", { exact: true })
          .waitFor();
        assert(await button("Deactivate").isDisabled());
        if (mode.startsWith("during")) await interval.fill("9000");
        if (mode === "late-application" || mode === "late-identity") {
          await page.evaluate(
            (identity) =>
              identity ? window.changeIdentity() : window.changeApplication(),
            mode === "late-identity",
          );
          await page.getByRole("button", { name: "Another workflow" }).focus();
        }
        releaseRead();
        if (mode === "late-application") {
          await page.waitForTimeout(150);
          assert.equal(
            await page
              .locator(".program-schedule-detail:not([hidden])")
              .count(),
            0,
          );
          assert.equal(
            await page.evaluate(() => document.activeElement.id),
            "elsewhere",
          );
        } else if (mode === "late-identity") {
          await page.waitForTimeout(150);
          assert.equal(
            reads,
            2,
            "Deferred refresh belongs to the identity that opened the editor",
          );
          assert(await button("Deactivate").isDisabled());
          assert.equal(
            await page.evaluate(() => document.activeElement.id),
            "elsewhere",
          );
        } else if (mode === "dirty-changed" || mode === "during-changed") {
          await button("Reload saved schedule").waitFor();
          assert.equal(await interval.inputValue(), "9000");
          assert(await button("Deactivate").isDisabled());
          assert(await button("Save changes…").isDisabled());
          await page.waitForTimeout(150);
          assert.equal(
            reads,
            2,
            "A conflict must not poll or replace the draft",
          );
        } else {
          if (mode === "failure") {
            await enabled(button("Retry schedule read"));
            await page.waitForTimeout(150);
            assert.equal(reads, 2);
            await button("Retry schedule read").click();
          }
          await enabled(button("Deactivate"));
          assert.equal(
            await interval.inputValue(),
            mode === "changed"
              ? "14400"
              : mode === "dirty" || mode === "during"
                ? "9000"
                : "3600",
          );
          assert.equal(await button("Reload saved schedule").count(), 0);
          assert.equal(await button("Retry schedule read").count(), 0);
          if (!["dirty", "during", "failure"].includes(mode))
            assert(
              await definition.evaluate((el) => el === document.activeElement),
              "Background read must preserve the selected tab's focus",
            );
        }
        const effectCalls = calls.filter(
          (c) =>
            c.path === "/api/python-schedule" &&
            c.body?.program?.function === "python.schedule.run",
        );
        const admissionCalls = calls.filter(
          (c) => c.path === "/api/operation-admission",
        );
        assert.equal(effectCalls.length, mode === "unconfirmed" ? 2 : 1);
        assert.equal(admissionCalls.length, 1);
        assert.deepEqual(unknown, []);
        report.cases.push({
          mode,
          expectedFocus: true,
          automaticRead: true,
          reads,
          effectRequests: effectCalls.length,
          admissions: admissionCalls.length,
          sameOriginalReplay: mode === "unconfirmed",
          noImplicitEffect: true,
        });
        await page.screenshot({
          path: resolve(output, mode + ".png"),
          fullPage: true,
        });
        continue;
      }
      const save = page.getByRole("button", {
        name: "Save schedule",
        exact: true,
      });
      await save.waitFor();
      if (mode === "same") {
        const back = page.getByRole("button", {
          name: "All program schedules",
          exact: true,
        });
        await back.focus();
        await back.press("Enter");
        await open.waitFor();
        assert(
          await open.evaluate((el) => el === document.activeElement),
          "Manual return should restore its origin",
        );
        await open.press("Enter");
        await save.waitFor();
      }
      if (mode === "create") {
        await page
          .getByLabel("Schedule program", { exact: true })
          .selectOption(program.programId);
        await page
          .getByLabel("Schedule execution authority", { exact: true })
          .selectOption(authority.delegation_id);
        await page
          .getByLabel("Python schedule code", { exact: true })
          .fill(schedule.schedule_id);
        await page
          .getByLabel("Python schedule first due", { exact: true })
          .fill("2030-01-01T01:00");
      }
      await page.waitForFunction(
        (el) => !el.matches(":disabled"),
        await save.elementHandle(),
      );
      await page
        .getByLabel("Python schedule interval seconds", { exact: true })
        .fill("7200");
      await save.focus();
      await save.press("Enter");
      await page.waitForFunction(() => window.refreshStarted);
      await page
        .getByText("Schedule Saved was recorded.", { exact: true })
        .waitFor();
      const held = await page.evaluate(() => ({
        tag: document.activeElement.tagName,
        id: document.activeElement.id,
        inert: !!document.querySelector("[inert]"),
      }));
      if (mode === "other-application")
        await page.evaluate(() => window.changeApplication());
      if (mode === "other-identity")
        await page.evaluate(() => window.changeIdentity());
      if (mode === "moved" || mode === "other-application")
        await page.getByRole("button", { name: "Another workflow" }).focus();
      await page.evaluate(() => window.releaseRefresh());
      await page.waitForFunction(() => !document.querySelector("[inert]"));
      await page
        .getByRole("heading", { name: "Program schedules", exact: true })
        .waitFor();
      const focus = await page.evaluate(() => ({
        tag: document.activeElement.tagName,
        id: document.activeElement.id,
        text: document.activeElement.textContent.slice(0, 100),
      }));
      const expected =
        mode === "same" || mode === "create"
          ? focus.id === "program-schedule-workspace-heading" ||
            focus.text === "Open" ||
            focus.text === "Create a schedule"
          : mode === "other-identity"
            ? focus.tag === "BODY"
            : focus.id === "elsewhere";
      const effects = calls.filter(
        (c) =>
          c.path === "/api/python-schedule" &&
          c.body.program.function === "python.schedule.save",
      );
      assert.equal(effects.length, 1);
      assert.equal(effects[0].body.program.arguments.intervalSeconds, 7200);
      assert.equal(
        calls.filter((c) => c.path === "/api/operation-admission").length,
        1,
      );
      assert.deepEqual(unknown, []);
      report.cases.push({
        mode,
        held,
        focus,
        expectedFocus: expected,
        focusCalls: await page.evaluate(() => window.focusCalls),
        effects: effects.length,
        admissions: 1,
      });
      await page.screenshot({
        path: resolve(output, mode + ".png"),
        fullPage: true,
      });
      if (!observing) assert(expected, JSON.stringify({ mode, focus }));
    } catch (error) {
      await page.screenshot({
        path: resolve(output, mode + "-failure.png"),
        fullPage: true,
      });
      report.failure = {
        mode,
        error: String(error),
        unknown,
        text: (await page.locator("body").innerText()).slice(0, 10000),
      };
      throw error;
    } finally {
      releaseRead?.();
      await context.close();
    }
  }
  assert.deepEqual(report.pageErrors, []);
  report.passed = report.cases.every((item) => item.expectedFocus);
} finally {
  await browser?.close();
  await server.close();
  await rm(cacheDir, { recursive: true, force: true });
  report.sourceAfter = await hashes();
  assert.deepEqual(report.sourceAfter, report.sourceBefore);
  report.cleaned = true;
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
}
console.log(
  JSON.stringify({ passed: report.passed, observing, cases: report.cases }),
);
