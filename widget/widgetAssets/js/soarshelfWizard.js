/* Copyright start
   MIT License
   Copyright (c) 2026 Your Team
   Copyright end */
"use strict";
// Pure rules for installing a soarshelf solution pack or playbook collection
// the way pyfsr does it. No DOM, no $http, no fetch: the controller does the I/O
// and calls these to build URLs, read the verified package, decide refusals and
// read results back. Routes and payloads are pyfsr's:
//   solution pack  -> pyfsr api/_solutionpacks.py upload_solutionpack (multipart
//                     POST /api/3/solutionpacks/install?$type=solutionpack[&$replace=true])
//                     then api/solution_packs.py wait_for_install / _drive_draft
//                     and api/import_config.py generate_options / wait_for_options /
//                     inspect_changes / trigger (PUT /api/import/<job>).
//   playbook       -> pyfsr api/workflow_collections.py import_export (bare POST of each
//                     collection, _clean_item first; replace = make private playbooks
//                     public, hard DELETE, then POST). pyfsr has no job-based wizard
//                     flow for collections, so this is the UI's second call.
(function (root) {
  var STRIP_KEYS = ["@context", "createDate", "modifyDate", "deletedAt", "importedBy", "id"];
  var PAYLOAD_KEYS = ["arguments", "params"];
  var IMPORT_TERMINAL = ["import complete", "completed", "failed", "error"];
  var IMPORT_FAILED = ["failed", "error"];
  var RISKY_MODULE_FIELDS = ["tablename", "name", "type"];

  function model() { return root.soarshelfModel || (typeof require === "function" ? require("./soarshelfModel.js") : null); }
  function compareVersions(a, b) { return model().compareVersions(a, b); }

  function zipError(msg) {
    var e = new Error(msg);
    e.code = "BAD_PACKAGE";
    return e;
  }

  // ---- zip reader (central directory + stored or deflate-raw entries) -------
  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000; }
  function utf8(bytes) {
    var TD = typeof TextDecoder !== "undefined" ? TextDecoder : null;
    if (!TD) throw zipError("This browser cannot read the package (no TextDecoder).");
    return new TD("utf-8").decode(bytes);
  }

  // Entries of a zip: {name, method, compSize, size, offset}. Throws BAD_PACKAGE for a non-zip.
  function zipEntries(buf) {
    var b = new Uint8Array(buf);
    var eocd = -1;
    for (var i = b.length - 22; i >= 0 && i >= b.length - 22 - 65557; i--) {
      if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) { eocd = i; break; }
    }
    if (eocd < 0) throw zipError("The package is not a zip archive. Nothing was changed.");
    var count = u16(b, eocd + 10);
    var p = u32(b, eocd + 16);
    var out = [];
    for (var n = 0; n < count; n++) {
      if (u32(b, p) !== 0x02014b50) throw zipError("The package's directory is damaged. Nothing was changed.");
      var method = u16(b, p + 10);
      var compSize = u32(b, p + 20);
      var size = u32(b, p + 24);
      var nlen = u16(b, p + 28), xlen = u16(b, p + 30), clen = u16(b, p + 32);
      var offset = u32(b, p + 42);
      out.push({ name: utf8(b.subarray(p + 46, p + 46 + nlen)), method: method, compSize: compSize, size: size, offset: offset });
      p += 46 + nlen + xlen + clen;
    }
    return out;
  }

  // Inflate raw deflate bytes. The browser path uses DecompressionStream; tests pass their own.
  function defaultInflate(bytes) {
    if (typeof DecompressionStream === "undefined" || typeof Response === "undefined" || typeof ReadableStream === "undefined") {
      return Promise.reject(zipError("This browser cannot unpack the package (no DecompressionStream)."));
    }
    var src = new ReadableStream({ start: function (c) { c.enqueue(bytes); c.close(); } });
    return new Response(src.pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer()
      .then(function (ab) { return new Uint8Array(ab); });
  }

  // Bytes of one entry as text. Method 0 (stored) and 8 (deflate) only.
  function zipReadText(buf, entry, inflate) {
    var b = new Uint8Array(buf);
    var start = entry.offset + 30 + u16(b, entry.offset + 26) + u16(b, entry.offset + 28);
    var data = b.subarray(start, start + entry.compSize);
    if (entry.method === 0) return Promise.resolve(utf8(data));
    if (entry.method !== 8) return Promise.reject(zipError("The package uses an unsupported zip method. Nothing was changed."));
    return (inflate || defaultInflate)(data).then(utf8);
  }

  // The solution pack's manifest: name, version and label from the shallowest info.json,
  // the playbooks (collection + playbook name) and any bundled connector/widget installers.
  // pyfsr refuses bundled installers on a Content Hub install (_refuse_bundled_installers),
  // so this returns them and the caller refuses.
  function packManifest(buf, inflate) {
    var entries = zipEntries(buf);
    var info = null;
    entries.forEach(function (e) {
      if (!/(^|\/)info\.json$/.test(e.name)) return;
      if (!info || e.name.split("/").length < info.name.split("/").length) info = e;
    });
    if (!info) return Promise.reject(zipError("The package has no info.json, so it is not a solution pack. Nothing was changed."));
    return zipReadText(buf, info, inflate).then(function (text) {
      var meta;
      try { meta = JSON.parse(text); } catch (e) { throw zipError("The pack's info.json is not valid JSON. Nothing was changed."); }
      if (!meta || !meta.name || !meta.version) throw zipError("The pack's info.json has no name or version. Nothing was changed.");
      var playbooks = entries
        .filter(function (e) { return /(^|\/)playbooks\/[^\/]+\/[^\/]+\.json$/.test(e.name) && !/collection\.metadata\.json$/.test(e.name); })
        .map(function (e) {
          var parts = e.name.split("/");
          return { collection: parts[parts.length - 2], playbook: parts[parts.length - 1].replace(/\.json$/, "") };
        });
      var installers = entries
        .filter(function (e) { return /(^|\/)(connectors|widgets)\/[^\/]+\.tgz$/.test(e.name); })
        .map(function (e) { return e.name; });
      return { name: String(meta.name), version: String(meta.version), label: meta.label || meta.name,
        fsrMinCompatibility: meta.fsrMinCompatibility || null, playbooks: playbooks, installers: installers };
    });
  }

  // ---- playbook collections -------------------------------------------------
  // The export envelope {type:"workflow_collections", data:[collection...]}; each collection
  // has name, uuid and workflows (pyfsr calls the playbooks "workflows" on the wire).
  function collectionEnvelope(text) {
    var env;
    try { env = JSON.parse(text); } catch (e) { throw zipError("The collection file is not valid JSON. Nothing was changed."); }
    if (!env || !Array.isArray(env.data) || !env.data.length) {
      throw zipError("The collection file has no collections in it. Nothing was changed.");
    }
    env.data.forEach(function (c) {
      if (!c || !c.name) throw zipError("A collection in the file has no name. Nothing was changed.");
    });
    return env;
  }

  // pyfsr _clean_item: drop server-generated keys from every record, copy the
  // step payloads (arguments, params) through unchanged.
  function cleanRecord(obj) {
    if (Array.isArray(obj)) return obj.map(cleanRecord);
    if (obj && typeof obj === "object") {
      var out = {};
      Object.keys(obj).forEach(function (k) {
        if (STRIP_KEYS.indexOf(k) !== -1) return;
        out[k] = PAYLOAD_KEYS.indexOf(k) !== -1 ? JSON.parse(JSON.stringify(obj[k])) : cleanRecord(obj[k]);
      });
      return out;
    }
    return obj;
  }

  function workflowsOf(col) { return (col && (col.workflows || col.playbooks)) || []; }

  // Collections on the box that clash with an incoming one: same name, or same uuid.
  // list: [{uuid, name}] from GET /api/3/workflow_collections.
  function collectionClashes(incoming, list) {
    var out = [];
    (incoming || []).forEach(function (c) {
      (list || []).forEach(function (r) {
        if (r.name === c.name) out.push({ name: c.name, uuid: r.uuid, reason: "name" });
        else if (c.uuid && r.uuid === c.uuid) out.push({ name: c.name, uuid: r.uuid, reason: "uuid" });
      });
    });
    return out;
  }

  // ---- solution pack installed-state, dependencies --------------------------
  // POST /api/query/solutionpacks: pyfsr content_hub._search_content for installed packs.
  function packQueryUrl() { return "/api/query/solutionpacks?$limit=200&$page=1"; }
  function packQueryBody(name) {
    return {
      sort: [{ field: "label", direction: "ASC" }],
      limit: 200,
      logic: "AND",
      filters: [
        { field: "type", operator: "in", value: ["solutionpack"] },
        { field: "installed", operator: "eq", value: true }
      ],
      search: String(name || ""),
      __selectFields: ["uuid", "name", "label", "version", "installed", "local", "draft", "type"]
    };
  }
  // Installed packs as {uuid, name, version, draft}; exact name matching is the caller's job.
  function installedPacks(resp) {
    var d = resp && resp.data ? resp.data : resp || {};
    var members = d["hydra:member"] || d.member || [];
    return members.filter(function (m) { return m && m.name; }).map(function (m) {
      return { uuid: m.uuid || String(m["@id"] || "").split("/").pop(), name: m.name, version: String(m.version || ""), draft: !!m.draft };
    });
  }
  function findPack(packs, name) {
    var hits = (packs || []).filter(function (p) { return p.name === name && !p.draft; });
    if (!hits.length) return null;
    return hits.reduce(function (best, p) { return compareVersions(p.version, best.version) > 0 ? p : best; });
  }

  // Pack dependencies a playbook or pack declares (detail.dependencies.solutionPacks):
  // each missing or too-old one is returned as {name, version, reason}.
  function missingPackDeps(detail, packs) {
    var deps = (detail && detail.dependencies && detail.dependencies.solutionPacks) || [];
    var out = [];
    deps.forEach(function (dep) {
      var hit = findPack(packs, dep.name);
      if (!hit) out.push({ name: dep.name, version: dep.version || null, reason: "missing" });
      else if (dep.version && compareVersions(hit.version, dep.version) < 0) out.push({ name: dep.name, version: dep.version, reason: "older" });
    });
    return out;
  }
  function depsRefusal(missing) {
    if (!missing || !missing.length) return null;
    var list = missing.map(function (m) {
      return m.name + (m.version ? " >= " + m.version : "") + (m.reason === "older" ? " (installed one is older)" : " (not installed)");
    }).join(", ");
    return "Requires solution pack " + list + ". Install it from soarshelf first, then try again. Nothing was changed.";
  }

  // ---- what an install will carry (shown before the Install click) ----------
  function previewRows(detail) {
    return ((detail && detail.collections) || []).map(function (c) {
      return { collection: c.name, playbooks: workflowsOf(c).map(function (w) { return w.name; }) };
    });
  }

  // ---- Import Wizard routes (solution pack path) ----------------------------
  function packUploadUrl(replace) {
    return "/api/3/solutionpacks/install?$type=solutionpack" + (replace ? "&$replace=true" : "");
  }
  // The async import job the install response embeds (pyfsr SolutionPackInstallResponse.job_id).
  function jobIdFromInstall(resp) {
    var job = resp && resp.importJob;
    if (!job) return null;
    if (job.uuid) return job.uuid;
    var iri = String(job["@id"] || "");
    return iri ? iri.split("/").pop() : null;
  }
  // pyfsr install_status: GET /api/3/import_jobs/<job> with the progress fields only.
  function jobStatusUrl(job) {
    return "/api/3/import_jobs/" + encodeURIComponent(job) +
      "?__selectFields=status&__selectFields=progressPercent&__selectFields=errorMessage&__selectFields=currentlyImporting";
  }
  // pyfsr import_config.generate_options (GET starts the async option walk) and trigger (PUT runs it).
  function generateOptionsUrl(job) { return "/api/import/" + encodeURIComponent(job); }
  function triggerUrl(job) { return "/api/import/" + encodeURIComponent(job); }
  // pyfsr get_job / wait_for_options: the job record with options.
  function jobRecordUrl(job) { return "/api/3/import_jobs/" + encodeURIComponent(job); }
  // pyfsr _discard: the job and its uploaded file are deleted when a run is refused.
  function discardJobUrl(job) { return "/api/3/import_jobs/" + encodeURIComponent(job); }

  function isTerminal(status) { return IMPORT_TERMINAL.indexOf(String(status || "").trim().toLowerCase()) !== -1; }
  function isFailed(status) { return IMPORT_FAILED.indexOf(String(status || "").trim().toLowerCase()) !== -1; }
  function isDraft(status) { return String(status || "").trim().toLowerCase() === "draft"; }

  // pyfsr import_config.inspect_changes: schema changes in generated options that drive a
  // destructive migrate. An empty list means the options can be imported as they are.
  function inspectChanges(options) {
    var risks = [];
    var mods = (options && options.modules && Array.isArray(options.modules.values)) ? options.modules.values : [];
    mods.forEach(function (m) {
      if (!m || m.include === false) return;
      var mtype = m.type || m.name;
      (m.changes || []).forEach(function (ch) {
        if (!ch || typeof ch.field !== "string") return;
        if (RISKY_MODULE_FIELDS.indexOf(ch.field.toLowerCase()) !== -1) {
          risks.push({ module: mtype, scope: "module", field: ch.field, kind: ch.field + " change", message: ch.message || (ch.field + " changed") });
        }
      });
      (m.attributes || []).forEach(function (a) {
        if (!a || a.include === false) return;
        var entries = [];
        if (a.changes && typeof a.changes === "object" && !Array.isArray(a.changes)) {
          Object.keys(a.changes).forEach(function (k) {
            if (Array.isArray(a.changes[k])) a.changes[k].forEach(function (e) { if (e && typeof e === "object") entries.push(e); });
          });
        }
        if (entries.some(function (e) { return e.field === "type"; })) {
          risks.push({ module: mtype, scope: "attribute", field: a.name, kind: "field type change", message: "field '" + a.name + "' changes type (column rewrite)" });
        }
        if (a.inUniqueConstraint && entries.length) {
          risks.push({ module: mtype, scope: "attribute", field: a.name, kind: "unique-constraint field change", message: "field '" + a.name + "' is in a unique constraint and changes" });
        }
      });
    });
    return risks;
  }
  function risksRefusal(risks) {
    if (!risks || !risks.length) return null;
    return "The import would change the schema (" + risks.map(function (r) { return r.kind + " on " + r.module; }).join(", ") +
      "). This widget does not run schema changes. Nothing was imported. Use the Import Wizard to review it.";
  }

  // ---- collection import routes ---------------------------------------------
  function collectionsListUrl() { return "/api/3/workflow_collections?$limit=1000"; }
  function collectionPostUrl() { return "/api/3/workflow_collections"; }
  function collectionDetailUrl(uuid) { return "/api/3/workflow_collections/" + encodeURIComponent(uuid) + "?$relationships=true"; }
  // pyfsr delete(hard=True): $hardDelete + $showDeleted, no body.
  function collectionDeleteUrl(uuid) { return "/api/3/workflow_collections/" + encodeURIComponent(uuid) + "?$hardDelete=true&$showDeleted=true"; }
  function workflowUrl(uuid) { return "/api/3/workflows/" + encodeURIComponent(uuid); }
  // pyfsr _make_playbooks_public: private playbooks must be public before the collection can be deleted.
  function privatePlaybookUuids(detail) {
    return ((detail && detail.workflows) || []).filter(function (w) { return w && w.isPrivate && w.uuid; }).map(function (w) { return w.uuid; });
  }
  function workflowPublicBody() { return { isPrivate: false, owners: [] }; }

  function collectionsOnBox(resp) {
    var d = resp && resp.data ? resp.data : resp || {};
    var members = d["hydra:member"] || d.member || d.data || [];
    return members.filter(function (m) { return m && m.name; }).map(function (m) {
      return { uuid: m.uuid || String(m["@id"] || "").split("/").pop(), name: m.name };
    });
  }
  function collectionRefusal(detail) {
    if (!((detail && detail.collections) || []).length) return "soarshelf lists no playbook collection in this item. Nothing was changed.";
    return null;
  }
  function packRefusal(row) {
    var d = (row && row.detail) || {};
    var dl = d.download;
    if (!dl || !dl.path || !dl.sha256) return "soarshelf has no verified package for this item. Nothing was changed.";
    return null;
  }
  function playbookRefusal(row) {
    var d = (row && row.detail) || {};
    var dl = d.download;
    if (!dl || !dl.path || !dl.sha256) return "soarshelf has no verified package for this item. Nothing was changed.";
    return collectionRefusal(d);
  }

  // Read-back: a collection's playbook count on the box vs the envelope.
  function workflowCount(detail) { return workflowsOf(detail).length; }

  var api = {
    zipEntries: zipEntries,
    zipReadText: zipReadText,
    defaultInflate: defaultInflate,
    packManifest: packManifest,
    collectionEnvelope: collectionEnvelope,
    cleanRecord: cleanRecord,
    workflowsOf: workflowsOf,
    workflowCount: workflowCount,
    decodeText: function (buf) { return utf8(new Uint8Array(buf)); },
    collectionClashes: collectionClashes,
    collectionsOnBox: collectionsOnBox,
    collectionsListUrl: collectionsListUrl,
    collectionPostUrl: collectionPostUrl,
    collectionDetailUrl: collectionDetailUrl,
    collectionDeleteUrl: collectionDeleteUrl,
    workflowUrl: workflowUrl,
    privatePlaybookUuids: privatePlaybookUuids,
    workflowPublicBody: workflowPublicBody,
    packQueryUrl: packQueryUrl,
    packQueryBody: packQueryBody,
    installedPacks: installedPacks,
    findPack: findPack,
    missingPackDeps: missingPackDeps,
    depsRefusal: depsRefusal,
    previewRows: previewRows,
    packUploadUrl: packUploadUrl,
    jobIdFromInstall: jobIdFromInstall,
    jobStatusUrl: jobStatusUrl,
    generateOptionsUrl: generateOptionsUrl,
    triggerUrl: triggerUrl,
    jobRecordUrl: jobRecordUrl,
    discardJobUrl: discardJobUrl,
    isTerminal: isTerminal,
    isFailed: isFailed,
    isDraft: isDraft,
    inspectChanges: inspectChanges,
    risksRefusal: risksRefusal,
    packRefusal: packRefusal,
    playbookRefusal: playbookRefusal
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.soarshelfWizard = api;
})(typeof window !== "undefined" ? window : globalThis);
