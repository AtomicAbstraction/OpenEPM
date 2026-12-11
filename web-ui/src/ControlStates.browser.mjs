// Shared action-state presentation in Chromium, plus real metadata/worklist controls.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  rm,
  readFile,
  writeFile,
  readdir,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const web = resolve(root, "web-ui");
const require = createRequire(import.meta.url);
const { chromium } = require(
  resolve(
    execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim(),
    "playwright",
  ),
);
const { createServer } = await import(
  resolve(web, "node_modules/vite/dist/node/index.js")
);
const output = resolve(process.argv[2]);
await mkdir(dirname(output), { recursive: true });
const cache = await mkdtemp(resolve(tmpdir(), "openepm-control-states-"));
const css = (await readdir(resolve(web, "src")))
  .filter((x) => x.endsWith(".css"))
  .sort();
const files = [
  ...css.map((x) => "web-ui/src/" + x),
  "web-ui/src/ControlStates.browser.mjs",
  "web-ui/src/MetadataDimensionCreate.tsx",
  "web-ui/src/MyWork.tsx",
];
const hash = async () =>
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
const source = await hash();
const variants = [
  { id: "grid-next", wrapper: "analyze-page", label: "Next page" },
  {
    id: "metadata-create",
    wrapper: "metadata-page",
    button: "primary",
    label: "Create dimension",
  },
  {
    id: "member-save",
    wrapper: "member-lists-workspace member-list-detail",
    button: "member-list-save",
    label: "Save list",
  },
  {
    id: "workflow-complete",
    wrapper: "guided-page",
    inner: "workflow-actions",
    button: "primary-action",
    label: "Complete activity",
  },
  { id: "schedule", wrapper: "schedule-object", label: "Start schedule" },
  {
    id: "application-create",
    wrapper: "application-heading",
    button: "primary-action",
    label: "Create application",
  },
  { id: "job-action", wrapper: "page-actions", label: "Cancel job" },
  { id: "task-link", button: "task-link", aria: true, label: "Open activity" },
  {
    id: "rule-run",
    wrapper: "calculation-rule-detail",
    inner: "run-rule",
    aria: true,
    label: "Run rule",
  },
  {
    id: "import-submit",
    wrapper: "data-load-journey",
    aria: true,
    label: "Submit import",
  },
  { id: "matrix-count", button: "matrix-count succeeded", label: "3" },
  { id: "icon", label: "Next result", icon: true },
];
const entry = `import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{MetadataDimensionCreate}from'/src/MetadataDimensionCreate.tsx';import{useLayoutReplacementRequest}from'/src/LayoutReplacementRequest.tsx';import{MyWork,ActivityPagination}from'/src/MyWork.tsx';
${css
  .filter((x) => x !== "control-states.css")
  .map((x) => `import '/src/${x}';`)
  .join("\n")}
const h=React.createElement;window.controlFixture={pages:[],mutations:0};
const app={workspaceId:'fixture',applicationId:'control-states',name:'Control state fixture',status:'Active'};
const catalog={applicationAccess:{role:'Administrator',workspaceAdministrator:false},functions:{'metadata.dimension.create':{}},enabledCapabilities:[],revisions:{metadata:7,data:1,policy:1,security:1,commit:1}};
function Fixture() {
  const replacement = useLayoutReplacementRequest(app, catalog);
  const rows = ${JSON.stringify(variants)}.map(v => {
    const controls = [false, true].map(disabled => h('button', {
      key: String(disabled), id: v.id + (disabled ? '-disabled' : '-enabled'),
      className: v.button || '',
      ...(v.aria ? {'aria-disabled': disabled} : {disabled}),
      ...(v.icon ? {'aria-label': v.label} : {}), onClick: () => {}
    }, v.icon ? h('svg', {width:16,height:16,viewBox:'0 0 16 16','aria-hidden':true},
      h('path',{d:'M5 2L11 8L5 14',fill:'none',stroke:'currentColor',strokeWidth:2})) : v.label));
    return h('div', {key:v.id,className:v.wrapper||'',style:{display:'flex',alignItems:'center',gap:16,minHeight:48}},
      h('span',{style:{width:170}},v.id),
      h('div',{className:v.inner||'',...(v.inner==='run-rule'?{'aria-label':'Run rule'}:{}),style:{display:'flex',gap:16}},...controls));
  });
  return h('main', null,
    h('h1',null,'Unavailable actions — component qualification'),
    h('p',null,'Style inventory uses production button classes. The creation form and work controls below are real components with no backend.'),
    h('section',{id:'matrix'},...rows),
    h('section',{id:'real-metadata',className:'metadata-page'},h(MetadataDimensionCreate,{app,catalog,dimensions:[],metadataRevision:7,open:true,replacement,onClose:()=>{},onCreated:async()=>{window.controlFixture.mutations++}})),
    h('section',{id:'real-work'},h(MyWork,{app,catalog:null,open:()=>{}})),
    h('section',{id:'real-pagination'},h(ActivityPagination,{label:'Ready',bounds:{start:0,end:1,count:1},onPage:p=>window.controlFixture.pages.push(p)}))
  );
}
createRoot(document.getElementById('root')).render(h(Fixture));`;
const server = await createServer({
  root: web,
  base: "/",
  cacheDir: cache,
  clearScreen: false,
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "isolated-control-states",
      enforce: "pre",
      resolveId: (id) =>
        id === "virtual:control-states" ? "\0control-states" : undefined,
      load: (id) => (id === "\0control-states" ? entry : undefined),
    },
  ],
});
const report = {
  passed: false,
  method:
    "Real Chromium production CSS with a presentation-only variant inventory and actual MetadataDimensionCreate, MyWork and ActivityPagination components. No server or domain qualification.",
  sourceFiles: source,
  failures: [],
  variants: [],
  pageErrors: [],
  unexpectedApi: [],
  screens: [],
};
function check(value, message) {
  if (!value) report.failures.push(message);
}
function contrast(a, b) {
  const lum = (s) => {
    const c = s
      .match(/[\d.]+/g)
      .slice(0, 3)
      .map(Number)
      .map((v) => {
        v /= 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const x = lum(a),
    y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
const style = (loc) =>
  loc.evaluate((e) => {
    const s = getComputedStyle(e),
      r = e.getBoundingClientRect();
    return {
      color: s.color,
      background: s.backgroundColor,
      border: s.borderTopColor,
      opacity: s.opacity,
      shadow: s.boxShadow,
      decoration: s.textDecorationLine,
      cursor: s.cursor,
      outlineStyle: s.outlineStyle,
      outlineWidth: s.outlineWidth,
      fontSize: s.fontSize,
      width: r.width,
      height: r.height,
    };
  });
const signature = (s) =>
  JSON.stringify([
    s.color,
    s.background,
    s.border,
    s.opacity,
    s.shadow,
    s.decoration,
  ]);
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 1100 },
  });
  page.on("pageerror", (e) => report.pageErrors.push(e.message));
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === "/") {
      return route.fulfill({
        contentType: "text/html",
        body: await server.transformIndexHtml(
          "/",
          '<html><body><div id="root"></div><script type="module" src="/@id/virtual:control-states"></script></body></html>',
        ),
      });
    }
    if (u.pathname.startsWith("/api/")) {
      report.unexpectedApi.push(u.pathname);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator("#matrix button").last().waitFor();
  for (const v of variants) {
    const enabled = page.locator("#" + v.id + "-enabled"),
      disabled = page.locator("#" + v.id + "-disabled");
    await page.mouse.move(1, 1);
    const a = await style(enabled),
      b = await style(disabled);
    const bg =
      b.background === "rgba(0, 0, 0, 0)" ? "rgb(243, 245, 248)" : b.background;
    check(
      signature(a) !== signature(b),
      v.id + ": unavailable action looks enabled",
    );
    check(b.opacity === "1", v.id + ": whole-control opacity fades the label");
    check(
      contrast(b.color, bg) >= 4.5,
      v.id + ": unavailable label contrast below 4.5",
    );
    check(
      a.width === b.width && a.height === b.height && a.fontSize === b.fontSize,
      v.id + ": state changes geometry or text size",
    );
    await disabled.hover({ force: true });
    const hover = await style(disabled);
    check(
      signature(hover) === signature(b),
      v.id + ": hover changes unavailable appearance",
    );
    if (v.aria) {
      await disabled.focus();
      const focus = await style(disabled);
      check(
        signature(focus) === signature(b),
        v.id + ": focus makes unavailable action appear enabled",
      );
      check(
        await disabled.evaluate((e) => e === document.activeElement),
        v.id + ": aria-disabled control lost focusability",
      );
    }
    report.variants.push({
      id: v.id,
      enabled: a,
      disabled: b,
      contrast: contrast(b.color, bg),
    });
  }
  const create = page
    .getByRole("button", { name: "Create dimension", exact: true })
    .filter({ visible: true })
    .last();
  assert.equal(await create.isDisabled(), true);
  const invalid = await style(create);
  check(invalid.opacity === "1", "actual metadata form fades unavailable text");
  await page
    .getByLabel("New dimension stable ID", { exact: true })
    .fill("Product");
  await page.getByLabel("New dimension name", { exact: true }).fill("Products");
  await create.waitFor();
  assert.equal(await create.isEnabled(), true);
  const valid = await style(create);
  check(
    signature(invalid) !== signature(valid),
    "actual metadata form does not show readiness",
  );
  const all = page.locator("#real-work").getByRole("button", { name: /^All/ });
  const waiting = page
    .locator("#real-work")
    .getByRole("button", { name: /^Waiting/ });
  assert.equal(await all.isDisabled(), true);
  assert.equal(await all.getAttribute("aria-pressed"), "true");
  const selected = await style(all),
    unselected = await style(waiting);
  check(
    selected.background !== unselected.background ||
      selected.border !== unselected.border,
    "disabled selected work filter lost its visible selection",
  );
  const next = page
    .locator("#real-pagination")
    .getByRole("button", { name: "Next ready activities", exact: true });
  assert.equal(await next.getAttribute("aria-disabled"), "true");
  await next.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  const box = await next.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  assert.deepEqual(await page.evaluate(() => window.controlFixture.pages), []);
  const beforeFocus = await style(next);
  check(
    beforeFocus.opacity === "1",
    "actual focused unavailable pagination fades",
  );
  await page.keyboard.press("Tab");
  await next.focus();
  const focus = await style(next);
  check(
    focus.outlineStyle !== "none" && parseFloat(focus.outlineWidth) >= 2,
    "unavailable keyboard control lost its focus indicator",
  );
  await page.mouse.move(1, 1);
  await next.blur();
  await page
    .locator("#matrix")
    .screenshot({ path: output.replace(/\.json$/, ".png") });
  report.screens.push(output.replace(/\.json$/, ".png"));
  for (const id of ["real-metadata", "real-work"]) {
    const path = output.replace(/\.json$/, "-" + id + ".png");
    await page.locator("#" + id).screenshot({ path });
    report.screens.push(path);
  }
  await page.emulateMedia({ forcedColors: "active" });
  const forcedSelection = await all.evaluate(
    (e) => getComputedStyle(e).borderTopStyle,
  );
  const forcedUnselected = await waiting.evaluate(
    (e) => getComputedStyle(e).borderTopStyle,
  );
  check(
    forcedSelection === "dashed" && forcedUnselected !== "dashed",
    "forced colors lost the selected unavailable choice",
  );
  await page.keyboard.press("Tab");
  await next.focus();
  const forcedFocus = await style(next);
  check(
    forcedFocus.outlineStyle !== "none" &&
      parseFloat(forcedFocus.outlineWidth) >= 2,
    "forced colors lost keyboard focus",
  );
  report.forcedColors = {
    selectedBorder: forcedSelection,
    unselectedBorder: forcedUnselected,
    focus: forcedFocus,
  };
  report.actualComponents = {
    metadataReadinessVisible: true,
    workSelectionRetained:
      selected.background !== unselected.background ||
      selected.border !== unselected.border,
    ariaDisabledPaginationDoesNotAct: true,
  };
  assert.equal(await page.evaluate(() => window.controlFixture.mutations), 0);
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.unexpectedApi, []);
  assert.deepEqual(await hash(), source);
  report.sourceUnchanged = true;
  report.passed = report.failures.length === 0;
} finally {
  if (browser) await browser.close();
  await server.close();
  await rm(cache, { recursive: true, force: true });
  report.cleanup = {
    browserClosed: true,
    serverClosed: true,
    ownedCacheRemoved: true,
  };
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
}
console.log(
  JSON.stringify({
    passed: report.passed,
    failures: report.failures,
    cleanup: report.cleanup,
  }),
);
if (!report.passed) process.exitCode = 1;
