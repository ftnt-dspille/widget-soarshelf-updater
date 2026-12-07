/* Copyright start
   MIT License
   Copyright (c) 2026 Your Team
   Copyright end */
"use strict";
// VIEW controller for Soarshelf Updates. Lists the soarshelf items this box
// has installed, with status, and updates a widget in one click: fetch the
// package from soarshelf, verify its sha256 against the catalog, then install
// it the way pyfsr does (upload to the solution-pack installer, publish the
// development manifest, confirm the live record). Installing needs Build Your
// Own Widget (allowCustomWidget) on the box; with it off the widget offers to
// turn it on (confirmed, then written and read back), and the row shows an
// explanation and the soarshelf download link. The pure logic lives in
// widgetAssets/js/soarshelfModel.js.
(function () {
  angular
    .module("cybersponse")
    .controller("soarshelfUpdater104DevCtrl", soarshelfUpdater104DevCtrl);

  soarshelfUpdater104DevCtrl.$inject = ["$scope", "$http", "$q", "$timeout", "config"];

  function soarshelfUpdater104DevCtrl($scope, $http, $q, $timeout, config) {
    var M = (typeof window !== "undefined" && window.soarshelfModel) || {};
    var defaults = { catalogBaseUrl: M.DEFAULT_CATALOG_BASE, types: ["widget", "connector"], showNotInstalled: false };
    $scope.config = angular.extend({}, defaults, config || {});
    $scope.rows = [];
    $scope.loading = false;
    $scope.error = "";
    $scope.progress = {};
    // Build Your Own Widget state of this box. Stays false until it is read
    // as on; any failure to read it leaves the widget in explain-and-link mode.
    $scope.byow = false;
    $scope.counts = { installed: 0, updates: 0 };
    $scope.connectorsOk = true;
    $scope.catalogReadAt = "";
    $scope.toneOf = function (slug) { return M.progressTone($scope.progress[slug]); };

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

    // The box's installed connectors {name, version}, walked page by page as
    // pyfsr's list_configured does. A failed page is retried twice, then the
    // read is reported as not ok: connector rows are never shown as missing
    // when the box simply could not be asked.
    function loadInstalledConnectors(page, acc, retries) {
      page = page || 1;
      acc = acc || [];
      retries = retries === undefined ? 2 : retries;
      return $http.get("/api/integration/connectors/?page=" + page + "&page_size=100").then(function (resp) {
        var d = resp.data || {};
        var data = d.data || [];
        data.forEach(function (c) { acc.push({ id: c.id, name: c.name, version: c.version }); });
        if (d.nextPage && data.length) return loadInstalledConnectors(d.nextPage, acc, 2);
        return { ok: true, list: acc };
      }).catch(function () {
        if (retries > 0) {
          return $timeout(function () {}, 1000).then(function () { return loadInstalledConnectors(page, acc, retries - 1); });
        }
        return { ok: false, list: acc };
      });
    }

    // {on, record}: the flag as read, and the Advanced Development Settings
    // record it came from (null when the box has no such record). A failed read
    // counts as off.
    function loadByow() {
      return $http.get("/api/3/system_settings?$relationships=true")
        .then(function (resp) {
          return { on: M.byowEnabled(resp), connectors: M.customConnectorsEnabled(resp), record: M.byowRecord(resp) };
        })
        .catch(function () { return { on: false, connectors: false, record: null }; });
    }

    // Build Your Own Widget, switched on from the widget after a confirm. Same
    // write as pyfsr set_development_mode(widgets=True): PUT the record's values
    // with allowCustomWidget true, other flags as read. Only a read-back that
    // shows the flag on counts as success; a failure shows the server's message
    // and where to turn it on by hand.
    $scope.byowConfirming = false;
    $scope.byowBusy = false;
    $scope.byowError = "";
    $scope.askEnableByow = function () { $scope.byowConfirming = true; $scope.byowError = ""; };
    $scope.cancelEnableByow = function () { $scope.byowConfirming = false; $scope.byowError = ""; };
    // Turns on whichever of Build Your Own Widget and custom connectors is off, in one write.
    $scope.enableByow = function () {
      if (($scope.byow && $scope.customConnectors) || $scope.byowBusy) return $q.when(true);
      $scope.byowBusy = true;
      $scope.byowError = "";
      return loadByow().then(function (st) {
        var keys = [];
        if (!st.on) keys.push("allowCustomWidget");
        if (!st.connectors) keys.push("allowCustomConnector");
        if (!keys.length) return st;
        if (!st.record || !st.record.uuid) {
          throw { message: "The box has no Advanced Development Settings record to change." };
        }
        return $http.put("/api/3/system_settings/" + encodeURIComponent(st.record.uuid),
          M.byowEnableBody(st.record, keys), { params: { "$relationships": "true" } })
          .then(function () { return loadByow(); });
      }).then(function (st) {
        if (!st.on || !st.connectors) {
          throw { message: "The box did not confirm " + (!st.on ? "Build Your Own Widget" : "custom connectors") + " as on after the change." };
        }
        $scope.byow = true;
        $scope.customConnectors = true;
        $scope.byowConfirming = false;
        return $scope.refresh().then(function () { return true; });
      }).catch(function (err) {
        $scope.byowError = M.byowWriteFailure(err);
        return false;
      }).finally(function () {
        $scope.byowBusy = false;
      });
    };

    // The soarshelf catalog is a public, cross-origin site. It is read with the
    // native fetch, never $http: the app's $http interceptor adds the box's
    // Authorization header, and that makes the cross-origin request fail CORS.
    function getCatalogJson(url) {
      return fetch(url, { credentials: "omit", headers: { Accept: "application/json" } }).then(function (res) {
        if (!res.ok) throw new Error("catalog HTTP " + res.status);
        return res.json();
      });
    }

    function loadDetail(slug) {
      return getCatalogJson(base() + "/data/items/" + encodeURIComponent(slug) + ".json")
        .catch(function () { return null; });
    }

    // Not-installed items are hidden unless the settings or the "Show available" toggle ask for them.
    $scope.showAvailable = $scope.config.showNotInstalled === true;
    function applyFilter() {
      $scope.rows = ($scope.allRows || []).filter(function (r) { return $scope.showAvailable || r.installed; });
      $scope.counts = M.summarize($scope.rows);
      $scope.availableCount = ($scope.allRows || []).filter(function (r) { return !r.installed; }).length;
    }
    $scope.toggleAvailable = function () {
      $scope.showAvailable = !$scope.showAvailable;
      applyFilter();
    };

    $scope.refresh = function () {
      $scope.loading = true;
      $scope.error = "";
      return $q.all([
        getCatalogJson(base() + "/data/index.json"),
        loadInstalledWidgets(),
        loadInstalledConnectors(),
        loadByow()
      ]).then(function (all) {
        var index = all[0], installed = all[1], connectorRead = all[2] || { ok: false, list: [] };
        var installedConnectors = connectorRead.list;
        $scope.connectorsOk = connectorRead.ok === true;
        $scope.byow = all[3].on === true;
        $scope.customConnectors = all[3].connectors === true;
        var rows = M.catalogRows(index, $scope.config.types);
        return $q.all(rows.map(function (row) {
          return loadDetail(row.slug).then(function (d) {
            row.detail = d;
            row.keyName = row.type === "widget" && d && d.widget ? d.widget.name : null;
            row.installed = row.type === "widget"
              ? M.findInstalled(row, installed, row.keyName)
              : M.findInstalledConnector(d && d.connectors, installedConnectors);
            row.status = M.statusFor(row.installed, row.version);
            var view = M.statusView(row.status);
            row.statusLabel = view.label;
            row.statusTone = view.tone;
            row.pageUrl = M.itemPageUrl(row.slug);
            row.downloadUrl = d && d.download ? M.downloadUrl(base(), d.download) : "";
            row.canUpdate = row.type === "widget" && row.status === "update-available";
            row.canUpdateConnector = row.type === "connector" && row.status === "update-available"
              && !M.connectorUpdateRefusal(row, row.installed);
            row.canInstall = row.status === "not-installed" && !M.installRefusal(row);
            return row;
          });
        })).then(function (done) {
          $scope.allRows = done;
          applyFilter();
          $scope.catalogReadAt = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        });
      }).catch(function () {
        $scope.error = "Could not reach the soarshelf catalog or read the box's widgets.";
      }).finally(function () {
        $scope.loading = false;
      });
    };

    // One-click update for a widget: refuse unless BYOW is on, download from
    // soarshelf, verify sha256 against the catalog, then install. Nothing is
    // sent to the box before the checksum passes.
    $scope.update = function (row) {
      if (!row || !(row.canUpdate || (row.canInstall && row.type === "widget")) || !row.detail || !row.detail.download) return;
      var fresh = !row.installed;
      if (!$scope.byow) {
        $scope.progress[row.slug] = "Build Your Own Widget is off on this FortiSOAR. Nothing was installed.";
        return;
      }
      var dl = row.detail.download;
      $scope.progress[row.slug] = "Downloading " + dl.filename + " from soarshelf...";
      return fetch(M.downloadUrl(base(), dl), { credentials: "omit" })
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
          return installWidget(buf, dl.filename, row.keyName, row.version);
        })
        .then(function () {
          $scope.progress[row.slug] = "Installed. Refreshing...";
          return $scope.refresh();
        })
        .then(function () {
          $scope.progress[row.slug] = fresh ? "Installed. Add it to a dashboard or view from the widget library." : "Updated.";
        })
        .catch(function (err) {
          var forbidden = err && err.status === 403;
          $scope.progress[row.slug] = forbidden
            ? "Your account lacks permission to install widgets on this FortiSOAR."
            : (err && err.message) || (fresh ? "Install failed." : "Update failed.");
        });
    };

    // One-click update for a connector. Not gated by Build Your Own Widget: this is
    // the Content Hub connector upload (pyfsr install_from_file, replace=True).
    // Refused before anything reaches the box unless the catalog has a verified
    // package and the box runs an older version. The connector's configurations
    // are read before and after the install; a configuration that is gone is
    // reported with its name, never silently.
    $scope.updateConnector = function (row) {
      if (!row || !row.canUpdateConnector) return;
      if (!$scope.customConnectors) {
        $scope.progress[row.slug] = "Custom connectors are off on this FortiSOAR. Nothing was changed.";
        return;
      }
      var installedRec = row.installed;
      var refusal = M.connectorUpdateRefusal(row, installedRec);
      if (refusal) { $scope.progress[row.slug] = refusal; return; }
      var dl = row.detail.download;
      var before = [];
      $scope.progress[row.slug] = "Reading " + installedRec.name + "'s configurations...";
      return $http.get(M.connectorConfigsUrl(installedRec.id))
        .then(function (resp) {
          before = M.configRows(resp);
          $scope.progress[row.slug] = "Downloading " + dl.filename + " from soarshelf...";
          return fetch(M.downloadUrl(base(), dl), { credentials: "omit" });
        })
        .then(function (res) {
          if (!res.ok) throw new Error("Download failed (HTTP " + res.status + "). Nothing was changed.");
          return res.arrayBuffer();
        })
        .then(function (buf) {
          $scope.progress[row.slug] = "Checking sha256 against the catalog...";
          return M.verifySha256(buf, dl.sha256, window.crypto.subtle);
        })
        .then(function (buf) {
          $scope.progress[row.slug] = "Installing " + dl.filename + " on FortiSOAR...";
          return installConnector(buf, dl.filename);
        })
        .then(function () {
          return waitForConnector(installedRec.name, row.version, 0);
        })
        .then(function (live) {
          return $http.get(M.connectorConfigsUrl(live.id)).then(function (resp) {
            var kept = M.configsKept(before, M.configRows(resp));
            if (kept.missing.length) {
              throw new Error("Updated to " + row.version + ", but " + kept.missing.length +
                " configuration(s) are missing: " + kept.missing.join(", ") +
                ". Re-create them in Connectors.");
            }
            $scope.progress[row.slug] = before.length
              ? "Updated to " + row.version + ". Configurations kept: " + kept.kept + "."
              : "Updated to " + row.version + ". No configurations to keep.";
            return $scope.refresh();
          });
        })
        .catch(function (err) {
          var forbidden = err && err.status === 403;
          $scope.progress[row.slug] = forbidden
            ? "Your account lacks permission to install connectors on this FortiSOAR."
            : (err && err.message) || "Update failed.";
        });
    };

    // Install a connector that is not on the box yet: verified download, a
    // non-replacing upload, then wait until the box lists it.
    $scope.installConnector = function (row) {
      if (!row || !row.canInstall || row.type !== "connector") return;
      if (!$scope.customConnectors) {
        $scope.progress[row.slug] = "Custom connectors are off on this FortiSOAR. Nothing was installed.";
        return;
      }
      var refusal = M.installRefusal(row);
      if (refusal) { $scope.progress[row.slug] = refusal; return; }
      var dl = row.detail.download;
      var name = row.detail.connectors[0];
      $scope.progress[row.slug] = "Downloading " + dl.filename + " from soarshelf...";
      return fetch(M.downloadUrl(base(), dl), { credentials: "omit" })
        .then(function (res) {
          if (!res.ok) throw new Error("Download failed (HTTP " + res.status + "). Nothing was changed.");
          return res.arrayBuffer();
        })
        .then(function (buf) {
          $scope.progress[row.slug] = "Checking sha256 against the catalog...";
          return M.verifySha256(buf, dl.sha256, window.crypto.subtle);
        })
        .then(function (buf) {
          $scope.progress[row.slug] = "Installing " + dl.filename + " on FortiSOAR...";
          return installConnector(buf, dl.filename, true);
        })
        .then(function () { return waitForConnector(name, row.version, 0); })
        .then(function () { return $scope.refresh(); })
        .then(function () {
          $scope.progress[row.slug] = "Installed " + row.version + ". Add a configuration in Connectors.";
        })
        .catch(function (err) {
          var forbidden = err && err.status === 403;
          $scope.progress[row.slug] = forbidden
            ? "Your account lacks permission to install connectors on this FortiSOAR."
            : (err && err.message) || "Install failed.";
        });
    };

    // Upload a verified connector package the way the Content Hub does.
    function installConnector(buf, filename, fresh) {
      var fd = new FormData();
      fd.append("file", new Blob([buf], { type: "application/gzip" }), filename);
      return $http.post(M.connectorInstallUrl(fresh === true), fd, { headers: { "Content-Type": undefined } });
    }

    // Poll the box's connector list until name+version is installed; returns its record (with id).
    function waitForConnector(name, version, tries) {
      return loadInstalledConnectors().then(function (res) {
        var hit = (res.list || []).filter(function (c) { return c.name === name && c.version === version; })[0];
        if (hit) return hit;
        if (tries >= 10) throw new Error("The connector was uploaded but the box does not list " + version + " yet. Check Connectors.");
        return $timeout(function () {}, 1000).then(function () { return waitForConnector(name, version, tries + 1); });
      });
    }

    // Install a verified package the way pyfsr's JWT path does
    // (pyfsr api/widgets.py upload + publish):
    //   1. POST solutionpacks/install?$type=widget&$replace=true, multipart
    //      "file" as application/gzip (the Content Hub upload). Lands as a draft.
    //   2. GET widgets/development/<uuid>, then PUT widgets/<uuid> with that
    //      manifest minus `tree` plus the publish flags (the Publish button).
    //   3. Poll the box until name+version is live (installed, not a draft).
    function installWidget(buf, filename, name, version) {
      if (!$scope.byow) return $q.reject(new Error("Build Your Own Widget is off. Nothing was installed."));
      var fd = new FormData();
      fd.append("file", new Blob([buf], { type: "application/gzip" }), filename);
      return $http.post(M.installUrl(), fd, { headers: { "Content-Type": undefined } })
        .then(function (r) {
          var uuid = r.data && r.data.uuid;
          if (!uuid) throw new Error("The box did not return the uploaded widget's uuid.");
          return $http.get("/api/3/widgets/development/" + encodeURIComponent(uuid)).then(function (dev) {
            var manifest = M.publishManifest(dev.data, uuid, Math.floor(Date.now() / 1000));
            return $http.put("/api/3/widgets/" + encodeURIComponent(uuid), manifest);
          });
        })
        .then(function () { return waitForLive(name, version, 0); });
    }

    function waitForLive(name, version, tries) {
      return loadInstalledWidgets().then(function (list) {
        if (M.isPublished(list, name, version)) {
          return true;
        }
        if (tries >= 10) throw new Error("The widget was uploaded but is not live yet. Check Content Hub.");
        return $timeout(function () {}, 1000).then(function () { return waitForLive(name, version, tries + 1); });
      });
    }

    $scope.refresh();
  }
})();
