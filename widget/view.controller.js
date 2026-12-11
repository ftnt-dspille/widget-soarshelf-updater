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
// explanation and the soarshelf download link. Solution packs and playbook
// collections install through pyfsr's routes (see soarshelfWizard.js). The pure
// logic lives in widgetAssets/js/soarshelfModel.js and soarshelfWizard.js.
(function () {
  angular
    .module("cybersponse")
    .controller("soarshelfUpdater109DevCtrl", soarshelfUpdater109DevCtrl);

  soarshelfUpdater109DevCtrl.$inject = ["$scope", "$http", "$q", "$timeout", "config"];

  function soarshelfUpdater109DevCtrl($scope, $http, $q, $timeout, config) {
    var M = (typeof window !== "undefined" && window.soarshelfModel) || {};
    var W = (typeof window !== "undefined" && window.soarshelfWizard) || {};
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
    // Solution pack manifests read from the verified zip, by sha256 (one download per package).
    var packInfoCache = {};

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

    // Installed solution packs as {uuid, name, version, draft} (pyfsr find_installed_pack's
    // query). null when the box could not be asked: pack rows then refuse, never show "not installed".
    function loadInstalledPacks() {
      return $http.post(W.packQueryUrl(), W.packQueryBody("")).then(function (resp) {
        return W.installedPacks(resp);
      }).catch(function () { return null; });
    }

    // Playbook collections on the box as {uuid, name}. null when the box could not be asked.
    function loadCollectionsOnBox() {
      return $http.get(W.collectionsListUrl()).then(function (resp) {
        return W.collectionsOnBox(resp);
      }).catch(function () { return null; });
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

    // Download a package from soarshelf and verify its sha256 before anything else
    // happens with it. Resolves with the verified ArrayBuffer. Wrapped in $q so the
    // digest runs after each step.
    function fetchVerified(dl) {
      return $q.when(fetch(M.downloadUrl(base(), dl), { credentials: "omit" }))
        .then(function (res) {
          if (!res.ok) throw new Error("Download failed (HTTP " + res.status + "). Nothing was changed.");
          return res.arrayBuffer();
        })
        .then(function (buf) {
          return $q.when(M.verifySha256(buf, dl.sha256, window.crypto.subtle));
        });
    }

    // The manifest of a solution pack (its name, version, playbooks, bundled installers), read
    // from the verified zip. Resolves with {error} when the package cannot be verified or read.
    function packInfo(row) {
      var dl = row.detail && row.detail.download;
      if (!dl || !dl.sha256) return $q.when(null);
      if (!packInfoCache[dl.sha256]) {
        packInfoCache[dl.sha256] = fetchVerified(dl)
          .then(function (buf) { return $q.when(W.packManifest(buf)); })
          .catch(function (err) { return { error: (err && err.message) || "Could not read the package." }; });
      }
      return $q.when(packInfoCache[dl.sha256]);
    }

    // Browse state. The type chips start from the "Types to show" setting. The "All" status
    // includes not-installed items only when the setting "Also show ... not installed" is on;
    // the "Not installed" chip always shows them.
    $scope.showAvailable = $scope.config.showNotInstalled === true;
    $scope.filters = { query: "" };
    $scope.statusFilter = "all";
    $scope.viewMode = "table";
    $scope.sort = { key: "title", dir: "asc" };
    $scope.typeOn = {};
    M.TYPES.forEach(function (t) { $scope.typeOn[t] = ($scope.config.types || []).indexOf(t) !== -1; });
    $scope.typeLabel = M.typeLabel;
    $scope.typeList = M.TYPES;
    $scope.selected = null;
    $scope.preview = -1;

    function applyFilter() {
      var all = $scope.allRows || [];
      var typed = all.filter(function (r) { return $scope.typeOn[r.type]; });
      $scope.rows = M.sortRows(typed.filter(function (r) {
        return M.matchesQuery(r, $scope.filters.query) && M.matchesStatus(r, $scope.statusFilter, $scope.showAvailable);
      }), $scope.sort.key, $scope.sort.dir);
      $scope.counts = M.summarize(typed);
      $scope.availableCount = typed.filter(function (r) { return !r.installed; }).length;
      $scope.typeCounts = {};
      M.TYPES.forEach(function (t) { $scope.typeCounts[t] = all.filter(function (r) { return r.type === t; }).length; });
      $scope.statusCounts = {
        all: typed.filter(function (r) { return M.matchesStatus(r, "all", $scope.showAvailable); }).length,
        installed: typed.filter(function (r) { return M.matchesStatus(r, "installed"); }).length,
        update: typed.filter(function (r) { return M.matchesStatus(r, "update"); }).length,
        notInstalled: typed.filter(function (r) { return M.matchesStatus(r, "notInstalled"); }).length
      };
      $scope.filtersActive = !!$scope.filters.query || $scope.statusFilter !== "all" || M.TYPES.some(function (t) {
        return $scope.typeOn[t] !== (($scope.config.types || []).indexOf(t) !== -1);
      });
    }
    $scope.applyFilter = applyFilter;
    $scope.toggleChip = function (type) { $scope.typeOn[type] = !$scope.typeOn[type]; applyFilter(); };
    $scope.setStatus = function (s) { $scope.statusFilter = s; applyFilter(); };
    $scope.setView = function (v) { $scope.viewMode = v === "cards" ? "cards" : "table"; };
    $scope.sortBy = function (key) {
      if ($scope.sort.key === key) $scope.sort.dir = $scope.sort.dir === "asc" ? "desc" : "asc";
      else $scope.sort = { key: key, dir: "asc" };
      applyFilter();
    };
    $scope.ariaSort = function (key) {
      if ($scope.sort.key !== key) return "none";
      return $scope.sort.dir === "asc" ? "ascending" : "descending";
    };
    $scope.clearFilters = function () {
      $scope.filters.query = "";
      $scope.statusFilter = "all";
      M.TYPES.forEach(function (t) { $scope.typeOn[t] = ($scope.config.types || []).indexOf(t) !== -1; });
      applyFilter();
    };

    // Common row fields once the installed record and the status are known.
    function decorate(row, d, installedRec) {
      row.detail = d;
      row.installed = installedRec;
      row.status = row.type === "playbook"
        ? (installedRec ? "installed" : "not-installed")
        : M.statusFor(installedRec, row.version);
      var view = M.statusView(row.status);
      row.statusLabel = view.label;
      row.statusTone = view.tone;
      row.pageUrl = M.itemPageUrl(row.slug);
      row.downloadUrl = d && d.download ? M.downloadUrl(base(), d.download) : "";
      row.iconUrl = d && d.icon ? (/^https?:/.test(d.icon) ? d.icon : base() + d.icon) : "";
      row.summary = row.summary || (d && d.summary) || "";
      row.tags = (d && d.tags) || row.tags || [];
      row.searchText = M.searchTextOf(row, d);
      return row;
    }

    // What the install will carry, for the row (shown before the Install click).
    function previewText(d) {
      var cols = (d && d.collections) || [];
      if (!cols.length) return "";
      var pbs = cols.reduce(function (n, c) { return n + W.workflowsOf(c).length; }, 0);
      return cols.length + " collection" + (cols.length === 1 ? "" : "s") + ", " + pbs + " playbook" + (pbs === 1 ? "" : "s");
    }

    $scope.refresh = function () {
      $scope.loading = true;
      $scope.error = "";
      return $q.all([
        getCatalogJson(base() + "/data/index.json"),
        loadInstalledWidgets(),
        loadInstalledConnectors(),
        loadByow(),
        loadInstalledPacks(),
        loadCollectionsOnBox()
      ]).then(function (all) {
        var index = all[0], installed = all[1], connectorRead = all[2] || { ok: false, list: [] };
        var installedConnectors = connectorRead.list;
        $scope.connectorsOk = connectorRead.ok === true;
        $scope.byow = all[3].on === true;
        $scope.customConnectors = all[3].connectors === true;
        var packs = all[4];
        var boxCollections = all[5];
        // Every type is read; the type chips and the "Types to show" setting filter what is listed.
        var rows = M.catalogRows(index, M.TYPES);
        return $q.all(rows.map(function (row) {
          return loadDetail(row.slug).then(function (d) {
            row.keyName = null;
            row.canUpdate = false;
            row.canUpdateConnector = false;
            row.canInstall = false;
            row.canReplace = false;
            row.depsMissing = [];
            row.previewText = "";
            if (row.type === "widget") {
              row.keyName = d && d.widget ? d.widget.name : null;
              decorate(row, d, M.findInstalled(row, installed, row.keyName));
              row.canUpdate = row.status === "update-available";
              row.canInstall = row.status === "not-installed" && !M.installRefusal(row);
            } else if (row.type === "connector") {
              decorate(row, d, M.findInstalledConnector(d && d.connectors, installedConnectors));
              row.canUpdateConnector = row.status === "update-available" && !M.connectorUpdateRefusal(row, row.installed);
              row.canInstall = row.status === "not-installed" && !M.installRefusal(row);
            } else if (row.type === "solution-pack") {
              row.detail = d;
              return packInfo(row).then(function (res) {
                var info = res && !res.error ? res : null;
                decorate(row, d, info && packs ? W.findPack(packs, info.name) : null);
                row.packName = info ? info.name : null;
                row.previewText = info ? info.playbooks.length + " playbook" + (info.playbooks.length === 1 ? "" : "s") : "";
                row.depsMissing = packs && info ? W.missingPackDeps(d, packs) : [];
                var bundles = !!info && info.installers.length > 0;
                row.unknownNote = !packs ? "The box did not answer for its installed packs. Press Refresh."
                  : res && res.error ? res.error
                  : bundles ? "This pack bundles connector or widget installers. Import it with the Import Wizard."
                  : "";
                var refusedPack = W.packRefusal(row);
                row.canInstall = !!info && !!packs && row.status === "not-installed" && !row.depsMissing.length && !refusedPack && !bundles;
                row.canReplace = !!info && !!packs && !!row.installed && !refusedPack && !bundles;
                return row;
              });
            } else if (row.type === "playbook") {
              var names = ((d && d.collections) || []).map(function (c) { return c.name; });
              var onBox = !!boxCollections && names.length > 0 && names.every(function (n) {
                return boxCollections.some(function (b) { return b.name === n; });
              });
              decorate(row, d, onBox ? { name: names[0] } : null);
              row.previewText = previewText(d);
              row.depsMissing = packs ? W.missingPackDeps(d, packs) : [];
              row.unknownNote = !boxCollections ? "The box did not answer for its playbook collections. Press Refresh." : "";
              var refusedPb = W.playbookRefusal(row);
              row.canInstall = !!boxCollections && !!packs && row.status === "not-installed" && !row.depsMissing.length && !refusedPb;
              row.canReplace = !!boxCollections && !!packs && !!row.installed && !refusedPb;
            }
            row.pageUrl = M.itemPageUrl(row.slug);
            return row;
          });
        })).then(function (done) {
          $scope.allRows = done;
          applyFilter();
          // Keep the open detail panel on the fresh row (install actions refresh the list).
          if ($scope.selected) {
            var again = done.filter(function (r) { return r.slug === $scope.selected.slug; })[0];
            $scope.selected = again || null;
            if (again) decorateSections(again);
          }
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
            : serverDetail(err) || (fresh ? "Install failed." : "Update failed.");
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
          if (forbidden) {
            $scope.progress[row.slug] = "Your account lacks permission to install connectors on this FortiSOAR.";
            return;
          }
          var detail = serverDetail(err) || "Update failed.";
          // The box removes the active connector before it validates an upload, and a
          // rejection is not undone. When it no longer lists the connector, put the
          // installed version back from Content Hub (the same call its Install button makes).
          return loadInstalledConnectors().then(function (res) {
            if (!res.ok || (res.list || []).some(function (c) { return c.name === installedRec.name; })) {
              $scope.progress[row.slug] = detail;
              return;
            }
            var lost = before.map(function (c) { return c.name; });
            var lostNote = lost.length
              ? " Configurations removed with it: " + lost.join(", ") + ". Re-create them in Connectors."
              : "";
            return $http.post(M.connectorHubInstallUrl(), { name: installedRec.name, version: installedRec.version })
              .then(function () {
                $scope.progress[row.slug] = detail + " Restored " + installedRec.name + " " + installedRec.version +
                  " from Content Hub." + lostNote;
                return $scope.refresh();
              }, function (rerr) {
                $scope.progress[row.slug] = detail + " The box no longer lists " + installedRec.name +
                  " and restoring " + installedRec.version + " failed (" + (serverDetail(rerr) || "no detail") + ")." + lostNote;
              });
          });
        });
    };

    // The server's own reason for a refused install (response message), or "" when it gave none.
    function serverDetail(err) {
      var d = err && err.data;
      var m = (d && typeof d === "object" && (d.message || d.error || d["hydra:description"])) ||
        (typeof d === "string" ? d : "") || (err && err.message) || "";
      if (!m && err && err.status) m = "HTTP " + err.status;
      m = String(m).replace(/\s+/g, " ").trim();
      return m.length > 300 ? m.slice(0, 297) + "..." : m;
    }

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
            : serverDetail(err) || "Install failed.";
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

    // ---- Solution packs and playbook collections --------------------------
    // Install (or, with replace, reinstall over) an item that is not on the box,
    // or the Replace button on one that is. Each type runs pyfsr's route:
    //   solution pack: verified download, manifest read, dependency and bundled-
    //     installer checks, multipart upload to the solution-pack installer, the
    //     import job driven to completion (options generated, schema changes
    //     refused, trigger), then read back by name and version.
    //   playbook collection: verified download, envelope read, clash check (replace
    //     first makes the playbooks public and deletes the clashing collection), each
    //     collection POSTed as pyfsr import_export does, then read back per playbook count.
    $scope.installItem = function (row, replace) {
      if (!row || (row.type !== "solution-pack" && row.type !== "playbook")) return $q.when(false);
      if (!row.detail || !row.detail.download) return $q.when(false);
      if (!replace && !row.canInstall) {
        $scope.progress[row.slug] = row.installed
          ? "Already installed. Use Replace to install over it. Nothing was changed."
          : (W.depsRefusal(row.depsMissing) || row.unknownNote || "Nothing was installed.");
        return $q.when(false);
      }
      if (replace && !row.canReplace) return $q.when(false);
      var run = row.type === "solution-pack" ? installPack(row, !!replace) : installPlaybook(row, !!replace);
      return run.then(function () {
        return true;
      }).catch(function (err) {
        $scope.progress[row.slug] = serverDetail(err) || "Install failed.";
        return false;
      });
    };
    $scope.askReplace = function (row) { row.replaceAsk = true; };
    $scope.cancelReplace = function (row) { row.replaceAsk = false; };
    $scope.confirmReplace = function (row) {
      row.replaceAsk = false;
      return $scope.installItem(row, true);
    };

    function installPack(row, replace) {
      var dl = row.detail.download;
      var pkgBuf = null;
      var manifest = null;
      $scope.progress[row.slug] = "Downloading " + dl.filename + " from soarshelf...";
      return fetchVerified(dl)
        .then(function (buf) {
          pkgBuf = buf;
          $scope.progress[row.slug] = "Checking the pack...";
          return $q.when(W.packManifest(buf));
        })
        .then(function (m) {
          manifest = m;
          if (manifest.version !== row.version) {
            throw new Error("soarshelf lists " + row.version + " but the package says " + manifest.version + ". Nothing was installed.");
          }
          if (manifest.installers.length) {
            throw new Error("The pack bundles connector or widget installers (" + manifest.installers.join(", ") +
              "), which this widget does not install. Import it with the Import Wizard. Nothing was installed.");
          }
          return loadInstalledPacks();
        })
        .then(function (packs) {
          if (packs === null) throw new Error("Could not read the installed solution packs. Nothing was changed.");
          var refusal = W.depsRefusal(W.missingPackDeps(row.detail, packs));
          if (refusal) throw new Error(refusal);
          var clash = W.findPack(packs, manifest.name);
          if (clash && !replace) {
            throw new Error(manifest.label + " " + clash.version + " is already installed. Use Replace to install over it. Nothing was changed.");
          }
          $scope.progress[row.slug] = "Uploading " + dl.filename + " to FortiSOAR...";
          var fd = new FormData();
          fd.append("file", new Blob([pkgBuf], { type: "application/gzip" }), dl.filename);
          return $http.post(W.packUploadUrl(replace), fd, { headers: { "Content-Type": undefined } });
        })
        .then(function (resp) {
          var job = W.jobIdFromInstall(resp.data);
          if (!job) throw new Error("The box did not return an import job for the pack. Check Content Hub.");
          $scope.progress[row.slug] = "Importing " + manifest.label + " " + manifest.version + " on FortiSOAR...";
          return pollPackJob(job, { start: Date.now(), driven: false, tries: 0 });
        })
        .then(function () {
          return readBackPack(row, manifest, 0);
        })
        .then(function () {
          $scope.progress[row.slug] = "Installed " + manifest.label + " " + manifest.version + " (" +
            manifest.playbooks.length + " playbook" + (manifest.playbooks.length === 1 ? "" : "s") + " in the pack).";
          return $scope.refresh();
        })
        .catch(function (err) {
          var forbidden = err && err.status === 403;
          if (forbidden) throw new Error("Your account lacks permission to install solution packs on this FortiSOAR.");
          throw err;
        });
    }

    // Poll an import job until it reaches a terminal status (pyfsr wait_for_install).
    // A job still Draft after 10 s is driven the way pyfsr's _drive_draft drives it.
    // A 503 while the box restarts for a migrate counts as still importing.
    function pollPackJob(job, st) {
      return $http.get(W.jobStatusUrl(job)).then(function (r) { return r.data || {}; }, function (err) {
        if (err && err.status === 503) return { status: "Importing" };
        throw err;
      }).then(function (s) {
        var status = s.status;
        if (W.isFailed(status)) {
          throw new Error("The pack's import failed" + (s.errorMessage ? ": " + s.errorMessage : ".") + " Check Content Hub.");
        }
        if (W.isTerminal(status)) return s;
        if (W.isDraft(status) && !st.driven && Date.now() - st.start >= 10000) {
          st.driven = true;
          return driveDraft(job).then(function () { return pollPackJob(job, st); });
        }
        if (st.tries >= 150) throw new Error("The pack's import did not finish in time. Check Content Hub.");
        st.tries += 1;
        return $timeout(function () {}, 2000).then(function () { return pollPackJob(job, st); });
      });
    }

    // Generate the job's options, check them for schema changes, then trigger the run
    // (pyfsr _drive_draft, with import_config.inspect_changes in front of the trigger).
    function driveDraft(job) {
      return $http.get(W.generateOptionsUrl(job)).then(function () {
        return waitForOptions(job, 0);
      }).then(function (options) {
        var refusal = W.risksRefusal(W.inspectChanges(options));
        if (refusal) {
          return $http.delete(W.discardJobUrl(job)).catch(function () {}).then(function () { throw new Error(refusal); });
        }
        return $http.put(W.triggerUrl(job));
      });
    }

    function waitForOptions(job, tries) {
      return $http.get(W.jobRecordUrl(job)).then(function (r) {
        var opts = r.data && r.data.options;
        if (opts && Object.keys(opts).length) return opts;
        if (tries >= 60) throw new Error("The box did not generate the import options in time. Nothing was imported.");
        return $timeout(function () {}, 2000).then(function () { return waitForOptions(job, tries + 1); });
      });
    }

    function installPlaybook(row, replace) {
      var dl = row.detail.download;
      var env = null;
      var created = [];
      $scope.progress[row.slug] = "Downloading " + dl.filename + " from soarshelf...";
      return fetchVerified(dl)
        .then(function (buf) {
          env = W.collectionEnvelope(W.decodeText(buf));
          return loadCollectionsOnBox();
        })
        .then(function (list) {
          if (list === null) throw new Error("Could not read the box's playbook collections. Nothing was changed.");
          var clashes = W.collectionClashes(env.data, list);
          if (clashes.length && !replace) {
            var names = clashes.map(function (c) { return c.name; }).filter(function (n, i, a) { return a.indexOf(n) === i; });
            throw new Error("Already on this FortiSOAR: " + names.join(", ") + ". Use Replace to install over it. Nothing was changed.");
          }
          return loadInstalledPacks().then(function (packs) {
            if (packs === null) throw new Error("Could not read the installed solution packs. Nothing was changed.");
            var refusal = W.depsRefusal(W.missingPackDeps(row.detail, packs));
            if (refusal) throw new Error(refusal);
            return clashes;
          });
        })
        .then(function (clashes) {
          return deleteClashes(row, clashes);
        })
        .then(function () {
          // pyfsr import_export: each collection is cleaned, then POSTed bare.
          return env.data.reduce(function (p, col) {
            return p.then(function () {
              $scope.progress[row.slug] = "Creating " + col.name + "...";
              return $http.post(W.collectionPostUrl(), W.cleanRecord(col)).then(function (r) {
                created.push({ name: col.name, uuid: (r.data && r.data.uuid) || col.uuid, expected: W.workflowsOf(col).length });
              });
            });
          }, $q.when());
        })
        .then(function () {
          // Read back: each collection is on the box with every playbook it carried.
          return $q.all(created.map(function (c) {
            return $http.get(W.collectionDetailUrl(c.uuid)).then(function (r) {
              var got = W.workflowCount(r.data);
              if (got !== c.expected) {
                throw new Error(c.name + " is on the box with " + got + " of " + c.expected + " playbooks. Check Playbooks.");
              }
              return got;
            });
          }));
        })
        .then(function (counts) {
          var total = counts.reduce(function (a, b) { return a + b; }, 0);
          collectionBySlug[row.slug] = created.length ? created[0].uuid : null;
          $scope.progress[row.slug] = "Installed " + created.length + " collection" + (created.length === 1 ? "" : "s") +
            ", " + total + " playbook" + (total === 1 ? "" : "s") + ".";
          return $scope.refresh();
        })
        .catch(function (err) {
          var forbidden = err && err.status === 403;
          if (forbidden) throw new Error("Your account lacks permission to import playbooks on this FortiSOAR.");
          throw err;
        });
    }

    // Replace: remove the clashing collections first, as pyfsr import_export(replace=True)
    // does. Private playbooks are made public (best effort), then the collection is hard-deleted.
    function deleteClashes(row, clashes) {
      var uuids = clashes.map(function (c) { return c.uuid; }).filter(function (u, i, a) { return u && a.indexOf(u) === i; });
      return uuids.reduce(function (p, uuid) {
        return p.then(function () {
          $scope.progress[row.slug] = "Removing the installed collection before the replace...";
          return $http.get(W.collectionDetailUrl(uuid)).then(function (r) {
            return $q.all(W.privatePlaybookUuids(r.data).map(function (wf) {
              return $http.put(W.workflowUrl(wf), W.workflowPublicBody()).catch(function () {});
            }));
          }).catch(function () {}).then(function () {
            return $http.delete(W.collectionDeleteUrl(uuid));
          });
        });
      }, $q.when());
    }

    // Install a connector or widget that is not on the box yet (not a replace):
    // this is the path the Install buttons on those rows use.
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

    // Read a solution pack back by name and version. The box can take a while to list the new
    // version after the import job reports done, so the read is retried on a backoff whose waits
    // add up to about 60 s; only then is it reported. A box that could not be asked (null) counts
    // as not listed yet.
    function readBackPack(row, manifest, i) {
      return loadInstalledPacks().then(function (packs) {
        var hit = packs ? W.findPack(packs, manifest.name) : null;
        if (hit && hit.version === manifest.version) return hit;
        var waits = M.PACK_READBACK_WAITS_MS;
        if (i >= waits.length) {
          throw new Error("The pack was imported but the box does not list " + manifest.version + " yet. Check Content Hub.");
        }
        $scope.progress[row.slug] = "Waiting for the box to list " + manifest.label + " " + manifest.version +
          " (check " + (i + 1) + " of " + waits.length + ")...";
        return $timeout(function () {}, waits[i]).then(function () { return readBackPack(row, manifest, i + 1); });
      });
    }

    // ---- Detail panel -----------------------------------------------------
    // Everything the panel shows comes from the catalogue item (ItemDetail): its description
    // as sections, screenshots, changelog, setup steps and dependencies. Nothing is invented.
    function shotCaption(name) {
      var s = String(name || "").replace(/^images\//, "").replace(/\.[a-z]+$/i, "").replace(/^\d+-/, "").replace(/-/g, " ");
      return s.charAt(0).toUpperCase() + s.slice(1);
    }
    function decorateSections(row) {
      var d = row.detail || {};
      var deps = d.dependencies || {};
      row.sections = M.markdownSections(d.description);
      row.shots = (d.screenshots || []).map(function (s) {
        return { src: base() + s.path, caption: shotCaption(s.name) };
      });
      row.changes = (d.changelog || []).map(function (c) {
        return { version: c.version, date: c.date, notes: M.plainText(c.notes) };
      });
      row.setupSteps = (d.setup || []).map(function (s) {
        return { kind: s.kind, title: s.title, sections: M.markdownSections(s.detail) };
      });
      row.depConnectors = deps.connectors || [];
      row.depPacks = deps.solutionPacks || [];
      row.depModules = deps.modules || [];
      return row;
    }

    $scope.openDetail = function (row) {
      $scope.selected = decorateSections(row);
      $scope.preview = -1;
    };
    $scope.closeDetail = function () {
      $scope.selected = null;
      $scope.preview = -1;
    };
    $scope.openPreview = function (i) { $scope.preview = i; };
    $scope.closePreview = function () { $scope.preview = -1; };
    $scope.stepPreview = function (by) {
      var n = $scope.selected && $scope.selected.shots ? $scope.selected.shots.length : 0;
      if (!n) return;
      $scope.preview = ($scope.preview + by + n) % n;
    };
    // Escape closes the drawer only when no picture is open. Picture keys are handled once, on the document.
    $scope.onDetailKey = function (ev) {
      if (ev.key === "Escape" && $scope.preview < 0) $scope.closeDetail();
    };
    // A click on the dark backdrop (not on the picture or its controls) closes the picture.
    $scope.backdropClose = function (ev) {
      if (ev && ev.target === ev.currentTarget) $scope.closePreview();
    };

    // The picture overlay is moved to document.body when it opens, so FortiSOAR's header and nav cannot draw over it.
    var pageLocked = false;
    function onPictureKey(ev) {
      if ($scope.preview < 0) return;
      if (ev.key !== "Escape" && ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
      ev.preventDefault();
      $scope.$apply(function () {
        if (ev.key === "Escape") $scope.closePreview();
        else $scope.stepPreview(ev.key === "ArrowRight" ? 1 : -1);
      });
    }
    function lockPage(on) {
      if (on === pageLocked) return;
      pageLocked = on;
      if (on) {
        document.body.style.overflow = "hidden";
        document.addEventListener("keydown", onPictureKey);
      } else {
        document.body.style.overflow = "";
        document.removeEventListener("keydown", onPictureKey);
      }
    }
    function pictureOverlay() { return document.querySelector(".soarshelf-updater.su-lightbox"); }
    $scope.$watch("preview", function (v) {
      lockPage(v >= 0);
      if (v >= 0) $timeout(function () {
        var el = pictureOverlay();
        if (el && el.parentNode !== document.body) document.body.appendChild(el);
      });
    });
    $scope.$on("$destroy", function () {
      lockPage(false);
      var el = pictureOverlay();
      if (el && el.parentNode === document.body) el.parentNode.removeChild(el);
    });

    // Install and update are two steps: the first click names what will happen (row.pending), the confirm runs it.
    var PAGE_CONNECTORS = "/connectors";
    // The collection each playbook install created, by slug (survives a refresh that rebuilds the row objects).
    var collectionBySlug = {};
    function collectionPage(uuid) { return "/playbooks/collections/" + encodeURIComponent(uuid); }
    $scope.primaryAction = function (row) {
      if (!row) return "";
      if (row.type === "widget") {
        if (!$scope.byow) return "";
        return row.canUpdate ? "Update" : (row.canInstall ? "Install" : "");
      }
      if (row.type === "connector") {
        if (!$scope.customConnectors) return "";
        return row.canUpdateConnector ? "Update" : (row.canInstall ? "Install" : "");
      }
      if (row.type === "solution-pack" || row.type === "playbook") return row.canInstall ? "Install" : "";
      return "";
    };
    function pendingFor(row) {
      var label = $scope.primaryAction(row);
      if (!label) return null;
      var t = row.title || row.slug;
      var v = row.version || "";
      var upd = label === "Update";
      var imports = row.previewText ? " Imports " + row.previewText.toLowerCase() + "." : "";
      if (row.type === "widget") {
        return { label: label, run: "update", summary: upd
          ? "Replaces the installed " + t + " with " + v + "."
          : "Adds " + t + " " + v + " to this FortiSOAR." };
      }
      if (row.type === "connector") {
        return upd
          ? { label: label, run: "updateConnector", summary: "Replaces " + t + " with " + v + ". The replace can remove its configurations, so check them on the Connectors page afterwards." }
          : { label: label, run: "installConnector", summary: "Adds the connector " + t + " " + v + ". No configuration is created; add one after the install." };
      }
      if (row.type === "solution-pack") return { label: label, run: "installItem", summary: "Adds the solution pack " + t + " " + v + "." + imports };
      return { label: label, run: "installItem", summary: "Adds " + t + " to this FortiSOAR." + imports };
    }
    $scope.requestInstall = function (row, ev) {
      if (ev) ev.stopPropagation();
      if (row) row.pending = pendingFor(row);
    };
    $scope.cancelInstall = function (row, ev) {
      if (ev) ev.stopPropagation();
      if (row) row.pending = null;
    };
    $scope.confirmInstall = function (row, ev) {
      if (ev) ev.stopPropagation();
      if (!row || !row.pending) return $q.when(false);
      var run = row.pending.run;
      row.pending = null;
      if (run === "update") return $scope.update(row);
      if (run === "updateConnector") return $scope.updateConnector(row);
      if (run === "installConnector") return $scope.installConnector(row);
      return $scope.installItem(row);
    };
    // The next step after a successful install: a connector needs a configuration; a playbook collection can be opened.
    $scope.nextLabel = function (row) {
      if (!row || $scope.toneOf(row.slug) !== "ok") return "";
      if (row.type === "connector") return "Add a configuration";
      if (row.type === "playbook" && collectionBySlug[row.slug]) return "Open collection";
      return "";
    };
    $scope.nextHref = function (row) {
      if (!$scope.nextLabel(row)) return "";
      return row.type === "connector" ? PAGE_CONNECTORS : collectionPage(collectionBySlug[row.slug]);
    };

    $scope.refresh();
  }
})();
