/* Copyright start
   MIT License
   Copyright (c) 2026 Your Team
   Copyright end */
"use strict";
// VIEW controller for Soarshelf Updates. Lists the soarshelf items this box
// has installed, with status, and updates a widget in one click: fetch the
// package from soarshelf, verify its sha256 against the catalog, then install
// it. The pure logic lives in widgetAssets/js/soarshelfModel.js.
(function () {
  angular
    .module("cybersponse")
    .controller("soarshelfUpdater100DevCtrl", soarshelfUpdater100DevCtrl);

  soarshelfUpdater100DevCtrl.$inject = ["$scope", "$http", "$q", "config"];

  function soarshelfUpdater100DevCtrl($scope, $http, $q, config) {
    var M = (typeof window !== "undefined" && window.soarshelfModel) || {};
    var defaults = { catalogBaseUrl: M.DEFAULT_CATALOG_BASE, types: ["widget", "connector"], showNotInstalled: false };
    $scope.config = angular.extend({}, defaults, config || {});
    $scope.rows = [];
    $scope.loading = false;
    $scope.error = "";
    $scope.progress = {};

    var base = function () { return M.normalizeBase($scope.config.catalogBaseUrl); };

    function members(resp) {
      var d = resp && resp.data ? resp.data : resp || {};
      return d["hydra:member"] || d.member || [];
    }

    // Box records reduced to {name, version, draft, uuid}. Widgets only for now;
    // connectors use their catalog connector name.
    function loadInstalledWidgets() {
      return $http.get("/api/3/widgets?$limit=500").then(function (resp) {
        return members(resp).map(function (w) {
          return { name: w.name, version: w.version, draft: !!w.draft, uuid: w.uuid || w["@id"] };
        });
      });
    }

    function loadDetail(slug) {
      return $http.get(base() + "/data/items/" + encodeURIComponent(slug) + ".json", { withCredentials: false })
        .then(function (r) { return r.data; })
        .catch(function () { return null; });
    }

    $scope.refresh = function () {
      $scope.loading = true;
      $scope.error = "";
      return $q.all([
        $http.get(base() + "/data/index.json").then(function (r) { return r.data; }),
        loadInstalledWidgets()
      ]).then(function (both) {
        var index = both[0], installed = both[1];
        var rows = M.catalogRows(index, $scope.config.types);
        return $q.all(rows.map(function (row) {
          return loadDetail(row.slug).then(function (d) {
            row.detail = d;
            row.keyName = row.type === "widget" && d && d.widget ? d.widget.name : null;
            row.installed = M.findInstalled(row, installed, row.keyName);
            row.status = M.statusFor(row.installed, row.version);
            row.pageUrl = M.itemPageUrl(row.slug);
            row.canUpdate = row.type === "widget" && row.status === "update-available";
            return row;
          });
        })).then(function (done) {
          $scope.rows = done.filter(function (r) { return $scope.config.showNotInstalled || r.installed; });
        });
      }).catch(function () {
        $scope.error = "Could not reach the soarshelf catalog or read the box's widgets.";
      }).finally(function () {
        $scope.loading = false;
      });
    };

    // One-click update for a widget: download, verify sha256, install.
    // installWidget is injected by the install step (see installPackage below).
    $scope.update = function (row) {
      if (!row || !row.canUpdate || !row.detail || !row.detail.download) return;
      var dl = row.detail.download;
      $scope.progress[row.slug] = "Downloading " + dl.filename + " from soarshelf...";
      return fetch(base() + dl.path, { credentials: "omit" })
        .then(function (res) {
          if (!res.ok) throw new Error("Download failed (HTTP " + res.status + ").");
          return res.arrayBuffer();
        })
        .then(function (buf) {
          $scope.progress[row.slug] = "Checking sha256 against the catalog...";
          return M.verifySha256(buf, dl.sha256, window.crypto.subtle);
        })
        .then(function (buf) {
          $scope.progress[row.slug] = "Installing " + dl.filename + " on FortiSOAR...";
          return installPackage(buf, dl.filename);
        })
        .then(function () {
          $scope.progress[row.slug] = "Installed. Refreshing...";
          return $scope.refresh();
        })
        .then(function () { $scope.progress[row.slug] = "Updated."; })
        .catch(function (err) {
          var forbidden = err && err.status === 403;
          $scope.progress[row.slug] = forbidden
            ? "Your account lacks permission to install widgets on this FortiSOAR."
            : (err && err.message) || "Update failed.";
        });
    };

    // Install a verified package through the same call the Content Hub upload
    // makes: POST solutionpacks/install?$type=widget&$replace=<bool> with the
    // .tgz as multipart field "file" (found in the app's own bundle, the
    // Content Hub upload service). The Upload Widget entry is gated by the
    // BYOW acknowledgement (allowCustomWidget). The publish step and the live
    // result (installed, not draft) are NOT yet verified on a box.
    function installPackage(buf, filename) {
      var fd = new FormData();
      fd.append("file", new Blob([buf], { type: "application/octet-stream" }), filename);
      var url = "/api/3/solutionpacks/install?$type=widget&$replace=" + (!!$scope.config.replaceExisting);
      return $http.post(url, fd, { headers: { "Content-Type": undefined } })
        .then(function (r) { return r.data; });
    }

    $scope.refresh();
  }
})();
