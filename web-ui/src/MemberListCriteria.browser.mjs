// Inspect the actual read-only criteria component; no shared application calls.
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
const cache = await mkdtemp(resolve(tmpdir(), "openepm-list-criteria-"));
const entry = `import React,{useState}from'react';import{createRoot}from'react-dom/client';import'/src/App.tsx';import'/src/styles.css';import'/src/MemberLists.tsx';import{MemberListCriteria}from'/src/MemberListCriteria.tsx';
const literal=(memberIds)=>({kind:'explicit',memberIds});
const examples={compound:{kind:'order',by:'name',direction:'ascending',attributeId:null,source:{kind:'difference',source:{kind:'union',items:[literal(['Operating_Revenue_International','Operating_Costs_International']),{kind:'parameter',name:'AdditionalAccounts'}]},subtract:{kind:'attribute',attributeId:'Reporting_Status',operator:'eq',value:'Closed'}}},large:literal(Array.from({length:10000},(_,i)=>'Account-'+String(i).padStart(5,'0'))),nested:{kind:'union',items:Array.from({length:20},(_,i)=>({kind:'intersection',items:[literal(['A'+i]),{kind:'parameter',name:'Target'}]}))}};
const h=React.createElement;
function App(){const[kind,setKind]=useState('compound');return h('main',{style:{padding:'16px',maxWidth:'920px',margin:'0 auto'}},h('label',null,'Fixture ',h('select',{value:kind,onChange:e=>setKind(e.target.value)},Object.keys(examples).map(k=>h('option',{key:k},k)))),h('article',{className:'member-list-detail',style:{marginTop:'12px'}},h('h3',null,'Operating accounts'),h(MemberListCriteria,{selected:{listId:'operating-accounts',name:'Operating accounts',dimensionId:'Account',status:'Active',stateToken:kind,definition:{expression:examples[kind]}}})))};createRoot(document.getElementById('root')).render(h(App));`;
const server = await createServer({
  root: web,
  base: "/",
  cacheDir: cache,
  clearScreen: false,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "isolated-list-criteria",
      enforce: "pre",
      resolveId: (id) =>
        id === "virtual:list-criteria" ? "\0list-criteria.jsx" : undefined,
      load: (id) => (id === "\0list-criteria.jsx" ? entry : undefined),
    },
  ],
});
const files = [
  "MemberListCriteria.tsx",
  "MemberListCriteria.browser.mjs",
  "MemberListInspection.tsx",
  "MemberLists.tsx",
  "member-list-composition.ts",
  "member-lists.css",
  "styles.css",
  "App.tsx",
].map((n) => "web-ui/src/" + n);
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
  views: [],
  screens: [],
};
let browser, page;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on("pageerror", (e) => report.pageErrors.push(String(e)));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: await server.transformIndexHtml(
          "/",
          '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@id/virtual:list-criteria"></script></body></html>',
        ),
      });
    if (url.pathname.startsWith("/api/")) {
      report.unexpectedApi.push(url.pathname);
      return route.fulfill({ status: 500, body: "Unexpected API request" });
    }
    return route.continue();
  });
  const url = server.resolvedUrls.local[0];
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(url);
    const outline = page.getByRole("list", {
      name: "Selection criteria",
      exact: true,
    });
    await expect(
      outline.getByText("Operating_Revenue_International", { exact: true }),
    ).toBeVisible();
    await expect(
      outline.getByText("Member input · AdditionalAccounts", { exact: true }),
    ).toBeVisible();
    await expect(outline.getByText("Exclude", { exact: true })).toBeVisible();
    await expect(
      outline.getByText('Reporting_Status equals "Closed"', { exact: true }),
    ).toBeVisible();
    await expect(page.locator(".member-list-criteria pre")).toHaveCount(0);
    const geometry = await outline.evaluate((el) => ({
      pageOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      fontSize: getComputedStyle(el).fontSize,
      visibleWidth: el.getBoundingClientRect().width,
    }));
    assert(!geometry.pageOverflow);
    assert.equal(geometry.fontSize, "13px");
    const summary = outline.locator(":scope > li > details > summary");
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(
      outline.getByText("Operating_Revenue_International", { exact: true }),
    ).toHaveCount(0);
    await expect(summary).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      outline.getByText("Operating_Revenue_International", { exact: true }),
    ).toBeVisible();
    const path = "compound-" + width + ".png";
    await page.screenshot({
      path: resolve(dirname(output), path),
      fullPage: true,
    });
    report.screens.push(path);
    report.views.push({
      width,
      ...geometry,
      keyboardDisclosure: true,
      exactReferences: true,
    });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("combobox", { name: "Fixture" }).selectOption("large");
  await expect(page.locator(".member-list-criteria-ids > li")).toHaveCount(5);
  await page.getByText("Show all 10,000 member IDs", { exact: true }).click();
  await expect(page.locator(".member-list-criteria-ids > li")).toHaveCount(100);
  const next = page.getByRole("button", { name: "Next IDs", exact: true });
  await next.click();
  await expect(
    page
      .locator(".member-list-criteria-ids > li")
      .first()
      .locator("span")
      .last(),
  ).toHaveText("Account-00100");
  await expect(page.locator(".member-list-criteria-ids")).toHaveAttribute(
    "start",
    "101",
  );
  await expect(next).toBeFocused();
  const idsRegion = page.getByRole("region", {
    name: "Saved member IDs",
    exact: true,
  });
  await idsRegion.focus();
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(() => idsRegion.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  await idsRegion.evaluate((el) => {
    el.scrollTop = 0;
  });
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    const bounds = await idsRegion.evaluate((el) => {
      const rows = [...el.querySelectorAll("li")];
      return {
        height: el.getBoundingClientRect().height,
        overlaps: rows.some((row) => {
          const [number, id] = row.querySelectorAll("span");
          return (
            number.getBoundingClientRect().right >
            id.getBoundingClientRect().left
          );
        }),
      };
    });
    assert(bounds.height <= 282 && !bounds.overlaps);
    const path = "large-" + width + ".png";
    await page.screenshot({
      path: resolve(dirname(output), path),
      fullPage: true,
    });
    report.screens.push(path);
  }
  await page.getByText("Members in saved order", { exact: true }).click();
  await expect(page.locator(".member-list-criteria-ids > li")).toHaveCount(5);
  await page.getByRole("combobox", { name: "Fixture" }).selectOption("nested");
  await expect(page.locator(".member-list-criteria-branch")).toHaveCount(1);
  await page.getByText("Combine selections", { exact: true }).click();
  await expect(page.locator(".member-list-criteria-branch")).toHaveCount(21);
  await expect(page.locator(".member-list-criteria-leaf")).toHaveCount(0);
  await page
    .getByText("Keep members in common", { exact: true })
    .first()
    .click();
  await expect(page.locator(".member-list-criteria-leaf")).toHaveCount(2);
  await page.getByText("Full criteria", { exact: true }).click();
  await expect(page.locator(".member-list-criteria pre")).toContainText(
    '"Target"',
  );
  await page.getByText("Full criteria", { exact: true }).click();
  await expect(page.locator(".member-list-criteria pre")).toHaveCount(0);
  report.largeSet = {
    total: 10000,
    closedRows: 5,
    openRows: 100,
    nextPageStartsAt: 100,
    exactOrder: true,
    focusPreserved: true,
  };
  report.nested = {
    closedBranches: 1,
    expandedBranches: 21,
    leafRowsAfterOneExpansion: 2,
  };
  report.rawCriteriaLazy = true;
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.unexpectedApi, []);
  report.sourceAfter = await hashes();
  assert.deepEqual(report.sourceBefore, report.sourceAfter);
  report.passed = true;
} catch (error) {
  report.error = String(error?.stack || error);
  if (page)
    await page
      .screenshot({
        path: resolve(dirname(output), "failure.png"),
        fullPage: true,
      })
      .catch(() => {});
  throw error;
} finally {
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
  await browser?.close();
  await server.close();
  await rm(cache, { recursive: true, force: true });
}
