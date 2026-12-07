"use strict";
// Unit test for the view controller: boots a bare `cybersponse` module, loads
// the controller, and drives it with a stubbed network. The soarshelf catalog
// and downloads go through a stubbed native fetch (the controller reads them
// that way, never through $http). The box's widget list, its Advanced
// Development Settings and the install route go through $httpBackend. The pure
// rules are tested in soarshelfModel.test.js.
const crypto = require("crypto");

global.jasmine = global.jasmine || {};
require("angular");
require("angular-mocks");

angular.module("cybersponse", []); // eslint-disable-line no-undef
global.window.soarshelfModel = require("../widget/widgetAssets/js/soarshelfModel.js");
require("../widget/view.controller.js");

const CTRL = "soarshelfUpdater102DevCtrl";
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

// opts: { installed, byow, sha, downloadBytes, afterInstall (widget list once installed) }
function setup(opts) {
  const state = {
    widgets: opts.installed,
    byow: !!opts.byow,
    flags: Object.assign({ allowCustomConnector: true, allow_ai_agent: true }, opts.devFlags || {}),
    calls: { posts: [], puts: [], devGets: [], downloads: [], catalogOpts: [], settingsPuts: [] },
  };
  const detail = detailFor(opts.sha || PKG_SHA);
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
    $httpBackend.whenGET(/\/api\/integration\/connectors\//).respond(() => (opts.connectorsFail ? [500, { error: "down" }] : [200, { status: "OK", totalItems: (opts.connectors || []).length, nextPage: null, data: opts.connectors || [] }]));
    $httpBackend.whenGET(/\/api\/3\/widgets\/development\//).respond((method, url) => {
      state.calls.devGets.push(url);
      return [200, { "@id": "/api/3/widgets/" + NEW_UUID, name: "ztpTemplateMap", version: "1.0.1", draft: true, installed: false, tree: [{ x: 1 }] }];
    });
    $httpBackend.whenGET(/\/api\/3\/widgets\?/).respond(() => [200, { "hydra:member": state.widgets }]);
    $httpBackend.whenPOST(/\/api\/3\/solutionpacks\/install/).respond((method, url, data) => {
      state.calls.posts.push({ url, data });
      return [200, { uuid: NEW_UUID, name: "ztpTemplateMap", version: "1.0.1", draft: true }];
    });
    $httpBackend.whenPUT(/\/api\/3\/widgets\//).respond((method, url, data) => {
      state.calls.puts.push({ url, data: JSON.parse(data) });
      state.widgets = opts.afterInstall || [{ name: "ztpTemplateMap", version: "1.0.1", draft: false }];
      return [200, { name: "ztpTemplateMap", version: "1.0.1", draft: false, installed: true }];
    });
    $scope = _$rootScope_.$new();
    _$controller_(CTRL, { $scope, config: {} });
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
async function settle(maybePromise, $httpBackend, $timeout) {
  const promise = Promise.resolve(maybePromise);
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  for (let i = 0; i < 60 && !done; i++) {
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

  test("BYOW off: the row explains and links, and update() sends nothing to the box", async () => {
    const { $scope, $httpBackend, $timeout, state } = setup({ installed: OLD, byow: false });
    await ready($httpBackend);
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    expect(ztp.canUpdate).toBe(true);
    expect(ztp.downloadUrl).toBe("https://soarshelf.pages.dev/downloads/x.tgz");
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
});
