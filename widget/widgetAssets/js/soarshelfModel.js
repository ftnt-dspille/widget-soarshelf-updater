/* Copyright start
   MIT License
   Copyright (c) 2026 Your Team
   Copyright end */
"use strict";
// Pure model for the Soarshelf Updates widget: catalog normalising, version
// comparison, installed-vs-catalog status, and the sha256 gate that every
// downloaded package must pass before it is installed. No DOM, no $http.
(function (root) {
  var DEFAULT_CATALOG_BASE = "https://soarshelf.pages.dev";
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
        return { slug: i.slug, type: i.type, title: i.title || i.displayName || i.slug, version: i.version || "" };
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

  var api = {
    DEFAULT_CATALOG_BASE: DEFAULT_CATALOG_BASE,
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
