// Real security roster and CSS; API responses are isolated read-only fixtures.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const web = resolve(root, "web-ui");
const output = resolve(process.argv[2]);
const baseline = process.argv.includes("--baseline");
await mkdir(dirname(output), { recursive: true });
const require = createRequire(import.meta.url);
const { chromium } = require(
  resolve(
    execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim(),
    "playwright",
  ),
);
const { expect } = require(
  resolve(
    execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim(),
    "playwright/test",
  ),
);
const { createServer } = await import(
  resolve(web, "node_modules/vite/dist/node/index.js")
);
const cache = await mkdtemp(resolve(tmpdir(), "openepm-security-columns-"));
const app = {
  workspaceId: "fixture",
  applicationId: "security",
  name: "Security fixture",
  status: "Active",
};
const catalog = {
  applicationAccess: { role: "Administrator", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: {
    "security.application.group-access.list": {},
    "security.application.group-access.set": {},
    "security.application.access.list": {},
    "security.application.access.set": {},
    "security.application.dimension-access.read": {},
    "security.application.dimension-tags.read": {},
  },
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};
const grants = [
  ["regional-forecast", "Regional forecast planning", "Editor"],
  [
    "corporate-administrators",
    "Corporate consolidation administrators",
    "Administrator",
  ],
  [
    "international-review",
    "International revenue and operating expense review",
    "Reader",
  ],
].map(([groupName, displayName, role], i) => ({
  groupId: String(i + 1).repeat(32),
  groupName,
  displayName,
  role,
  directoryStatus: "Active",
  readTags: {},
  writeTags: {},
  rulePermissions:
    i === 1 ? { design: true, publish: true, run: true } : { run: true },
  grantedAt: "2026-11-12T13:45:00Z",
}));
const entry = `import React from 'react';import{createRoot}from'react-dom/client';
import'/src/App.tsx';
import{AdministrationSecurity}from'/src/AdministrationSecurity.tsx';
import'/src/styles.css';import'/src/work-items.css';
createRoot(document.getElementById('root')).render(React.createElement('main',
{style:{padding:'18px',maxWidth:'1240px',margin:'0 auto'}},React.createElement(AdministrationSecurity,
{app:${JSON.stringify(app)},catalog:${JSON.stringify(catalog)},view:new URLSearchParams(location.search).has('users')?'access':'groups'})));`;
const server = await createServer({
  root: web,
  base: "/",
  cacheDir: cache,
  clearScreen: false,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "isolated-security-roster",
      enforce: "pre",
      resolveId: (id) =>
        id === "virtual:security-roster" ? "\0security-roster" : undefined,
      load: (id) => (id === "\0security-roster" ? entry : undefined),
    },
  ],
});
const files = [
  "web-ui/src/App.tsx",
  "web-ui/src/AdministrationSecurity.tsx",
  "web-ui/src/security-workspaces.css",
  "web-ui/src/styles.css",
  "web-ui/src/SecurityRoster.browser.mjs",
  ...(!baseline ? ["web-ui/src/SecurityTableViewport.tsx"] : []),
];
const hashes = async () =>
  Object.fromEntries(
    await Promise.all(
      files.map(async (p) => [
        p,
        createHash("sha256")
          .update(await readFile(resolve(root, p)))
          .digest("hex"),
      ]),
    ),
  );
const report = {
  passed: false,
  baseline,
  method:
    "Rendered real AdministrationSecurity with isolated read-only API fixtures. Keyboard and measured geometry; no shared backend or participant study.",
  sourceBefore: await hashes(),
  views: [],
  pageErrors: [],
  unexpectedApi: [],
  mutations: 0,
  screens: [],
};
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 390, height: 900 },
    locale: "en-GB",
  });
  page.on("pageerror", (error) => report.pageErrors.push(String(error)));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: await server.transformIndexHtml(
          "/",
          '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@id/virtual:security-roster"></script></body></html>',
        ),
      });
    if (url.pathname.startsWith("/api/")) {
      const body = route.request().postDataJSON();
      if (
        url.pathname === "/api/security" &&
        body?.program?.function === "security.application.group-access.list"
      )
        return route.fulfill({
          json: { result: { grants, nextAfterGroupId: null } },
        });
      if (
        url.pathname === "/api/security" &&
        body?.program?.function === "security.application.access.list"
      )
        return route.fulfill({
          json: {
            result: {
              grants: grants.map((g) => ({
                ...g,
                subjectId: g.groupId,
                username: g.groupName,
              })),
              nextAfterSubjectId: null,
            },
          },
        });
      report.unexpectedApi.push({
        path: url.pathname,
        function: body?.program?.function,
      });
      if (url.pathname !== "/api/read") report.mutations++;
      return route.fulfill({
        status: 500,
        json: { error: "Unexpected fixture request" },
      });
    }
    return route.continue();
  });
  await page.goto(server.resolvedUrls.local[0]);
  const table = page.getByRole("table", {
    name: "Application group access",
    exact: true,
  });
  await table.waitFor();
  const region = page.getByRole("region", {
    name: "Scrollable security records",
    exact: true,
  });
  const measure = () =>
    table.evaluate((el) => {
      const scroll = el.parentElement,
        box = scroll.getBoundingClientRect();
      return {
        width: innerWidth,
        document: document.documentElement.scrollWidth,
        scrollLeft: scroll.scrollLeft,
        viewport: scroll.clientWidth,
        table: el.getBoundingClientRect().width,
        left: box.left + scroll.clientLeft,
        right: box.left + scroll.clientLeft + scroll.clientWidth,
        headers: [...el.tHead.rows[0].cells].map((c) => {
          const r = c.getBoundingClientRect();
          return {
            text: c.textContent,
            left: r.left,
            right: r.right,
            width: r.width,
          };
        }),
        rows: [...el.tBodies[0].rows].map((row) => {
          const c = row.cells[0],
            r = c.getBoundingClientRect();
          return {
            left: r.left,
            right: r.right,
            position: getComputedStyle(c).position,
          };
        }),
      };
    });
  const capture = async (name) => {
    const file = name + ".png";
    await page.screenshot({
      path: resolve(dirname(output), file),
      animations: "disabled",
    });
    report.screens.push(file);
  };
  for (const width of [320, 390, 650, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await region.evaluate((el) => {
      el.scrollLeft = 0;
    });
    await page.evaluate(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        ),
    );
    const initial = await measure();
    assert(initial.document <= width + 1);
    if (!baseline)
      assert(
        await page.locator(".security-heading-actions").evaluate((el) => {
          const p = el.closest("section").getBoundingClientRect();
          return [...el.querySelectorAll("button")].every(
            (b) => b.getBoundingClientRect().right <= p.right,
          );
        }),
        "heading actions remain inside their panel",
      );
    if (!baseline)
      assert(
        await table.locator("tbody .security-grant-time").evaluateAll((cells) =>
          cells.every((cell) => {
            const text = cell.firstChild,
              date = cell.textContent.split(",")[0],
              range = document.createRange();
            range.setStart(text, 0);
            range.setEnd(text, date.length);
            return (
              new Set(
                [...range.getClientRects()]
                  .filter((r) => r.width)
                  .map((r) => Math.round(r.top)),
              ).size === 1
            );
          }),
        ),
        "Granted dates retain an intact year on one line",
      );
    const next = page.getByRole("button", {
      name: "Next columns",
      exact: true,
    });
    const previous = page.getByRole("button", {
      name: "Previous columns",
      exact: true,
    });
    const overflow = initial.table > initial.viewport + 1;
    if (baseline) {
      await region.focus();
      await page.keyboard.press("End");
      await region.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
      });
      await capture(`baseline-${width}-end`);
      report.views.push({
        initial,
        end: await measure(),
        controls: await next.count(),
      });
      continue;
    }
    if (!overflow) {
      await expect(next).toBeHidden();
      report.views.push({ initial, controlsHidden: true });
      continue;
    }
    await expect(previous).toHaveAttribute("aria-disabled", "true");
    await expect(next).toHaveAttribute("aria-disabled", "false");
    await capture(`columns-${width}-start`);
    const seen = new Set();
    let last = initial.scrollLeft;
    for (let step = 0; step < initial.headers.length + 1; step++) {
      const m = await measure();
      assert(
        m.rows.every(
          (row) =>
            row.position === "sticky" && Math.abs(row.left - m.left) <= 2,
        ),
      );
      for (const h of m.headers.slice(1))
        if (h.left >= m.headers[0].right - 2 && h.right <= m.right + 2)
          seen.add(h.text);
      if ((await next.getAttribute("aria-disabled")) === "true") break;
      await next.focus();
      await page.keyboard.press("Enter");
      await expect(next).toBeFocused();
      const current = await measure();
      assert(current.scrollLeft > last);
      last = current.scrollLeft;
    }
    await expect(next).toHaveAttribute("aria-disabled", "true");
    assert.deepEqual(
      [...seen].sort(),
      initial.headers
        .slice(1)
        .map((h) => h.text)
        .sort(),
    );
    await capture(`columns-${width}-end`);
    await next.press("Tab");
    await expect(region).toBeFocused();
    await previous.focus();
    for (
      let step = 0;
      step < initial.headers.length + 1 &&
      (await previous.getAttribute("aria-disabled")) !== "true";
      step++
    )
      await page.keyboard.press("Enter");
    assert((await measure()).scrollLeft <= 1);
    // Shrinking the content must not strand focus on a hidden navigation control.
    await next.focus();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(next).toBeHidden();
    await expect(region).toBeFocused();
    report.views.push({
      initial,
      allColumnsFullyExposed: [...seen],
      keyboard: true,
      resizeFocusPreserved: true,
    });
  }
  if (!baseline) {
    await page.setViewportSize({ width: 390, height: 900 });
    const search = page.getByLabel("Find an application group", {
      exact: true,
    });
    await search.fill("International");
    await expect(table.locator("tbody tr")).toHaveCount(1);
    const open = table.getByRole("button");
    await open.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("combobox", { name: "Role", exact: true }),
    ).toHaveValue("Reader");
    await page
      .getByRole("button", { name: "Close access editor", exact: true })
      .click();
    await expect(open).toBeFocused();
    await expect(search).toHaveValue("International");
    await search.fill("no-matching-group");
    await expect(table.locator("tbody tr")).toHaveCount(0);
    await search.fill("");
    await expect(table.locator("tbody tr")).toHaveCount(3);
    report.searchAndEditorReturn = true;
    await region.evaluate((el) => {
      el.scrollLeft = 0;
    });
    await region.focus();
    await page.keyboard.press("ArrowRight");
    await expect
      .poll(() => region.evaluate((el) => el.scrollLeft))
      .toBeGreaterThan(0);
    await expect(
      page.getByRole("button", { name: "Previous columns", exact: true }),
    ).toHaveAttribute("aria-disabled", "false");
    report.nativeKeyboardScrollUpdatesControls = true;
    await page.goto(server.resolvedUrls.local[0] + "?users");
    const users = page.getByRole("table", {
      name: "Application access",
      exact: true,
    });
    await users.waitFor();
    const inspect = users
      .getByRole("button", { name: "Inspect", exact: true })
      .first();
    await inspect.focus();
    await expect(inspect).toBeFocused();
    assert(
      await inspect.evaluate((el) => {
        const b = el.getBoundingClientRect(),
          r = el.closest(".react-grid-scroll").getBoundingClientRect();
        return b.left >= r.left - 1 && b.right <= r.right + 1;
      }),
    );
    await expect(
      page.getByRole("button", { name: "Previous columns", exact: true }),
    ).toHaveAttribute("aria-disabled", "false");
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    assert(
      await users.evaluate((table) => {
        const left =
          table.parentElement.getBoundingClientRect().left +
          table.parentElement.clientLeft;
        return [...table.tBodies[0].rows].every(
          (row) =>
            Math.abs(row.cells[0].getBoundingClientRect().left - left) <= 2 &&
            getComputedStyle(row.cells[0]).position === "sticky",
        );
      }),
    );
    report.userIdentityPreservedWithFocusedAction = true;
    report.legacyUserActionsRevealedOnFocus = true;
    await capture("user-access-focused-action");
  }
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.unexpectedApi, []);
  assert.equal(report.mutations, 0);
  report.sourceAfter = await hashes();
  assert.deepEqual(report.sourceAfter, report.sourceBefore);
  report.passed = true;
} catch (error) {
  report.failure = { message: error.message, stack: error.stack };
  throw error;
} finally {
  await browser?.close();
  await server.close();
  await rm(cache, { recursive: true, force: true });
  report.cleanup =
    "Browser, local server and owned temporary Vite cache removed; no shared state used.";
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
}
