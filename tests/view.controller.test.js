"use strict";
// Unit test for the view controller: boots a bare `cybersponse` module, loads
// the controller, and drives it with a stubbed $http (the soarshelf catalog
// and the box's widget list). The pure rules are tested in soarshelfModel.test.js.
const crypto = require("crypto");

global.jasmine = global.jasmine || {};
require("angular");
require("angular-mocks");

angular.module("cybersponse", []); // eslint-disable-line no-undef
global.window.soarshelfModel = require("../widget/widgetAssets/js/soarshelfModel.js");
require("../widget/view.controller.js");

const CTRL = "soarshelfUpdater100DevCtrl";
const ngModule = window.angular.mock.module; // eslint-disable-line no-undef
const ngInject = window.angular.mock.inject; // eslint-disable-line no-undef

const INDEX = {
  items: [
    { slug: "ztpf-template-map", type: "widget", title: "ZTPF Template Map", version: "1.0.1" },
    { slug: "jinja-editor", type: "widget", title: "Jinja editor", version: "1.2.4" },
    { slug: "fortinet-fortiguard-socaas", type: "connector", title: "SOCaaS", version: "1.0.0" },
  ],
};
const DETAIL = {
  "ztpf-template-map": { download: { path: "/downloads/x.tgz", filename: "x.tgz", sha256: "ab", bytes: 1 }, widget: { name: "ztpTemplateMap" } },
  "jinja-editor": { download: { path: "/downloads/j.tgz", filename: "j.tgz", sha256: "cd", bytes: 1 }, widget: { name: "jinjaEditor" } },
  "fortinet-fortiguard-socaas": { download: null, connectors: ["fortinet-socaas"] },
};

function setup(installedWidgets) {
  let $scope;
  let $httpBackend;
  ngModule("cybersponse");
  ngInject((_$rootScope_, _$controller_, _$httpBackend_) => {
    $httpBackend = _$httpBackend_;
    $httpBackend.whenGET(/\/data\/index\.json$/).respond(INDEX);
    $httpBackend.whenGET(/\/data\/items\/.*\.json$/).respond((method, url) => {
      const slug = decodeURIComponent(url.split("/data/items/")[1].replace(/\.json$/, ""));
      return [200, DETAIL[slug]];
    });
    $httpBackend.whenGET(/\/api\/3\/widgets/).respond({ "hydra:member": installedWidgets });
    $scope = _$rootScope_.$new();
    _$controller_(CTRL, { $scope, config: {} });
  });
  return { $scope, $httpBackend };
}

describe("soarshelfUpdater view controller", () => {
  test("marks an installed older widget as update-available with an Update button", () => {
    const { $scope, $httpBackend } = setup([{ name: "ztpTemplateMap", version: "1.0.0", draft: false }]);
    $httpBackend.flush();
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    expect(ztp.status).toBe("update-available");
    expect(ztp.canUpdate).toBe(true);
  });

  test("hides items that are not installed unless the toggle is on", () => {
    const { $scope, $httpBackend } = setup([{ name: "ztpTemplateMap", version: "1.0.1", draft: false }]);
    $httpBackend.flush();
    expect($scope.rows.map((r) => r.slug)).toEqual(["ztpf-template-map"]);
    expect($scope.rows[0].status).toBe("up-to-date");
  });

  test("a connector with no box name match is not listed, so it offers no Update", () => {
    const { $scope, $httpBackend } = setup([]);
    $httpBackend.flush();
    expect($scope.rows.some((r) => r.type === "connector")).toBe(false);
  });

  test("a sha256 mismatch refuses to install (no install call is made)", async () => {
    const { $scope, $httpBackend } = setup([{ name: "ztpTemplateMap", version: "1.0.0", draft: false }]);
    $httpBackend.flush();
    const ztp = $scope.rows.find((r) => r.slug === "ztpf-template-map");
    const realCrypto = Object.getOwnPropertyDescriptor(window, "crypto");
    global.fetch = jest.fn(() => Promise.resolve({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(Buffer.from("tampered").buffer) }));
    Object.defineProperty(window, "crypto", { value: { subtle: crypto.webcrypto.subtle }, configurable: true });
    try {
      await $scope.update(ztp);
    } finally {
      if (realCrypto) Object.defineProperty(window, "crypto", realCrypto);
    }
    expect($scope.progress["ztpf-template-map"]).toMatch(/sha256|mismatch|Not installed/i);
    expect($scope.progress["ztpf-template-map"]).not.toMatch(/^Installed|^Updated/);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
