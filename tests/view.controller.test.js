"use strict";
// Unit test for the view controller: boots a bare `cybersponse` module, loads
// the controller, and drives it with a stubbed network. The soarshelf catalog
// and downloads go through a stubbed native fetch (the controller reads them
// that way, never through $http). The box's widget list, its Advanced
// Development Settings and the install route go through $httpBackend. The pure
// rules are tested in soarshelfModel.test.js.
const crypto = require("crypto");
global.TextDecoder = global.TextDecoder || require("util").TextDecoder; // jsdom has none; the pack reader needs it

global.jasmine = global.jasmine || {};
require("angular");
require("angular-mocks");

angular.module("cybersponse", []); // eslint-disable-line no-undef
global.window.soarshelfModel = require("../widget/widgetAssets/js/soarshelfModel.js");
global.window.soarshelfWizard = require("../widget/widgetAssets/js/soarshelfWizard.js");
require("../widget/view.controller.js");

const CTRL = "soarshelfUpdater108DevCtrl";
const ngModule = window.angular.mock.module; // eslint-disable-line no-undef
const ngInject = window.angular.mock.inject; // eslint-disable-line no-undef

const PKG = Buffer.from("pretend-this-is-a-tgz");
const PKG_SHA = crypto.createHash("sha256").update(PKG).digest("hex");
const NEW_UUID = "11111111-2222-3333-4444-555555555555";

const INDEX = {
  items: [
    { slug: "ztpf-template-map", type: "widget", title: "ZTPF Template Map", version: "1.0.1" },
    { slug: "jinja-editor", type: "widget", title: "Jinja editor", version: "1.2.4" },
    { slug: "fortinet-fortiguard-socaas", type: "connector", title: "SOCaaS", version: "1.0.0" },
    { slug: "fortinet-fortiflex", type: "connector", title: "FortiFlex", version: "1.1.0" },
    { slug: "mini-pack", type: "solution-pack", title: "Mini pack", version: "1.0.0" },
    { slug: "approve-pb", type: "playbook", title: "Approve pb", version: "1.0.0" },
  ],
};
function detailFor(sha) {
  return {
    "ztpf-template-map": { download: { path: "/downloads/x.tgz", filename: "ztpTemplateMap-1.0.1.tgz", sha256: sha, bytes: PKG.length }, widget: { name: "ztpTemplateMap" } },
    "jinja-editor": { download: { path: "/downloads/j.tgz", filename: "j.tgz", sha256: "cd", bytes: 1 }, widget: { name: "jinjaEditor" } },
    "fortinet-fortiguard-socaas": { download: null, connectors: ["fortinet-socaas"] },
  };
}
const DEV_UUID = "22222222-3333-4444-5555-666666666666";
// The Advanced Development Settings record as the box lists it. `flags` is the
// values[0] entry, so a test can check the other flags survive a write.
function settingsFor(byow, flags) {
  const entry = Object.assign({ allowCustomConnector: true, allow_ai_agent: true, allowCustomWidget: byow }, flags || {});
  return {
    "hydra:member": [
      { name: "Some other record", uuid: "99999999-0000-0000-0000-000000000000", privateValues: {} },
      { name: "Advanced Development Settings", uuid: DEV_UUID, privateValues: { values: [entry] } },
    ],
  };
}

function jsonResponse(body) {
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
}

// opts: { installed, byow, sha, downloadBytes, afterInstall (widget list once installed),
//   connectors / connectorsAfter (box connector list before / after a connector upload),
//   configs ({ "<install id>": [config rows] }), extraDetail (catalog detail by slug) }
function setup(opts) {
  const state = {
    widgets: opts.installed,
    byow: !!opts.byow,
    flags: Object.assign({ allowCustomConnector: true, allow_ai_agent: true }, opts.devFlags || {}),
    connectorList: opts.connectors || [],
    packs: opts.packs || [],
    collections: opts.collections || [],
    configsById: opts.configs || {},
    calls: { posts: [], puts: [], devGets: [], downloads: [], catalogOpts: [], settingsPuts: [], configGets: [],
      packUploads: [], collectionPosts: [], deletes: [], workflowPuts: [], generates: [], triggers: [], discards: [] },
    workflows: opts.workflows || {},
    jobOptions: opts.jobOptions || null,
  };
  const detail = Object.assign(detailFor(opts.sha || PKG_SHA), opts.extraDetail || {});
  const downloadBytes = opts.downloadBytes || PKG;

  // Catalog and downloads: the controller's native fetch calls.
  global.fetch = jest.fn((url, fetchOpts) => {
    if (/\/data\/index\.json$/.test(url)) { state.calls.catalogOpts.push(fetchOpts || {}); return jsonResponse(INDEX); }
    if (/\/data\/items\/.*\.json$/.test(url)) {
      state.calls.catalogOpts.push(fetchOpts || {});
      const slug = decodeURIComponent(url.split("/data/items/")[1].replace(/\.json$/, ""));
      return jsonResponse(detail[slug]);
    }
    if (/\/downloads\//.test(url)) {
      state.calls.downloads.push(url);
      return Promise.resolve({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(downloadBytes.buffer.slice(downloadBytes.byteOffset, downloadBytes.byteOffset + downloadBytes.byteLength)) });
    }
    return Promise.reject(new Error("unexpected fetch " + url));
  });

  let $scope;
  let $httpBackend;
  let $timeout;
  ngModule("cybersponse");
  ngInject((_$rootScope_, _$controller_, _$httpBackend_, _$timeout_) => {
    ROOT = _$rootScope_;
    $httpBackend = _$httpBackend_;
    $timeout = _$timeout_;
    // The Advanced Development Settings record: GET reads the flag as the PUT left
    // it; PUT (the Enable write) is refused with opts.byowWriteFail when set.
    $httpBackend.whenGET(/\/api\/3\/system_settings/).respond(() => [200, settingsFor(state.byow, state.flags)]);
    $httpBackend.whenPUT(/\/api\/3\/system_settings\//).respond((method, url, data) => {
      const body = JSON.parse(data);
      state.calls.settingsPuts.push({ url, data: body });
      if (opts.byowWriteFail) {
        return [opts.byowWriteFail, { message: opts.byowWriteFail === 403 ? "Access Denied." : "Validation failed." }];
      }
      const entry = body.privateValues.values[0];
      state.byow = entry.allowCustomWidget === true;
      const { allowCustomWidget, ...rest } = entry; // eslint-disable-line no-unused-vars
      state.flags = rest;
      return [200, { uuid: DEV_UUID }];
    });
    $httpBackend.whenGET(/\/api\/integration\/connectors\//).respond(() => (opts.connectorsFail ? [500, { error: "down" }] : [200, { status: "OK", totalItems: state.connectorList.length, nextPage: null, data: state.connectorList }]));
    $httpBackend.whenGET(/\/api\/integration\/configuration\//).respond((method, url) => {
      state.calls.configGets.push(url);
      const id = decodeURIComponent((url.match(/connector=([^&]+)/) || [])[1] || "");
      return [200, { status: "OK", data: state.configsById[id] || [] }];
    });
    $httpBackend.whenGET(/\/api\/3\/widgets\/development\//).respond((method, url) => {
      state.calls.devGets.push(url);
      return [200, { "@id": "/api/3/widgets/" + NEW_UUID, name: "ztpTemplateMap", version: "1.0.1", draft: true, installed: false, tree: [{ x: 1 }] }];
    });
    $httpBackend.whenGET(/\/api\/3\/widgets\?/).respond(() => [200, { "hydra:member": state.widgets }]);
    // Solution packs and playbook collections on the box (empty unless a case says otherwise).
    // opts.packLateAfter: after the upload the box lists the pack only on the Nth read-back (Infinity = never).
    $httpBackend.whenPOST(/\/api\/query\/solutionpacks/).respond(() => {
      if (state.uploaded && opts.packLateAfter && state.packs.length === 0) {
        state.packReads = (state.packReads || 0) + 1;
        if (state.packReads >= opts.packLateAfter) state.packs = [{ uuid: "p-1", name: "miniDemoPack", version: "1.0.0", draft: false }];
      }
      return [200, { "hydra:member": state.packs || [] }];
    });
    // The list only: exact path or query, so the single-collection read below is not answered with the list.
    $httpBackend.whenGET(/\/api\/3\/workflow_collections(\?|$)/).respond(() => [200, { "hydra:member": state.collections || [] }]);
    $httpBackend.whenPOST(/\/api\/3\/solutionpacks\/install/).respond((method, url, data) => {
      state.calls.posts.push({ url, data });
      if (/\$type=connector/.test(url) && opts.connectorUploadFail) {
        // The box removes the active connector before it validates the upload; a rejection is not undone.
        state.connectorList = opts.connectorAfterFail || [];
        return [opts.connectorUploadFail.status, opts.connectorUploadFail.body];
      }
      const body = typeof data === "string" ? JSON.parse(data) : data;
      if (body && body.name && opts.restoreList && !/\$type=/.test(url)) {
        state.calls.restores = (state.calls.restores || []).concat([body]);
        state.connectorList = opts.restoreList;
        return [200, { name: data.name, version: data.version }];
      }
      if (/\$type=connector/.test(url) && opts.connectorsAfter) state.connectorList = opts.connectorsAfter;
      if (/\$type=solutionpack/.test(url)) {
        state.calls.packUploads.push(url);
        state.uploaded = true;
        state.packs = opts.packLateAfter ? [] : [{ uuid: "p-1", name: "miniDemoPack", version: "1.0.0", draft: false }];
        return [200, { name: "miniDemoPack", version: "1.0.0", importJob: { uuid: "job-1" } }];
      }
      return [200, { uuid: NEW_UUID, name: "ztpTemplateMap", version: "1.0.1", draft: true }];
    });
    $httpBackend.whenPOST(/\/api\/3\/workflow_collections$/).respond((method, url, data) => {
      const body = JSON.parse(data);
      state.calls.collectionPosts.push(body);
      state.collections = (state.collections || []).concat([{ uuid: body.uuid, name: body.name }]);
      state.workflows[body.uuid] = body.workflows || [];
      return [200, { uuid: body.uuid, name: body.name }];
    });
    $httpBackend.whenGET(/\/api\/3\/workflow_collections\/[^?]+\?/).respond((method, url) => {
      const uuid = decodeURIComponent(url.match(/workflow_collections\/([^?]+)\?/)[1]);
      return [200, { uuid, workflows: state.workflows[uuid] || [] }];
    });
    $httpBackend.whenDELETE(/\/api\/3\/workflow_collections\//).respond((method, url) => {
      state.calls.deletes.push(url);
      const uuid = url.match(/workflow_collections\/([^?]+)/)[1];
      state.collections = (state.collections || []).filter((c) => c.uuid !== uuid);
      return [200, {}];
    });
    $httpBackend.whenPUT(/\/api\/3\/workflows\//).respond((method, url, data) => {
      state.calls.workflowPuts.push({ url, data: JSON.parse(data) });
      return [200, {}];
    });
    $httpBackend.whenGET(/\/api\/3\/import_jobs\/job-1/).respond(() => [200, { status: opts.jobStatus || "Import Complete", options: state.jobOptions || {} }]);
    $httpBackend.whenGET(/\/api\/import\/job-1/).respond(() => { state.calls.generates.push(1); return [200, {}]; });
    $httpBackend.whenPUT(/\/api\/import\/job-1/).respond(() => { state.calls.triggers.push(1); return [200, {}]; });
    $httpBackend.whenDELETE(/\/api\/3\/import_jobs\/job-1/).respond(() => { state.calls.discards.push(1); return [200, {}]; });
    $httpBackend.whenPUT(/\/api\/3\/widgets\//).respond((method, url, data) => {
      state.calls.puts.push({ url, data: JSON.parse(data) });
      state.widgets = opts.afterInstall || [{ name: "ztpTemplateMap", version: "1.0.1", draft: false }];
      return [200, { name: "ztpTemplateMap", version: "1.0.1", draft: false, installed: true }];
    });
    $scope = _$rootScope_.$new();
    _$controller_(CTRL, { $scope, config: opts.config || {} });
  });
  return { $scope, $httpBackend, $timeout, state };
}

const OLD = [{ name: "ztpTemplateMap", version: "1.0.0", draft: false }];

// Wait for the controller's initial load: native catalog fetches and the
// mocked box calls, flushed as they appear.
let ROOT;
async function ready($httpBackend) {
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 0));
    ROOT.$digest();
    try { $httpBackend.flush(); } catch (e) { /* nothing pending yet */ }
    ROOT.$digest();
  }
}

// Let the promise chain run and flush each mocked HTTP request or poll timer as
// it appears, until the update settles.
async function settle(maybePromise, $httpBackend, $timeout, max = 60) {
  const promise = Promise.resolve(maybePromise);
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  for (let i = 0; i < max && !done; i++) {
    await new Promise((r) => setTimeout(r, 0));
    ROOT.$digest();
    try { $httpBackend.flush(); } catch (e) { /* nothing pending yet */ }
    try { $timeout.flush(1000); } catch (e) { /* no poll timer pending */ }
    ROOT.$digest();
  }
  return promise;
}

// The install step hashes with crypto.subtle; give the window node's webcrypto.
function withSubtle(fn) {
  const realCrypto = Object.getOwnPropertyDescriptor(window, "crypto");
  Object.defineProperty(window, "crypto", { value: { subtle: crypto.webcrypto.subtle }, configurable: true });
  return Promise.resolve().then(fn).finally(() => {
    if (realCrypto) Object.defineProperty(window, "crypto", realCrypto);
  });
}

describe("soarshelfUpdater view controller", () => {
  test("marks an installed older widget as update-available", async () => {
    const { $scope, $httpBackend } = setup({ installed: OLD, byow: true });
    await ready($httpBackend);
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    expect(ztp.status).toBe("update-available");
    expect(ztp.canUpdate).toBe(true);
  });

  test("header counts, badge labels and the catalog read time reach the view", async () => {
    const { $scope, $httpBackend } = setup({ installed: OLD, byow: true });
    await ready($httpBackend);
    expect($scope.counts).toEqual({ installed: 1, updates: 1 });
    expect($scope.catalogReadAt).toMatch(/\d/);
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    expect(ztp.statusLabel).toBe("Update available");
    expect(ztp.statusTone).toBe("warn");
  });

  test("a finished update shows the ok tone and the row becomes Up to date", async () => {
    const { $scope, $httpBackend, $timeout } = setup({ installed: OLD, byow: true, afterInstall: [{ name: "ztpTemplateMap", version: "1.0.1", draft: false }] });
    await ready($httpBackend);
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    await withSubtle(() => settle($scope.update(ztp), $httpBackend, $timeout));
    expect($scope.toneOf("ztpf-template-map")).toBe("ok");
    expect($scope.counts.updates).toBe(0);
    const after = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    expect(after.statusLabel).toBe("Up to date");
  });

  test("a connector read that keeps failing is reported, not shown as an empty connector list", async () => {
    const { $scope, $httpBackend, $timeout } = setup({ installed: OLD, byow: true, connectorsFail: true });
    await ready($httpBackend);
    for (let i = 0; i < 3; i++) {
      try { $timeout.flush(1000); } catch (e) { /* no retry pending */ }
      await ready($httpBackend);
    }
    expect($scope.connectorsOk).toBe(false);
    expect($scope.rows.some((r) => r.type === "connector")).toBe(false);
  });

  test("reads the catalog with native fetch and no Authorization header", async () => {
    const { $scope, $httpBackend, state } = setup({ installed: OLD, byow: true });
    await ready($httpBackend);
    expect(state.calls.catalogOpts.length).toBeGreaterThan(0);
    for (const o of state.calls.catalogOpts) {
      expect(o.credentials).toBe("omit");
      expect(o.headers && o.headers.Authorization).toBeUndefined();
    }
    expect($scope.rows.length).toBe(1);
  });

  test("reads Build Your Own Widget on from the Advanced Development Settings record", async () => {
    const { $scope, $httpBackend } = setup({ installed: OLD, byow: true });
    await ready($httpBackend);
    expect($scope.byow).toBe(true);
  });

  test("reads Build Your Own Widget off when the flag is false", async () => {
    const { $scope, $httpBackend } = setup({ installed: OLD, byow: false });
    await ready($httpBackend);
    expect($scope.byow).toBe(false);
  });

  test("hides items that are not installed unless the toggle is on", async () => {
    const { $scope, $httpBackend } = setup({ installed: [{ name: "ztpTemplateMap", version: "1.0.1", draft: false }], byow: true });
    await ready($httpBackend);
    expect($scope.rows.map((r) => r.slug)).toEqual(["ztpf-template-map"]);
    expect($scope.rows[0].status).toBe("up-to-date");
  });

  test("a connector with no box name match is not listed, so it offers no Update", async () => {
    const { $scope, $httpBackend } = setup({ installed: [], byow: true });
    await ready($httpBackend);
    expect($scope.rows.some((r) => r.type === "connector")).toBe(false);
  });

  test("an installed connector matched by its catalog connectors[] name is listed as link-only, never installed", async () => {
    const { $scope, $httpBackend, state } = setup({
      installed: OLD,
      byow: true,
      connectors: [{ name: "fortinet-socaas", version: "0.9.0" }],
    });
    await ready($httpBackend);
    const socaas = $scope.rows.find((r) => r.slug === "fortinet-fortiguard-socaas");
    expect(socaas).toBeDefined();
    expect(socaas.installed.version).toBe("0.9.0");
    expect(socaas.status).toBe("update-available");
    expect(socaas.canUpdate).toBe(false);
    await withSubtle(() => settle($scope.update(socaas), $httpBackend, { flush() {} }));
    expect(state.calls.downloads).toHaveLength(0);
    expect(state.calls.posts).toHaveLength(0);
  });

  // A connector with a verified package in the catalog and an older install on the box.
  const FLEX_DETAIL = {
    "fortinet-fortiflex": {
      download: { path: "/downloads/fortiflex.tgz", filename: "fortinet-fortiflex_1.1.0.tgz", sha256: PKG_SHA, bytes: PKG.length },
      connectors: ["fortinet-fortiflex"],
    },
  };
  const FLEX_OLD = [{ id: 183, name: "fortinet-fortiflex", version: "1.0.0" }];
  const FLEX_NEW = [{ id: 185, name: "fortinet-fortiflex", version: "1.1.0" }];
  const LAB = { config_id: "c-lab", name: "Lab" };

  test("a connector with a verified newer package offers Update without Build Your Own Widget", async () => {
    const { $scope, $httpBackend } = setup({ installed: [], byow: false, connectors: FLEX_OLD, extraDetail: FLEX_DETAIL, configs: { 183: [LAB] } });
    await ready($httpBackend);
    const flex = $scope.rows.find((r) => r.slug === "fortinet-fortiflex");
    expect(flex.status).toBe("update-available");
    expect(flex.canUpdateConnector).toBe(true);
  });

  test("connector Update uploads with $replace=true, reads back, and reports the configurations kept", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({
      installed: [], byow: false, connectors: FLEX_OLD, connectorsAfter: FLEX_NEW,
      extraDetail: FLEX_DETAIL, configs: { 183: [LAB], 185: [LAB] },
    });
    await ready($httpBackend);
    const flex = $scope.rows.find((r) => r.slug === "fortinet-fortiflex");
    await withSubtle(() => settle($scope.updateConnector(flex), $httpBackend, $timeout));
    expect(state.calls.posts).toHaveLength(1);
    expect(state.calls.posts[0].url).toBe("/api/3/solutionpacks/install?$type=connector&$replace=true");
    expect(state.calls.configGets.some((u) => u.includes("connector=183"))).toBe(true);
    expect(state.calls.configGets.some((u) => u.includes("connector=185"))).toBe(true);
    expect($scope.progress["fortinet-fortiflex"]).toBe("Updated to 1.1.0. Configurations kept: 1.");
  });

  test("connector Update reports a configuration that is gone after the upgrade by name, never as kept", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({
      installed: [], byow: false, connectors: FLEX_OLD, connectorsAfter: FLEX_NEW,
      extraDetail: FLEX_DETAIL, configs: { 183: [LAB], 185: [] },
    });
    await ready($httpBackend);
    const flex = $scope.rows.find((r) => r.slug === "fortinet-fortiflex");
    await withSubtle(() => settle($scope.updateConnector(flex), $httpBackend, $timeout));
    expect(state.calls.posts).toHaveLength(1);
    expect($scope.progress["fortinet-fortiflex"]).toMatch(/Updated to 1\.1\.0, but 1 configuration\(s\) are missing: Lab/);
    expect($scope.progress["fortinet-fortiflex"]).not.toMatch(/kept/);
  });

  test("a rejected connector Update shows the server's response message, not a bare Update failed", async () => {
    const { $scope, $httpBackend, $timeout } = setup({
      installed: [], byow: false, connectors: FLEX_OLD, connectorsAfter: FLEX_NEW, extraDetail: FLEX_DETAIL,
      configs: { 183: [LAB] }, connectorUploadFail: { status: 400, body: { message: "Connector with same name is already active." } },
      connectorAfterFail: [], restoreList: FLEX_OLD,
    });
    await ready($httpBackend);
    const flex = $scope.rows.find((r) => r.slug === "fortinet-fortiflex");
    await withSubtle(() => settle($scope.updateConnector(flex), $httpBackend, $timeout));
    expect($scope.progress["fortinet-fortiflex"]).toMatch(/Connector with same name is already active\./);
    expect($scope.progress["fortinet-fortiflex"]).not.toBe("Update failed.");
  });

  test("a failed connector Update that leaves the box without the connector reinstalls the installed version", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({
      installed: [], byow: false, connectors: FLEX_OLD, connectorsAfter: FLEX_NEW, extraDetail: FLEX_DETAIL,
      configs: { 183: [LAB] }, connectorUploadFail: { status: 500, body: { message: "boom" } },
      connectorAfterFail: [], restoreList: FLEX_OLD,
    });
    await ready($httpBackend);
    const flex = $scope.rows.find((r) => r.slug === "fortinet-fortiflex");
    await withSubtle(() => settle($scope.updateConnector(flex), $httpBackend, $timeout));
    expect(state.calls.restores).toEqual([{ name: "fortinet-fortiflex", version: "1.0.0" }]);
    expect($scope.progress["fortinet-fortiflex"]).toMatch(/Restored fortinet-fortiflex 1\.0\.0 from Content Hub/);
  });

  test("a failed connector Update while the box still lists the old version does not reinstall anything", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({
      installed: [], byow: false, connectors: FLEX_OLD, connectorsAfter: FLEX_NEW, extraDetail: FLEX_DETAIL,
      configs: { 183: [LAB] }, connectorUploadFail: { status: 400, body: { message: "bad package" } },
      connectorAfterFail: FLEX_OLD, restoreList: FLEX_OLD,
    });
    await ready($httpBackend);
    const flex = $scope.rows.find((r) => r.slug === "fortinet-fortiflex");
    await withSubtle(() => settle($scope.updateConnector(flex), $httpBackend, $timeout));
    expect(state.calls.restores).toBeUndefined();
    expect($scope.progress["fortinet-fortiflex"]).toMatch(/bad package/);
  });

  // The picture overlay is moved to document.body in the browser (checked in e2e); here its state, page lock and keys.
  const SHOTS_DETAIL = {
    "ztpf-template-map": {
      download: { path: "/downloads/x.tgz", filename: "ztpTemplateMap-1.0.1.tgz", sha256: PKG_SHA, bytes: PKG.length },
      widget: { name: "ztpTemplateMap" },
      screenshots: [{ path: "/shots/1.png", name: "overview.png" }, { path: "/shots/2.png", name: "focus.png" }],
    },
  };
  const keyOn = (key) => document.dispatchEvent(new KeyboardEvent("keydown", { key }));

  test("opening a picture locks page scroll and closing it restores the page", async () => {
    const { $scope, $httpBackend } = setup({ installed: OLD, byow: true, extraDetail: SHOTS_DETAIL });
    await ready($httpBackend);
    const row = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    $scope.openDetail(row);
    $scope.openPreview(0);
    $scope.$digest();
    expect(document.body.style.overflow).toBe("hidden");
    $scope.closePreview();
    $scope.$digest();
    expect(document.body.style.overflow).toBe("");
    $scope.closeDetail();
  });

  test("arrow keys step through the pictures and Escape closes the picture, once per key press", async () => {
    const { $scope, $httpBackend } = setup({ installed: OLD, byow: true, extraDetail: SHOTS_DETAIL });
    await ready($httpBackend);
    const row = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    $scope.openDetail(row);
    $scope.openPreview(0);
    $scope.$digest();
    keyOn("ArrowRight");
    expect($scope.preview).toBe(1);
    keyOn("ArrowLeft");
    expect($scope.preview).toBe(0);
    keyOn("Escape");
    expect($scope.preview).toBe(-1);
    expect(document.body.style.overflow).toBe("");
    $scope.closeDetail();
  });

  test("Escape with no picture open closes the drawer; a picture is not stepped by the drawer's own key handler", async () => {
    const { $scope, $httpBackend } = setup({ installed: OLD, byow: true, extraDetail: SHOTS_DETAIL });
    await ready($httpBackend);
    const row = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    $scope.openDetail(row);
    $scope.openPreview(0);
    $scope.$digest();
    $scope.onDetailKey({ key: "ArrowRight" });
    expect($scope.preview).toBe(0);
    $scope.onDetailKey({ key: "Escape" });
    expect($scope.selected).not.toBeNull();
    keyOn("Escape");
    expect($scope.preview).toBe(-1);
    expect($scope.selected).not.toBeNull();
    $scope.onDetailKey({ key: "Escape" });
    expect($scope.selected).toBeNull();
  });

  test("destroying the widget while a picture is open unlocks the page and stops listening for keys", async () => {
    const { $scope, $httpBackend } = setup({ installed: OLD, byow: true, extraDetail: SHOTS_DETAIL });
    await ready($httpBackend);
    const row = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    $scope.openDetail(row);
    $scope.openPreview(0);
    $scope.$digest();
    $scope.$destroy();
    expect(document.body.style.overflow).toBe("");
    keyOn("ArrowRight");
    expect($scope.preview).toBe(0);
  });

  // Install is two steps: the first click names what will happen, the confirm runs the same install as before.
  test("the first Install click names the version and runs nothing until it is confirmed", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend, state } = setup({ config: TYPES_ALL, downloadBytes: PACK_BYTES, extraDetail: { "mini-pack": packDetail() } });
      await ready($httpBackend);
      const row = rowOf($scope, "mini-pack");
      expect($scope.primaryAction(row)).toBe("Install");
      $scope.requestInstall(row);
      expect(row.pending.label).toBe("Install");
      expect(row.pending.summary).toMatch(/1\.0\.0/);
      expect(row.pending.summary).toMatch(/1 playbook/);
      expect(state.calls.packUploads).toHaveLength(0);
      expect($scope.progress["mini-pack"]).toBeUndefined();
      $scope.$digest();
      expect(state.calls.packUploads).toHaveLength(0);
    });
  });

  test("Cancel clears the confirmation and installs nothing", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend, state } = setup({ config: TYPES_ALL, downloadBytes: PACK_BYTES, extraDetail: { "mini-pack": packDetail() } });
      await ready($httpBackend);
      const row = rowOf($scope, "mini-pack");
      $scope.requestInstall(row);
      $scope.cancelInstall(row);
      expect(row.pending).toBeNull();
      expect(state.calls.packUploads).toHaveLength(0);
    });
  });

  test("Confirm runs the install and a pack offers no next-step link", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend, $timeout, state } = setup({ config: TYPES_ALL, downloadBytes: PACK_BYTES, extraDetail: { "mini-pack": packDetail() } });
      await ready($httpBackend);
      const row = rowOf($scope, "mini-pack");
      $scope.requestInstall(row);
      const ok = await settle($scope.confirmInstall(row), $httpBackend, $timeout);
      expect(ok).toBe(true);
      expect(row.pending).toBeNull();
      expect(state.calls.packUploads).toEqual(["/api/3/solutionpacks/install?$type=solutionpack"]);
      expect($scope.toneOf("mini-pack")).toBe("ok");
      expect($scope.nextLabel(row)).toBe("");
    });
  });

  test("an outdated widget offers Update and a missing one offers Install; a connector offers nothing while custom connectors are off", async () => {
    const { $scope, $httpBackend } = setup({ installed: OLD, byow: true, extraDetail: SHOTS_DETAIL, devFlags: { allowCustomConnector: false } });
    await ready($httpBackend);
    expect($scope.primaryAction($scope.rows.find((r) => r.slug === "ztpf-template-map"))).toBe("Update");
    expect($scope.primaryAction({ type: "connector", canInstall: true })).toBe("");
  });

  test("connector Update with a sha256 mismatch refuses before the upload", async () => {
    const badDetail = {
      "fortinet-fortiflex": { download: { path: "/downloads/fortiflex.tgz", filename: "f.tgz", sha256: "ab".repeat(32), bytes: 1 }, connectors: ["fortinet-fortiflex"] },
    };
    const { $scope, $httpBackend, $timeout, state } = setup({
      installed: [], byow: false, connectors: FLEX_OLD, connectorsAfter: FLEX_NEW,
      extraDetail: badDetail, configs: { 183: [LAB] },
    });
    await ready($httpBackend);
    const flex = $scope.rows.find((r) => r.slug === "fortinet-fortiflex");
    await withSubtle(() => settle($scope.updateConnector(flex), $httpBackend, $timeout));
    expect(state.calls.posts).toHaveLength(0);
    expect($scope.progress["fortinet-fortiflex"]).toMatch(/sha256 mismatch/);
  });

  test("BYOW off: the row explains and links, and update() sends nothing to the box", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({ installed: OLD, byow: false });
    await ready($httpBackend);
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    expect(ztp.canUpdate).toBe(true);
    expect(ztp.downloadUrl).toBe("https://soarshelf.cse-fortisoar.com/downloads/x.tgz");
    await withSubtle(() => settle($scope.update(ztp), $httpBackend, $timeout));
    expect(state.calls.downloads).toHaveLength(0);
    expect(state.calls.posts).toHaveLength(0);
    expect(state.calls.puts).toHaveLength(0);
    expect($scope.progress["ztpf-template-map"]).toMatch(/Build Your Own Widget is off/);
  });

  test("a sha256 mismatch refuses to install: the package is downloaded, then no install call is made", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({ installed: OLD, byow: true, downloadBytes: Buffer.from("tampered") });
    await ready($httpBackend);
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    await withSubtle(() => settle($scope.update(ztp), $httpBackend, $timeout));
    expect($scope.progress["ztpf-template-map"]).toMatch(/sha256 mismatch|Not installed/i);
    expect($scope.progress["ztpf-template-map"]).not.toMatch(/^Installed|^Updated/);
    expect(state.calls.downloads).toHaveLength(1);
    expect(state.calls.posts).toHaveLength(0);
    expect(state.calls.puts).toHaveLength(0);
  });

  test("BYOW on + matching sha: uploads as application/gzip to the installer, publishes, and confirms live", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({ installed: OLD, byow: true, afterInstall: [{ name: "ztpTemplateMap", version: "1.0.1", draft: false }] });
    await ready($httpBackend);
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    await withSubtle(() => settle($scope.update(ztp), $httpBackend, $timeout));
    expect(state.calls.posts).toHaveLength(1);
    expect(state.calls.posts[0].url).toBe("/api/3/solutionpacks/install?$type=widget&$replace=true");
    const file = state.calls.posts[0].data.get("file");
    expect(file.type).toBe("application/gzip");
    expect(file.name).toBe("ztpTemplateMap-1.0.1.tgz");
    expect(state.calls.devGets).toEqual(["/api/3/widgets/development/" + NEW_UUID]);
    expect(state.calls.puts).toHaveLength(1);
    expect(state.calls.puts[0].url).toBe("/api/3/widgets/" + NEW_UUID);
    expect(state.calls.puts[0].data.draft).toBe(false);
    expect(state.calls.puts[0].data.installed).toBe(true);
    expect(state.calls.puts[0].data.tree).toBeUndefined();
    expect($scope.progress["ztpf-template-map"]).toBe("Updated.");
  });

  test("BYOW on but the box never shows the widget live: the update reports it instead of 'Updated'", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({ installed: OLD, byow: true, afterInstall: OLD });
    await ready($httpBackend);
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    await withSubtle(() => settle($scope.update(ztp), $httpBackend, $timeout));
    expect(state.calls.puts).toHaveLength(1);
    expect($scope.progress["ztpf-template-map"]).toMatch(/not live yet/);
  });

  test("Enable: asking shows the confirm step and sends nothing to the box", async () => {
    const { $scope, $httpBackend, state } = setup({ installed: OLD, byow: false });
    await ready($httpBackend);
    expect($scope.byowConfirming).toBe(false);
    $scope.askEnableByow();
    expect($scope.byowConfirming).toBe(true);
    expect(state.calls.settingsPuts).toHaveLength(0);
  });

  test("Enable + confirm writes allowCustomWidget true, keeps the other flags, reads back on, and then allows Update", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({
      installed: OLD,
      byow: false,
      devFlags: { allowCustomConnector: true, allow_ai_agent: false },
      afterInstall: [{ name: "ztpTemplateMap", version: "1.0.1", draft: false }],
    });
    await ready($httpBackend);
    $scope.askEnableByow();
    await settle($scope.enableByow(), $httpBackend, $timeout);
    expect(state.calls.settingsPuts).toHaveLength(1);
    // the $relationships query rides on the URL, as pyfsr's PUT sends it
    expect(state.calls.settingsPuts[0].url).toMatch(new RegExp("^/api/3/system_settings/" + DEV_UUID + "(\\?|$)"));
    expect(state.calls.settingsPuts[0].data).toEqual({
      privateValues: { values: [{ allowCustomConnector: true, allow_ai_agent: false, allowCustomWidget: true }] },
    });
    expect($scope.byow).toBe(true);
    expect($scope.byowConfirming).toBe(false);
    expect($scope.byowError).toBe("");
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    expect(ztp.canUpdate).toBe(true);
    await withSubtle(() => settle($scope.update(ztp), $httpBackend, $timeout));
    expect(state.calls.posts).toHaveLength(1);
    expect($scope.progress["ztpf-template-map"]).toBe("Updated.");
  });

  test("Enable refused with 403: the server's message and the by-hand location are shown, and Update stays off", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({ installed: OLD, byow: false, byowWriteFail: 403 });
    await ready($httpBackend);
    $scope.askEnableByow();
    await settle($scope.enableByow(), $httpBackend, $timeout);
    expect(state.calls.settingsPuts).toHaveLength(1);
    expect($scope.byow).toBe(false);
    expect($scope.byowError).toMatch(/HTTP 403/);
    expect($scope.byowError).toMatch(/Server said: Access Denied\./);
    expect($scope.byowError).toMatch(/System Configuration > Advanced Development Features/);
    expect(state.calls.posts).toHaveLength(0);
  });

  test("Enable refused with a server error: its message is shown with the by-hand location", async () => {
    const { $scope, $httpBackend, $timeout } = setup({ installed: OLD, byow: false, byowWriteFail: 400 });
    await ready($httpBackend);
    await settle($scope.enableByow(), $httpBackend, $timeout);
    expect($scope.byow).toBe(false);
    expect($scope.byowError).toMatch(/Server said: Validation failed\./);
    expect($scope.byowError).toMatch(/by hand/);
  });

  test("Enable when the box already reads the flag on sends no write", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({ installed: OLD, byow: true });
    await ready($httpBackend);
    const ok = await settle($scope.enableByow(), $httpBackend, $timeout);
    expect(ok).toBe(true);
    expect(state.calls.settingsPuts).toHaveLength(0);
  });

  test("a connector that is not installed gets Install; it uploads with $replace=false and reports the next step", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({
      installed: [], byow: true, connectors: [], connectorsAfter: FLEX_NEW, extraDetail: FLEX_DETAIL,
    });
    await ready($httpBackend);
    $scope.setStatus("notInstalled");
    const flex = $scope.rows.find((r) => r.slug === "fortinet-fortiflex");
    expect(flex.status).toBe("not-installed");
    expect(flex.canInstall).toBe(true);
    await withSubtle(() => settle($scope.installConnector(flex), $httpBackend, $timeout));
    expect(state.calls.posts).toHaveLength(1);
    expect(state.calls.posts[0].url).toBe("/api/3/solutionpacks/install?$type=connector&$replace=false");
    expect($scope.progress["fortinet-fortiflex"]).toBe("Installed 1.1.0. Add a configuration in Connectors.");
    expect($scope.toneOf("fortinet-fortiflex")).toBe("ok");
  });

  test("with custom connectors off, connector Install and Update send nothing", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({
      installed: [], byow: true, connectors: [], extraDetail: FLEX_DETAIL, devFlags: { allowCustomConnector: false },
    });
    await ready($httpBackend);
    expect($scope.customConnectors).toBe(false);
    $scope.setStatus("notInstalled");
    const flex = $scope.rows.find((r) => r.slug === "fortinet-fortiflex");
    await withSubtle(() => settle($scope.installConnector(flex), $httpBackend, $timeout));
    expect(state.calls.posts).toHaveLength(0);
    expect(state.calls.downloads).toHaveLength(0);
    expect($scope.progress["fortinet-fortiflex"]).toMatch(/Custom connectors are off/);
  });

  test("Enable turns on both flags in one write when both are off, keeping the agent flag", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({
      installed: OLD, byow: false, devFlags: { allowCustomConnector: false },
    });
    await ready($httpBackend);
    await settle($scope.enableByow(), $httpBackend, $timeout);
    expect(state.calls.settingsPuts).toHaveLength(1);
    const entry = state.calls.settingsPuts[0].data.privateValues.values[0];
    expect(entry.allowCustomWidget).toBe(true);
    expect(entry.allowCustomConnector).toBe(true);
    expect(entry.allow_ai_agent).toBe(true);
    expect($scope.byow).toBe(true);
    expect($scope.customConnectors).toBe(true);
  });

  test("a widget that is not installed gets Install (Build Your Own Widget on) and reports Installed", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({ installed: [], byow: true });
    await ready($httpBackend);
    $scope.setStatus("notInstalled");
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    expect(ztp.canInstall).toBe(true);
    await withSubtle(() => settle($scope.update(ztp), $httpBackend, $timeout));
    expect(state.calls.posts).toHaveLength(1);
    expect($scope.progress["ztpf-template-map"]).toMatch(/^Installed\./);
    expect($scope.toneOf("ztpf-template-map")).toBe("ok");
  });
});

// ---- Solution packs and playbook collections --------------------------------
// The packaged zip and collection envelope are real bytes: the controller verifies
// the sha256 and reads them, so the tests exercise the same code the widget runs.
function zipOf(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const data = Buffer.from(e.data, "utf8");
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, data);
    centrals.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
const PACK_BYTES = zipOf([
  { name: "export_x/info.json", data: JSON.stringify({ name: "miniDemoPack", version: "1.0.0", label: "Mini demo pack" }) },
  { name: "export_x/playbooks/Mini Demo/Say Hello.json", data: "{}" },
]);
const ENVELOPE_BYTES = Buffer.from(JSON.stringify({ type: "workflow_collections", data: [{ name: "Compiler Examples", uuid: "c-ex-1", id: 3,
  workflows: [{ name: "Confirm", uuid: "w-1", isPrivate: true }, { name: "Second", uuid: "w-2" }] }] }));
const shaOf = (b) => crypto.createHash("sha256").update(b).digest("hex");

function packDetail(over) {
  return Object.assign({
    slug: "mini-pack", type: "solution-pack", title: "Mini pack", version: "1.0.0",
    download: { path: "/downloads/mini.zip", filename: "mini-1.0.0.zip", sha256: shaOf(PACK_BYTES), bytes: PACK_BYTES.length },
    collections: [{ name: "Mini Demo", playbooks: [{ name: "Say Hello" }] }],
    dependencies: { connectors: [], solutionPacks: [], modules: [] },
  }, over || {});
}
function playbookDetail(over) {
  return Object.assign({
    slug: "approve-pb", type: "playbook", title: "Approve pb", version: "1.0.0",
    download: { path: "/downloads/approve.json", filename: "approve-1.0.0.json", sha256: shaOf(ENVELOPE_BYTES), bytes: ENVELOPE_BYTES.length },
    collections: [{ name: "Compiler Examples", playbooks: [{ name: "Confirm" }, { name: "Second" }] }],
    dependencies: { connectors: [], solutionPacks: [], modules: [] },
  }, over || {});
}
const TYPES_ALL = { catalogBaseUrl: "https://soarshelf.test", types: ["solution-pack", "playbook"], showNotInstalled: true };

function rowOf($scope, slug) { return $scope.rows.find((r) => r.slug === slug); }

describe("solution packs and playbook collections", () => {
  test("a pack on the box shows Installed-state and Replace, not Install", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend } = setup({ config: TYPES_ALL, packs: [{ uuid: "p-1", name: "miniDemoPack", version: "1.0.0", draft: false }],
        downloadBytes: PACK_BYTES, extraDetail: { "mini-pack": packDetail() } });
      await ready($httpBackend);
      const row = rowOf($scope, "mini-pack");
      expect(row.status).toBe("up-to-date");
      expect(row.canInstall).toBe(false);
      expect(row.canReplace).toBe(true);
      expect(row.previewText).toBe("1 playbook");
    });
  });

  test("a pack not on the box installs: solutionpack upload, job to Import Complete, read back", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend, $timeout, state } = setup({ config: TYPES_ALL, downloadBytes: PACK_BYTES, extraDetail: { "mini-pack": packDetail() } });
      await ready($httpBackend);
      const row = rowOf($scope, "mini-pack");
      expect(row.canInstall).toBe(true);
      const ok = await settle($scope.installItem(row), $httpBackend, $timeout);
      expect(ok).toBe(true);
      expect(state.calls.packUploads).toEqual(["/api/3/solutionpacks/install?$type=solutionpack"]);
      expect($scope.progress["mini-pack"]).toBe("Installed Mini demo pack 1.0.0 (1 playbook in the pack).");
      expect(state.calls.triggers).toHaveLength(0);
    });
  });

  test("a pack the box lists only on a later read-back installs (the read-back is retried, not reported at once)", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend, $timeout, state } = setup({ config: TYPES_ALL, downloadBytes: PACK_BYTES,
        packLateAfter: 3, extraDetail: { "mini-pack": packDetail() } });
      await ready($httpBackend);
      const row = rowOf($scope, "mini-pack");
      const ok = await settle($scope.installItem(row), $httpBackend, $timeout);
      expect(ok).toBe(true);
      expect(state.packReads).toBe(3);
      expect($scope.progress["mini-pack"]).toBe("Installed Mini demo pack 1.0.0 (1 playbook in the pack).");
    });
  });

  test("a pack the box never lists is reported only after the read-back backoff (about 60 s in total)", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend, $timeout, state } = setup({ config: TYPES_ALL, downloadBytes: PACK_BYTES,
        packLateAfter: Infinity, extraDetail: { "mini-pack": packDetail() } });
      await ready($httpBackend);
      const row = rowOf($scope, "mini-pack");
      const ok = await settle($scope.installItem(row), $httpBackend, $timeout, 300);
      expect(ok).toBe(false);
      expect(state.packReads).toBe(7); // the first read after the import, then one per backoff wait
      expect($scope.progress["mini-pack"]).toBe("The pack was imported but the box does not list 1.0.0 yet. Check Content Hub.");
    });
  });

  test("a pack whose manifest names another version than the catalogue is refused before the upload", async () => {
    await withSubtle(async () => {
      const bytes = zipOf([{ name: "export_x/info.json", data: JSON.stringify({ name: "miniDemoPack", version: "2.0.0" }) }]);
      const { $scope, $httpBackend, $timeout, state } = setup({ config: TYPES_ALL, downloadBytes: bytes,
        extraDetail: { "mini-pack": packDetail({ download: { path: "/downloads/mini.zip", filename: "m.zip", sha256: shaOf(bytes), bytes: bytes.length } }) } });
      await ready($httpBackend);
      const row = rowOf($scope, "mini-pack");
      await settle($scope.installItem(row), $httpBackend, $timeout);
      expect($scope.progress["mini-pack"]).toMatch(/lists 1\.0\.0 but the package says 2\.0\.0/);
      expect(state.calls.packUploads).toHaveLength(0);
    });
  });

  test("a pack that bundles connector installers is refused at the row, nothing is uploaded", async () => {
    await withSubtle(async () => {
      const bytes = zipOf([
        { name: "export_x/info.json", data: JSON.stringify({ name: "miniDemoPack", version: "1.0.0" }) },
        { name: "export_x/connectors/x-1.0.0.tgz", data: "tgz" },
      ]);
      const { $scope, $httpBackend, $timeout, state } = setup({ config: TYPES_ALL, downloadBytes: bytes,
        extraDetail: { "mini-pack": packDetail({ download: { path: "/downloads/mini.zip", filename: "m.zip", sha256: shaOf(bytes), bytes: bytes.length } }) } });
      await ready($httpBackend);
      const row = rowOf($scope, "mini-pack");
      expect(row.canInstall).toBe(false);
      expect(row.unknownNote).toMatch(/bundles connector or widget installers/);
      await settle($scope.installItem(row), $httpBackend, $timeout);
      expect(state.calls.packUploads).toHaveLength(0);
    });
  });

  test("a pack with a sha256 that does not match is refused at the row, nothing is sent", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend, state } = setup({ config: TYPES_ALL, downloadBytes: PACK_BYTES,
        extraDetail: { "mini-pack": packDetail({ download: { path: "/downloads/mini.zip", filename: "m.zip", sha256: "0".repeat(64), bytes: 1 } }) } });
      await ready($httpBackend);
      const row = rowOf($scope, "mini-pack");
      expect(row.canInstall).toBe(false);
      expect(row.unknownNote).toMatch(/sha256 mismatch/);
      expect(state.calls.packUploads).toHaveLength(0);
    });
  });

  test("a pack that needs a missing solution pack is refused, and the missing pack is named", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend, $timeout, state } = setup({ config: TYPES_ALL, downloadBytes: PACK_BYTES,
        extraDetail: { "mini-pack": packDetail({ dependencies: { connectors: [], solutionPacks: [{ name: "fortiEDRPack", version: "1.2.0" }], modules: [] } }) } });
      await ready($httpBackend);
      const row = rowOf($scope, "mini-pack");
      expect(row.canInstall).toBe(false);
      expect(row.depsMissing).toEqual([{ name: "fortiEDRPack", version: "1.2.0", reason: "missing" }]);
      await settle($scope.installItem(row), $httpBackend, $timeout);
      expect(state.calls.packUploads).toHaveLength(0);
    });
  });

  test("a pack whose import would change the schema is discarded and never triggered", async () => {
    await withSubtle(async () => {
      // Each clock read advances 4 s, so the Draft grace (10 s) passes after a few polls.
      let t = 1e12;
      const now = jest.spyOn(Date, "now").mockImplementation(() => (t += 4000));
      try {
        const { $scope, $httpBackend, $timeout, state } = setup({ config: TYPES_ALL, downloadBytes: PACK_BYTES, jobStatus: "Draft",
          jobOptions: { modules: { values: [{ name: "alerts", type: "alerts", changes: [{ field: "tableName", message: "renamed" }] }] } },
          extraDetail: { "mini-pack": packDetail() } });
        await ready($httpBackend);
        const row = rowOf($scope, "mini-pack");
        await settle($scope.installItem(row), $httpBackend, $timeout);
        expect($scope.progress["mini-pack"]).toMatch(/would change the schema/);
        expect(state.calls.triggers).toHaveLength(0);
        expect(state.calls.discards).toHaveLength(1);
      } finally {
        now.mockRestore();
      }
    });
  });

  test("a playbook collection not on the box installs its collection and reads back the playbook count", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend, $timeout, state } = setup({ config: TYPES_ALL, downloadBytes: ENVELOPE_BYTES, extraDetail: { "approve-pb": playbookDetail() } });
      await ready($httpBackend);
      const row = rowOf($scope, "approve-pb");
      expect(row.status).toBe("not-installed");
      expect(row.canInstall).toBe(true);
      await settle($scope.installItem(row), $httpBackend, $timeout);
      expect(state.calls.collectionPosts).toHaveLength(1);
      expect(state.calls.collectionPosts[0].id).toBeUndefined();
      expect($scope.progress["approve-pb"]).toBe("Installed 1 collection, 2 playbooks.");
    });
  });

  test("a playbook collection already on the box is refused until Replace; Replace makes its playbooks public and deletes it first", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend, $timeout, state } = setup({ config: TYPES_ALL, downloadBytes: ENVELOPE_BYTES, extraDetail: { "approve-pb": playbookDetail() },
        collections: [{ uuid: "c-old", name: "Compiler Examples" }], workflows: { "c-old": [{ uuid: "w-old", isPrivate: true }] } });
      await ready($httpBackend);
      const row = rowOf($scope, "approve-pb");
      expect(row.status).toBe("installed");
      expect(row.canInstall).toBe(false);
      expect(row.canReplace).toBe(true);
      const refused = await settle($scope.installItem(row), $httpBackend, $timeout);
      expect(refused).toBe(false);
      expect(state.calls.collectionPosts).toHaveLength(0);
      expect($scope.progress["approve-pb"]).toMatch(/Already installed\. Use Replace to install over it\. Nothing was changed\./);

      await settle($scope.confirmReplace(row), $httpBackend, $timeout);
      expect(state.calls.workflowPuts[0].data).toEqual({ isPrivate: false, owners: [] });
      expect(state.calls.deletes[0]).toContain("c-old?$hardDelete=true");
      expect(state.calls.collectionPosts).toHaveLength(1);
      expect($scope.progress["approve-pb"]).toBe("Installed 1 collection, 2 playbooks.");
    });
  });

  test("a playbook whose sha256 does not match is refused before anything is sent to the box", async () => {
    await withSubtle(async () => {
      const { $scope, $httpBackend, $timeout, state } = setup({ config: TYPES_ALL, downloadBytes: ENVELOPE_BYTES,
        extraDetail: { "approve-pb": playbookDetail({ download: { path: "/downloads/approve.json", filename: "a.json", sha256: "f".repeat(64), bytes: 1 } }) } });
      await ready($httpBackend);
      const row = rowOf($scope, "approve-pb");
      await settle($scope.installItem(row), $httpBackend, $timeout);
      expect($scope.progress["approve-pb"]).toMatch(/sha256 mismatch/);
      expect(state.calls.collectionPosts).toHaveLength(0);
      expect(state.calls.deletes).toHaveLength(0);
    });
  });
});
