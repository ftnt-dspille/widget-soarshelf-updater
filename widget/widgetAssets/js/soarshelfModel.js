/* Copyright start
   MIT License
   Copyright (c) 2026 Your Team
   Copyright end */
"use strict";
// Pure model for the Soarshelf Updates widget: catalog normalising, version
// comparison, installed-vs-catalog status, and the sha256 gate that every
// downloaded package must pass before it is installed. No DOM, no $http.
(function (root) {
  var DEFAULT_CATALOG_BASE = "https://soarshelf.cse-fortisoar.com";
  var TYPES = ["widget", "connector", "solution-pack", "playbook"];

  // "1.10.0" > "1.9.2"; missing parts count as 0; non-numeric parts compare as 0.
  function compareVersions(a, b) {
    var pa = String(a || "0").split(".");
    var pb = String(b || "0").split(".");
    var n = Math.max(pa.length, pb.length);
    for (var i = 0; i < n; i++) {
      var x = parseInt(pa[i], 10) || 0;
      var y = parseInt(pb[i], 10) || 0;
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  }

  function itemPageUrl(slug) {
    return DEFAULT_CATALOG_BASE + "/items/" + encodeURIComponent(slug);
  }

  function normalizeBase(base) {
    var b = String(base || DEFAULT_CATALOG_BASE).replace(/\/+$/, "");
    return /^https:\/\//i.test(b) ? b : DEFAULT_CATALOG_BASE;
  }

  // Catalog index entries that the widget can show, keyed by the name the
  // box uses for that kind of item. Widgets key on detail.widget.name (fetched
  // per item); connectors and packs key on the catalog connector/pack name.
  function catalogRows(index, types) {
    var items = (index && index.items) || [];
    var want = types && types.length ? types : TYPES;
    return items
      .filter(function (i) { return i && want.indexOf(i.type) !== -1; })
      .map(function (i) {
        return {
          slug: i.slug, type: i.type, title: i.title || i.displayName || i.slug, version: i.version || "",
          summary: i.summary || "", tags: i.tags || [], published: i.published || "", updated: i.updated || ""
        };
      });
  }

  // Match one catalog row against the box. `installed` is the list of box
  // records already reduced to {name, version, draft}. Returns the installed
  // record or null. Matching is by exact name; a widget row needs its
  // detail.widget.name, anything else is not matchable and returns null.
  function findInstalled(row, installed, keyName) {
    if (!keyName) return null;
    var hits = (installed || []).filter(function (r) { return r.name === keyName; });
    if (!hits.length) return null;
    return hits.reduce(function (best, r) {
      return compareVersions(r.version, best.version) > 0 ? r : best;
    });
  }

  // status: not-installed | up-to-date | update-available | installed-newer | draft
  function statusFor(installedRec, latestVersion) {
    if (!installedRec) return "not-installed";
    if (installedRec.draft) return "draft";
    var c = compareVersions(installedRec.version, latestVersion);
    if (c < 0) return "update-available";
    if (c > 0) return "installed-newer";
    return "up-to-date";
  }

  // Badge text and colour tone for a status (the view's .su-badge.<tone>).
  var STATUS_LABELS = {
    "not-installed": { label: "Not installed", tone: "muted" },
    "up-to-date": { label: "Up to date", tone: "ok" },
    "update-available": { label: "Update available", tone: "warn" },
    "installed-newer": { label: "Newer than soarshelf", tone: "info" },
    "draft": { label: "Draft", tone: "draft" },
    "installed": { label: "Installed", tone: "ok" }
  };
  function statusView(status) {
    return STATUS_LABELS[status] || { label: String(status || ""), tone: "muted" };
  }

  // Header counts over the rows the widget shows: how many are installed from
  // soarshelf, and how many of those have an update available.
  function summarize(rows) {
    var installed = (rows || []).filter(function (r) { return !!r.installed; });
    return {
      installed: installed.length,
      updates: installed.filter(function (r) { return r.status === "update-available"; }).length
    };
  }

  // Tone of a row's last action message: busy while it runs ("...."), ok on
  // success, error otherwise.
  function progressTone(message) {
    if (!message) return "";
    if (message === "Updated." || /^Installed\b.*[^.][.]$/.test(message) && !/\.\.\.$/.test(message)) return "ok";
    // A connector update: "Updated to 2.0.4. Configurations kept: 2." (or "No configurations to keep.").
    // "Updated to 2.0.4, but 1 configuration(s) are missing: ..." stays an error.
    if (/^Updated to [^,]+\. (Configurations kept: \d+|No configurations to keep)\.$/.test(message)) return "ok";
    if (/\.\.\.$/.test(message)) return "busy";
    return "error";
  }

  function hexFromBuffer(buf) {
    var bytes = new Uint8Array(buf);
    var out = "";
    for (var i = 0; i < bytes.length; i++) {
      out += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
    }
    return out;
  }

  // Refuse any package whose sha256 does not match the catalog. `subtle` is
  // crypto.subtle (injected so tests can use node's webcrypto). Resolves with
  // the verified ArrayBuffer, or rejects with an Error whose .code is
  // "CHECKSUM_MISMATCH" or "NO_CHECKSUM".
  function verifySha256(buf, expectedHex, subtle) {
    if (!expectedHex) {
      var e0 = new Error("Catalog gave no sha256 for this package; refusing to install.");
      e0.code = "NO_CHECKSUM";
      return Promise.reject(e0);
    }
    return subtle.digest("SHA-256", buf).then(function (digest) {
      var got = hexFromBuffer(digest);
      if (got !== String(expectedHex).toLowerCase()) {
        var e = new Error("sha256 mismatch: the download does not match the soarshelf catalog. Not installed.");
        e.code = "CHECKSUM_MISMATCH";
        e.expected = String(expectedHex).toLowerCase();
        e.actual = got;
        throw e;
      }
      return buf;
    });
  }

  // Build Your Own Widget is the Advanced Development Settings flag
  // allowCustomWidget. pyfsr reads it from the named system_settings record
  // (privateValues.values[0]). Anything unreadable counts as OFF, so the
  // widget never installs on a box where the flag cannot be confirmed.
  var BYOW_RECORD_NAME = "Advanced Development Settings";
  var BYOW_MANUAL_HINT = "To turn it on by hand: System Configuration > Advanced Development Features, " +
    "then switch on Build Your Own Widget and save.";

  // The Advanced Development Settings record from a system_settings list:
  // {uuid, values} where values is privateValues.values as read, or null.
  function byowRecord(resp) {
    var d = resp && resp.data ? resp.data : resp || {};
    var members = d["hydra:member"] || d.member || [];
    for (var i = 0; i < members.length; i++) {
      var m = members[i];
      if (!m || m.name !== BYOW_RECORD_NAME) continue;
      var uuid = m.uuid || String(m["@id"] || "").split("/").pop();
      return { uuid: uuid, values: (m.privateValues && m.privateValues.values) || [] };
    }
    return null;
  }

  function byowEnabled(resp) {
    var rec = byowRecord(resp);
    if (!rec) return false;
    return (rec.values[0] || {}).allowCustomWidget === true;
  }

  // Custom connectors (allowCustomConnector, same record): connector installs and
  // updates need it, as widget installs need Build Your Own Widget. Unreadable = off.
  function customConnectorsEnabled(resp) {
    var rec = byowRecord(resp);
    if (!rec) return false;
    return (rec.values[0] || {}).allowCustomConnector === true;
  }

  // PUT body that turns Build Your Own Widget on. Same shape pyfsr's
  // set_development_mode(widgets=True) sends: the whole values list as read,
  // with only allowCustomWidget changed, so the connector and agent flags keep their values.
  // keys: the flags to turn on (default: only allowCustomWidget); every other value is kept as read.
  function byowEnableBody(rec, keys) {
    var values = (rec && rec.values) || [];
    var out = values.map(function (v) { return Object.assign({}, v); });
    if (!out.length) out.push({});
    var on = {};
    (keys && keys.length ? keys : ["allowCustomWidget"]).forEach(function (k) { on[k] = true; });
    out[0] = Object.assign({}, out[0], on);
    return { privateValues: { values: out } };
  }

  // The message shown when the write fails: the server's own text when it
  // sent one, plus where to turn the setting on by hand.
  function byowWriteFailure(err) {
    var data = err && err.data;
    var serverMsg = (data && (data.message || data["hydra:description"] || data.error)) || (err && err.message) || "";
    var head = err && err.status === 403
      ? "Your account is not allowed to change system settings on this FortiSOAR (HTTP 403)."
      : "FortiSOAR refused the change.";
    var said = serverMsg ? " Server said: " + String(serverMsg).replace(/\.?\s*$/, ".") : "";
    return head + said + " " + BYOW_MANUAL_HINT;
  }

  // Where the soarshelf package itself lives, for the explain-and-link view.
  function downloadUrl(base, download) {
    if (!download || !download.path) return "";
    return normalizeBase(base) + download.path;
  }

  // Content Hub installer route used by pyfsr's JWT upload. $replace=true
  // matches pyfsr's default (replace an already-staged copy of the same version).
  function installUrl() {
    return "/api/3/solutionpacks/install?$type=widget&$replace=true";
  }

  // pyfsr publish(): take the development-workspace manifest, drop `tree`,
  // and PUT it back with the publish flags. `devResp` is the GET body of
  // /api/3/widgets/development/<uuid> (a bare record or a hydra member list).
  function publishManifest(devResp, uuid, nowSec) {
    var members = devResp && (devResp["hydra:member"] || devResp.member);
    var rec = members && members.length ? members[0] : devResp || {};
    var m = {};
    Object.keys(rec).forEach(function (k) { if (k !== "tree") m[k] = rec[k]; });
    m["@id"] = "/api/3/widgets/" + uuid;
    m.draft = false;
    m.installed = true;
    m.enablePublish = false;
    m.replace = true;
    m.replaceVersions = [];
    m.publishedDate = nowSec;
    return m;
  }

  // A catalog connector item lists the connector names it installs (connectors[]).
  // Match any of them against the box's connector records {name, version} and
  // take the highest installed version. Connectors are shown, never installed
  // by this widget (the update is a download link plus Update in FortiSOAR).
  function findInstalledConnector(names, installedConnectors) {
    if (!names || !names.length) return null;
    var hits = (installedConnectors || []).filter(function (r) { return names.indexOf(r.name) !== -1; });
    if (!hits.length) return null;
    return hits.reduce(function (best, r) {
      return compareVersions(r.version, best.version) > 0 ? r : best;
    });
  }

  // Content Hub installer route for a connector package (pyfsr install_from_file
  // with replace=True over JWT). $replace=true re-installs the same name over the
  // installed connector; the box keeps its configurations (probed on the lab box).
  // A new install (nothing of that name on the box) sends $replace=false, so it can never remove anything.
  // Content Hub install by name + version (pyfsr install's call): the restore after a failed replace.
  function connectorHubInstallUrl() {
    return "/api/3/solutionpacks/install";
  }

  function connectorInstallUrl(fresh) {
    return "/api/3/solutionpacks/install?$type=connector&$replace=" + (fresh ? "false" : "true");
  }

  // Why installing a soarshelf item that is not on the box must be refused, or null when it may run.
  function installRefusal(row) {
    if (!row || row.installed) return "Already installed on this FortiSOAR. Nothing was changed.";
    var d = row.detail || {};
    var dl = d.download;
    if (!dl || !dl.path || !dl.sha256) return "soarshelf has no verified package for this item. Nothing was changed.";
    if (row.type === "widget" && !(d.widget && d.widget.name)) return "The catalog does not name this widget. Nothing was changed.";
    if (row.type === "connector" && !(d.connectors && d.connectors.length)) return "The catalog does not name this connector. Nothing was changed.";
    if (row.type !== "widget" && row.type !== "connector") return "Only widgets and connectors can be installed from here.";
    return null;
  }

  // Configurations of one installed connector: GET /api/integration/configuration/
  // with the numeric install id (pyfsr list_configurations). Reduced to {config_id, name}.
  function connectorConfigsUrl(installId) {
    return "/api/integration/configuration/?connector=" + encodeURIComponent(String(installId)) + "&page_size=100";
  }

  function configRows(resp) {
    var d = resp && resp.data ? resp.data : resp || {};
    var rows = d.data || d["hydra:member"] || d.member || [];
    return rows.map(function (c) { return { config_id: c.config_id, name: c.name }; });
  }

  // Why a one-click connector update must be refused, or null when it may run.
  // Refuse before anything is sent to the box: not installed, no verified package
  // in the catalog, or a version that is not newer than what the box runs.
  function connectorUpdateRefusal(row, installedRec) {
    if (!installedRec) return "This connector is not installed on this FortiSOAR. Nothing was changed.";
    var dl = row && row.detail && row.detail.download;
    if (!dl || !dl.path || !dl.sha256) {
      return "soarshelf has no verified package for this connector. Nothing was changed.";
    }
    if (compareVersions(row.version, installedRec.version) <= 0) {
      return "Version " + installedRec.version + " is already the newest this FortiSOAR has. Nothing was changed.";
    }
    return null;
  }

  // Compare the configurations before and after an upgrade by config_id. Returns
  // { kept, missing } where missing lists the names of configurations that are gone.
  function configsKept(before, after) {
    var now = {};
    (after || []).forEach(function (c) { now[c.config_id] = true; });
    var missing = [];
    var kept = 0;
    (before || []).forEach(function (c) {
      if (now[c.config_id]) kept += 1; else missing.push(c.name || c.config_id);
    });
    return { kept: kept, missing: missing };
  }

  // True when the box lists the given name+version as live (installed, not a draft).
  function isPublished(installedList, name, version) {
    return (installedList || []).some(function (r) {
      return r.name === name && r.version === version && !r.draft;
    });
  }

  // ---- Catalogue browsing (search, filters, sort, detail sections) ----------

  var TYPE_LABELS = {
    "widget": "Widget",
    "connector": "Connector",
    "solution-pack": "Solution pack",
    "playbook": "Playbook collection"
  };
  function typeLabel(type) {
    return TYPE_LABELS[type] || String(type || "");
  }

  // Inline markdown reduced to plain text: bold and code marks are dropped, links keep their label.
  function plainText(s) {
    return String(s || "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .trim();
  }

  // Markdown to plain blocks the view can print with interpolation (never innerHTML):
  // [{heading, blocks: [{type: "p", text} | {type: "ul", items} | {type: "code", text}]}].
  // Every heading starts a section; text before the first heading goes in a section with no heading.
  function markdownSections(md) {
    var lines = String(md || "").replace(/\r/g, "").split("\n");
    var sections = [{ heading: "", blocks: [] }];
    var cur = sections[0];
    var para = [];
    var list = null;
    var code = null;
    function flushPara() {
      if (para.length) { cur.blocks.push({ type: "p", text: plainText(para.join(" ")) }); para = []; }
    }
    function flushList() {
      if (list) { cur.blocks.push({ type: "ul", items: list }); list = null; }
    }
    lines.forEach(function (line) {
      if (code !== null) {
        if (/^\s*```/.test(line)) { cur.blocks.push({ type: "code", text: code.join("\n") }); code = null; }
        else code.push(line);
        return;
      }
      if (/^\s*```/.test(line)) { flushPara(); flushList(); code = []; return; }
      var h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        flushPara(); flushList();
        cur = { heading: plainText(h[2]), blocks: [] };
        sections.push(cur);
        return;
      }
      var li = /^\s*[-*]\s+(.*)$/.exec(line);
      if (li) {
        flushPara();
        if (!list) list = [];
        list.push(plainText(li[1]));
        return;
      }
      if (!line.trim()) { flushPara(); flushList(); return; }
      flushList();
      para.push(line.trim());
    });
    if (code !== null) cur.blocks.push({ type: "code", text: code.join("\n") });
    flushPara();
    flushList();
    return sections.filter(function (s) { return s.heading || s.blocks.length; });
  }

  // Text a row is searched on: title, display name, summary, type, tags and the full description.
  function searchTextOf(row, detail) {
    return [row.title, row.displayName, row.summary, typeLabel(row.type), row.type,
      ((row.tags || []).join(" ")), (detail && detail.description) || ""].join(" ").toLowerCase();
  }
  // Every word of the query must appear in the row's search text.
  function matchesQuery(row, query) {
    var words = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    var hay = row.searchText || "";
    return words.every(function (w) { return hay.indexOf(w) !== -1; });
  }

  // Status filter: all (installed and updates, plus not-installed when showNotInstalled),
  // installed, update (an update is available), notInstalled.
  function matchesStatus(row, filter, showNotInstalled) {
    if (filter === "installed") return !!row.installed;
    if (filter === "update") return row.status === "update-available";
    if (filter === "notInstalled") return !row.installed;
    return !!row.installed || !!showNotInstalled;
  }

  var SORT_KEYS = ["title", "type", "installed", "latest", "status"];
  function installedVersion(row) {
    return (row.installed && row.installed.version) || "";
  }
  // Sorted copy. Version columns compare by version; text columns by locale-free lower case.
  function sortRows(rows, key, dir) {
    var k = SORT_KEYS.indexOf(key) === -1 ? "title" : key;
    var sign = dir === "desc" ? -1 : 1;
    var value = function (r) {
      if (k === "title") return String(r.title || "").toLowerCase();
      if (k === "type") return typeLabel(r.type).toLowerCase();
      if (k === "installed") return installedVersion(r);
      if (k === "latest") return String(r.version || "");
      return String(r.statusLabel || "").toLowerCase();
    };
    return (rows || []).slice().sort(function (a, b) {
      var va = value(a), vb = value(b);
      var c = (k === "installed" || k === "latest") ? compareVersions(va, vb) : (va < vb ? -1 : va > vb ? 1 : 0);
      if (c === 0) c = String(a.title || "").toLowerCase() < String(b.title || "").toLowerCase() ? -1 : 1;
      return c * sign;
    });
  }

  // Waits, in milliseconds, between read-backs of a solution pack after its import job reports
  // done. The box can take a while to list the new version. The total is about 60 s, then we report.
  var PACK_READBACK_WAITS_MS = [2000, 4000, 8000, 12000, 15000, 19000];

  var api = {
    TYPE_LABELS: TYPE_LABELS,
    typeLabel: typeLabel,
    plainText: plainText,
    markdownSections: markdownSections,
    searchTextOf: searchTextOf,
    matchesQuery: matchesQuery,
    matchesStatus: matchesStatus,
    sortRows: sortRows,
    SORT_KEYS: SORT_KEYS,
    PACK_READBACK_WAITS_MS: PACK_READBACK_WAITS_MS,
    DEFAULT_CATALOG_BASE: DEFAULT_CATALOG_BASE,
    BYOW_RECORD_NAME: BYOW_RECORD_NAME,
    byowEnabled: byowEnabled,
    byowRecord: byowRecord,
    byowEnableBody: byowEnableBody,
    byowWriteFailure: byowWriteFailure,
    BYOW_MANUAL_HINT: BYOW_MANUAL_HINT,
    downloadUrl: downloadUrl,
    installUrl: installUrl,
    publishManifest: publishManifest,
    isPublished: isPublished,
    findInstalledConnector: findInstalledConnector,
    connectorInstallUrl: connectorInstallUrl,
    connectorHubInstallUrl: connectorHubInstallUrl,
    connectorConfigsUrl: connectorConfigsUrl,
    configRows: configRows,
    connectorUpdateRefusal: connectorUpdateRefusal,
    installRefusal: installRefusal,
    customConnectorsEnabled: customConnectorsEnabled,
    configsKept: configsKept,
    statusView: statusView,
    summarize: summarize,
    progressTone: progressTone,
    TYPES: TYPES,
    compareVersions: compareVersions,
    itemPageUrl: itemPageUrl,
    normalizeBase: normalizeBase,
    catalogRows: catalogRows,
    findInstalled: findInstalled,
    statusFor: statusFor,
    hexFromBuffer: hexFromBuffer,
    verifySha256: verifySha256
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.soarshelfModel = api;
})(typeof window !== "undefined" ? window : globalThis);
