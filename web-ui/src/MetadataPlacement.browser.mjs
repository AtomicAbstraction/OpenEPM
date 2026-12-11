// Render the actual placement editor with isolated reads, never a shared backend.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const web = resolve(root, "web-ui"),
  output = resolve(process.argv[2]);
await mkdir(dirname(output), { recursive: true });
const require = createRequire(import.meta.url),
  globalRoot = execFileSync("npm", ["root", "--global"], {
    encoding: "utf8",
  }).trim();
const { chromium } = require(resolve(globalRoot, "playwright"));
const { expect } = require(resolve(globalRoot, "playwright/test"));
const { createServer } = await import(
  resolve(web, "node_modules/vite/dist/node/index.js")
);
const cache = await mkdtemp(resolve(tmpdir(), "openepm-placement-comparison-"));
const app = {
  workspaceId: "fixture",
  applicationId: "one",
  name: "Planning",
  status: "Active",
};
const catalog = {
  applicationAccess: {
    role: "Administrator",
    subjectId: "owner",
    issuer: "https://fixture.example",
    workspaceAdministrator: false,
  },
  enabledCapabilities: [],
  functions: Object.fromEntries(
    [
      "metadata.relationship.list",
      "metadata.hierarchy.list",
      "metadata.hierarchy.members.list",
      "metadata.hierarchy.relationships.preview",
      "metadata.hierarchy.relationships.apply",
    ].map((fn) => [fn, {}]),
  ),
  revisions: { metadata: 7, data: 1, policy: 1, security: 1, commit: 7 },
};
const members = [
  { member_id: "Sales", name: "Sales", status: "Active" },
  ...["Parent-A", "Parent-B", "Parent-C"].map((id) => ({
    member_id: id,
    name: "Operating revenue and international performance reporting",
    status: "Active",
  })),
];
const rows = ["A", "B"].map((suffix) => ({
  relationship_id: "existing-" + suffix,
  hierarchy_id: "H",
  dimension_id: "Account",
  parent_member_id: "Parent-" + suffix,
  child_member_id: "Sales",
  status: "Active",
}));
const entry = `import React from 'react';import{createRoot}from'react-dom/client';import'/src/App.tsx';import'/src/styles.css';import'/src/MetadataWorkspace.tsx';import{MetadataRelationships}from'/src/MetadataRelationships.tsx';createRoot(document.getElementById('root')).render(React.createElement('main',{style:{padding:'18px',maxWidth:'1100px',margin:'0 auto'}},React.createElement(MetadataRelationships,{app:${JSON.stringify(app)},catalog:${JSON.stringify(catalog)},members:${JSON.stringify(members)},dimensionId:'Account',metadataRevision:7,mode:'tree',onChanged:async()=>{}})));`;
const server = await createServer({
  root: web,
  base: "/",
  cacheDir: cache,
  clearScreen: false,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "isolated-placement-comparison",
      enforce: "pre",
      resolveId: (id) =>
        id === "virtual:placement-comparison"
          ? "\0placement-comparison"
          : undefined,
      load: (id) => (id === "\0placement-comparison" ? entry : undefined),
    },
  ],
});
const files = [
  "MetadataPlacement.browser.mjs",
  "MetadataRelationships.tsx",
  "MetadataPlacementPreview.tsx",
  "hierarchy-placement-recovery.ts",
  "metadata-workspace.css",
  "styles.css",
  "App.tsx",
].map((name) => "web-ui/src/" + name);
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
  sourceBefore: await hashes(),
  pageErrors: [],
  unexpectedApi: [],
  mutations: 0,
  previews: [],
  views: [],
  screens: [],
  method:
    "Actual metadata placement editor in Chromium with read-only API fixtures; no participant study or shared application effects.",
};
let browser, page;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (error) => report.pageErrors.push(String(error)));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: await server.transformIndexHtml(
          "/",
          '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@id/virtual:placement-comparison"></script></body></html>',
        ),
      });
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const body = route.request().postDataJSON(),
      fn = body.program?.function,
      args = body.program?.arguments;
    let result;
    if (fn === "metadata.hierarchy.list")
      result = {
        dimensionId: "Account",
        metadataRevision: 7,
        rows: [
          {
            hierarchyId: "H",
            name: "Reporting hierarchy",
            status: "Active",
            membershipMode: "all_active",
            isDefault: true,
            stateToken: "a".repeat(64),
            builtMetadataRevision: 7,
            current: true,
          },
        ],
        hasMore: false,
        nextAfterId: null,
      };
    else if (fn === "metadata.hierarchy.members.list")
      result = {
        dimensionId: "Account",
        hierarchyId: "H",
        metadataRevision: 7,
        rows: [],
        hasMore: false,
        nextAfterId: null,
      };
    else if (fn === "metadata.relationship.list")
      result = {
        hierarchyId: "H",
        metadataRevision: 7,
        rows,
        nextCursor: null,
      };
    else if (fn === "metadata.hierarchy.relationships.preview") {
      report.previews.push(args);
      result = {
        previewToken: "accepted-draft",
        hierarchyId: "H",
        graphDigest: "a".repeat(64),
        closureDigest: "b".repeat(64),
        memberCount: 4,
        edgeCount: args.changes.length === 1 ? 3 : 2,
        closureCount: 8,
        affectedPathCount: args.changes.length,
        affectedRelationshipIds: args.changes.map((c) => c.relationshipId),
      };
    } else {
      report.unexpectedApi.push(fn || url.pathname);
      if (url.pathname === "/api/metadata-action") report.mutations++;
      return route.fulfill({
        status: 500,
        json: { error: "Unexpected fixture API" },
      });
    }
    return route.fulfill({ json: { result } });
  });
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  async function choose(id) {
    const dialog = page.getByRole("dialog");
    await dialog
      .locator(".member-source-choice")
      .filter({ has: page.getByText(new RegExp(`^(Member )?${id}$`)) })
      .click();
    await dialog
      .getByRole("button", { name: "Apply selection", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
  }
  for (const kind of ["create", "copy", "move"]) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(origin);
    await expect(
      page.getByRole("button", { name: "Add placement…", exact: true }),
    ).toBeEnabled();
    if (kind === "create") {
      await page
        .getByRole("button", { name: "Add placement…", exact: true })
        .click();
      await page.getByRole("button", { name: /^Child member:/ }).click();
      await choose("Sales");
      await page.getByRole("button", { name: /^Parent member:/ }).click();
    } else {
      const parent = page.getByRole("treeitem", {
        name: /^Select Operating.* Parent-A in hierarchy$/,
      });
      await parent.press("ArrowRight");
      await parent
        .getByRole("treeitem", { name: /^Select Sales in hierarchy under/ })
        .click();
      await page
        .getByRole("button", {
          name: kind === "copy" ? "Copy placement…" : "Move placement…",
          exact: true,
        })
        .click();
    }
    await choose("Parent-C");
    const table = page.getByRole("table", {
      name: "Parent placements for Sales",
      exact: true,
    });
    await expect(table).toBeVisible();
    const count = report.previews.length;
    await expect(
      page.getByRole("button", { name: /^Parent member:/ }),
    ).toBeFocused();
    for (const width of [1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 });
      await table.scrollIntoViewIfNeeded();
      const bounds = await table.evaluate((t) => ({
        table: t.getBoundingClientRect().width,
        viewport: t.parentElement.clientWidth,
        pageOverflow: document.documentElement.scrollWidth > innerWidth,
        rows: [...t.tBodies[0].rows].map((r) =>
          [...r.cells].map((c) => c.innerText),
        ),
        fontSize: getComputedStyle(t).fontSize,
      }));
      assert(
        !bounds.pageOverflow && bounds.table <= bounds.viewport + 1,
        JSON.stringify(bounds),
      );
      assert.equal(bounds.fontSize, "13px");
      assert(
        await table.evaluate(
          (t) =>
            t.parentElement.scrollHeight <= t.parentElement.clientHeight + 1,
        ),
        "A short comparison must show every parent without an inner scroll",
      );
      const statusLines = await table
        .locator("tbody td:last-child")
        .evaluateAll((cells) =>
          cells.map((cell) => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            return new Set(
              [...range.getClientRects()].map((rect) => Math.round(rect.top)),
            ).size;
          }),
        );
      assert(
        statusLines.every((lines) => lines === 1),
        "Added/Removed/Kept must remain whole words",
      );
      const actual = Object.fromEntries(
        bounds.rows.map(([parent, before, after]) => [
          parent.split("\n").at(-1),
          [before, after],
        ]),
      );
      assert.deepEqual(actual, {
        "Parent-A": ["Placed", kind === "move" ? "Removed" : "Kept"],
        "Parent-B": ["Placed", "Kept"],
        "Parent-C": ["Not placed", "Added"],
      });
      const path = `${kind}-${width}.png`;
      await page.screenshot({
        path: resolve(dirname(output), path),
        fullPage: true,
        animations: "disabled",
      });
      report.screens.push(path);
      report.views.push({
        kind,
        width,
        ...bounds,
        exactParentIdentities: true,
      });
    }
    assert.equal(
      report.previews.length,
      count,
      "Responsive rendering must not re-read or change the draft",
    );
    await page
      .getByRole("button", { name: "Back to hierarchy", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Continue placement change", exact: true })
      .click();
    await expect(table).toBeVisible();
    await page
      .getByRole("button", { name: "Discard placement change", exact: true })
      .click();
    await expect(table).toHaveCount(0);
  }
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.unexpectedApi, []);
  assert.equal(report.mutations, 0);
  report.sourceAfter = await hashes();
  assert.deepEqual(report.sourceAfter, report.sourceBefore);
  report.passed = true;
} catch (error) {
  report.failure = String(error.stack || error);
  if (page) {
    await page.screenshot({
      path: resolve(dirname(output), "layout-failure.png"),
      fullPage: true,
    });
    report.overflowElements = await page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
        .map((e) => ({
          tag: e.tagName,
          class: e.className,
          width: e.getBoundingClientRect().width,
          right: e.getBoundingClientRect().right,
        }))
        .slice(0, 25),
    );
  }
  throw error;
} finally {
  await browser?.close();
  await server.close();
  await rm(cache, { recursive: true, force: true });
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
}
