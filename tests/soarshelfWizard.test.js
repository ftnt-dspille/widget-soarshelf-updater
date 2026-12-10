"use strict";
// Unit tests for the solution-pack and playbook-collection rules
// (widgetAssets/js/soarshelfWizard.js). The zip fixtures are real zip bytes built
// here (stored and deflated entries), so the reader is tested against the format,
// not against a mock of it. The controller's I/O is covered in view.controller.test.js.
const zlib = require("zlib");
const { TextDecoder } = require("util");

global.TextDecoder = TextDecoder;
global.window.soarshelfModel = require("../widget/widgetAssets/js/soarshelfModel.js");
const W = require("../widget/widgetAssets/js/soarshelfWizard.js");

const inflate = (bytes) => Promise.resolve(zlib.inflateRawSync(bytes));

// A zip archive with the given entries: [{ name, data, deflate? }].
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const raw = Buffer.from(e.data, "utf8");
    const method = e.deflate ? 8 : 0;
    const comp = e.deflate ? zlib.deflateRawSync(raw) : raw;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const PACK_INFO = JSON.stringify({ name: "aiInvestigationDemo", version: "1.0.4", label: "AI Investigation Demo", type: "solutionpack", fsrMinCompatibility: "8.0.1" });
function packZip(extra, deflate) {
  return buildZip([
    { name: "export_abc/info.json", data: PACK_INFO, deflate },
    { name: "export_abc/playbooks/AI Investigation Demo/One.json", data: "{}", deflate },
    { name: "export_abc/playbooks/AI Investigation Demo/Two.json", data: "{}", deflate },
    { name: "export_abc/playbooks/AI Investigation Demo/collection.metadata.json", data: "{}", deflate },
  ].concat(extra || []));
}

describe("zipEntries", () => {
  test("lists stored and deflated entries with their names and sizes", () => {
    const zip = packZip([{ name: "export_abc/readme.txt", data: "hello hello hello", deflate: true }], true);
    const names = W.zipEntries(zip).map((e) => e.name);
    expect(names).toEqual([
      "export_abc/info.json",
      "export_abc/playbooks/AI Investigation Demo/One.json",
      "export_abc/playbooks/AI Investigation Demo/Two.json",
      "export_abc/playbooks/AI Investigation Demo/collection.metadata.json",
      "export_abc/readme.txt",
    ]);
  });

  test("refuses bytes that are not a zip", () => {
    expect(() => W.zipEntries(Buffer.from("this is not a zip file at all"))).toThrow(/not a zip archive/);
  });
});

describe("packManifest", () => {
  test("reads name, version and label from info.json and lists the playbooks", async () => {
    const m = await W.packManifest(packZip(null, false), inflate);
    expect(m.name).toBe("aiInvestigationDemo");
    expect(m.version).toBe("1.0.4");
    expect(m.label).toBe("AI Investigation Demo");
    expect(m.fsrMinCompatibility).toBe("8.0.1");
    expect(m.playbooks).toEqual([
      { collection: "AI Investigation Demo", playbook: "One" },
      { collection: "AI Investigation Demo", playbook: "Two" },
    ]);
    expect(m.installers).toEqual([]);
  });

  test("reads deflated entries the same way", async () => {
    const m = await W.packManifest(packZip(null, true), inflate);
    expect(m.name).toBe("aiInvestigationDemo");
    expect(m.playbooks).toHaveLength(2);
  });

  test("flags bundled connector and widget installers so the caller can refuse", async () => {
    const zip = packZip([{ name: "export_abc/connectors/x-1.0.0.tgz", data: "tgz" }], false);
    const m = await W.packManifest(zip, inflate);
    expect(m.installers).toEqual(["export_abc/connectors/x-1.0.0.tgz"]);
  });

  test("refuses a zip without info.json", async () => {
    const zip = buildZip([{ name: "export_abc/playbooks/P/One.json", data: "{}" }]);
    await expect(W.packManifest(zip, inflate)).rejects.toThrow(/no info\.json/);
  });

  test("refuses an info.json with no name or version", async () => {
    const zip = buildZip([{ name: "export_abc/info.json", data: JSON.stringify({ name: "x" }) }]);
    await expect(W.packManifest(zip, inflate)).rejects.toThrow(/no name or version/);
  });

  test("refuses an info.json that is not JSON", async () => {
    const zip = buildZip([{ name: "info.json", data: "{not json" }]);
    await expect(W.packManifest(zip, inflate)).rejects.toThrow(/not valid JSON/);
  });
});

describe("collections", () => {
  const ENVELOPE = JSON.stringify({
    type: "workflow_collections",
    data: [{ "@type": "WorkflowCollection", name: "Compiler Examples", uuid: "u-1", id: 7, createDate: "x",
      workflows: [{ name: "Confirm", uuid: "w-1", id: 9, isPrivate: true, steps: [{ name: "s", arguments: { id: "keep" } }] }] }],
  });

  test("collectionEnvelope accepts the export envelope and returns its collections", () => {
    const env = W.collectionEnvelope(ENVELOPE);
    expect(env.data).toHaveLength(1);
    expect(env.data[0].name).toBe("Compiler Examples");
  });

  test("collectionEnvelope refuses a file with no collections or an unnamed one", () => {
    expect(() => W.collectionEnvelope("{}")).toThrow(/no collections/);
    expect(() => W.collectionEnvelope(JSON.stringify({ data: [] }))).toThrow(/no collections/);
    expect(() => W.collectionEnvelope(JSON.stringify({ data: [{ uuid: "x" }] }))).toThrow(/has no name/);
    expect(() => W.collectionEnvelope("not json")).toThrow(/not valid JSON/);
  });

  test("cleanRecord drops server keys everywhere but keeps step payloads as they are", () => {
    const env = W.collectionEnvelope(ENVELOPE);
    const clean = W.cleanRecord(env.data[0]);
    expect(clean.id).toBeUndefined();
    expect(clean.createDate).toBeUndefined();
    expect(clean["@type"]).toBe("WorkflowCollection"); // pyfsr _STRIP_KEYS does not drop @type
    expect(clean.uuid).toBe("u-1");
    expect(clean.workflows[0].id).toBeUndefined();
    expect(clean.workflows[0].steps[0].arguments).toEqual({ id: "keep" });
  });

  test("collectionClashes finds a same-name and a same-uuid collection on the box", () => {
    const incoming = [{ name: "A", uuid: "u-a" }, { name: "B", uuid: "u-b" }];
    const onBox = [{ name: "A", uuid: "other" }, { name: "Z", uuid: "u-b" }];
    expect(W.collectionClashes(incoming, onBox)).toEqual([
      { name: "A", uuid: "other", reason: "name" },
      { name: "B", uuid: "u-b", reason: "uuid" },
    ]);
    expect(W.collectionClashes(incoming, [])).toEqual([]);
  });

  test("collectionsOnBox reads the hydra list", () => {
    const resp = { data: { "hydra:member": [{ uuid: "u-1", name: "A" }, { "@id": "/api/3/workflow_collections/u-2", name: "B" }, { name: "" }] } };
    expect(W.collectionsOnBox(resp)).toEqual([{ uuid: "u-1", name: "A" }, { uuid: "u-2", name: "B" }]);
  });

  test("privatePlaybookUuids returns only the private playbooks", () => {
    const detail = { workflows: [{ uuid: "a", isPrivate: true }, { uuid: "b", isPrivate: false }, { isPrivate: true }] };
    expect(W.privatePlaybookUuids(detail)).toEqual(["a"]);
    expect(W.workflowPublicBody()).toEqual({ isPrivate: false, owners: [] });
  });

  test("the URLs carry pyfsr's hard-delete and relationship parameters", () => {
    expect(W.collectionsListUrl()).toBe("/api/3/workflow_collections?$limit=1000");
    expect(W.collectionPostUrl()).toBe("/api/3/workflow_collections");
    expect(W.collectionDetailUrl("u-1")).toBe("/api/3/workflow_collections/u-1?$relationships=true");
    expect(W.collectionDeleteUrl("u-1")).toBe("/api/3/workflow_collections/u-1?$hardDelete=true&$showDeleted=true");
    expect(W.workflowUrl("w-1")).toBe("/api/3/workflows/w-1");
  });

  test("workflowCount reads the playbooks of a collection record", () => {
    expect(W.workflowCount({ workflows: [{}, {}] })).toBe(2);
    expect(W.workflowCount({})).toBe(0);
  });

  test("playbookRefusal refuses without a verified package or a named collection", () => {
    expect(W.playbookRefusal({ detail: { download: null, collections: [{ name: "A" }] } })).toMatch(/no verified package/);
    expect(W.playbookRefusal({ detail: { download: { path: "/p", sha256: "x" }, collections: [] } })).toMatch(/lists no playbook collection/);
    expect(W.playbookRefusal({ detail: { download: { path: "/p", sha256: "x" }, collections: [{ name: "A" }] } })).toBeNull();
  });
});

describe("solution packs on the box", () => {
  const LIST = {
    data: {
      "hydra:member": [
        { uuid: "p-1", name: "aiInvestigationDemo", version: "1.0.3", draft: false },
        { uuid: "p-2", name: "aiInvestigationDemo", version: "1.0.10", draft: false },
        { uuid: "p-3", name: "aiInvestigationDemo", version: "1.0.99", draft: true },
        { uuid: "p-4", name: "sOARFramework", version: "2.2.1", draft: false },
      ],
    },
  };

  test("installedPacks reads the query rows and findPack picks the newest live exact match", () => {
    const packs = W.installedPacks(LIST);
    expect(packs).toHaveLength(4);
    expect(W.findPack(packs, "aiInvestigationDemo").version).toBe("1.0.10");
    expect(W.findPack(packs, "missing")).toBeNull();
  });

  test("packQueryBody filters to installed solution packs", () => {
    const body = W.packQueryBody("x");
    expect(body.filters).toEqual([
      { field: "type", operator: "in", value: ["solutionpack"] },
      { field: "installed", operator: "eq", value: true },
    ]);
    expect(body.search).toBe("x");
    expect(W.packQueryUrl()).toMatch(/^\/api\/query\/solutionpacks\?/);
  });

  test("missingPackDeps names a pack that is absent, and one that is too old", () => {
    const packs = W.installedPacks(LIST);
    const detail = { dependencies: { solutionPacks: [
      { name: "sOARFramework", version: "2.0.0" },
      { name: "fortiEDRPack", version: "1.2.0" },
      { name: "aiInvestigationDemo", version: "1.1.0" },
      { name: "sOARFramework", version: null },
    ] } };
    expect(W.missingPackDeps(detail, packs)).toEqual([
      { name: "fortiEDRPack", version: "1.2.0", reason: "missing" },
      { name: "aiInvestigationDemo", version: "1.1.0", reason: "older" },
    ]);
    expect(W.missingPackDeps({}, packs)).toEqual([]);
  });

  test("depsRefusal says what to install and that nothing changed", () => {
    expect(W.depsRefusal([])).toBeNull();
    const msg = W.depsRefusal([{ name: "fortiEDRPack", version: "1.2.0", reason: "missing" }]);
    expect(msg).toMatch(/Requires solution pack fortiEDRPack >= 1\.2\.0/);
    expect(msg).toMatch(/Nothing was changed/);
  });

  test("packRefusal refuses without a verified package", () => {
    expect(W.packRefusal({ detail: {} })).toMatch(/no verified package/);
    expect(W.packRefusal({ detail: { download: { path: "/p", sha256: "abc" } } })).toBeNull();
  });
});

describe("the Import Wizard route for a solution pack", () => {
  test("packUploadUrl sends $type=solutionpack and $replace only when replacing (pyfsr upload_solutionpack)", () => {
    expect(W.packUploadUrl(false)).toBe("/api/3/solutionpacks/install?$type=solutionpack");
    expect(W.packUploadUrl(true)).toBe("/api/3/solutionpacks/install?$type=solutionpack&$replace=true");
  });

  test("jobIdFromInstall reads the embedded import job by uuid or by @id (SolutionPackInstallResponse.job_id)", () => {
    expect(W.jobIdFromInstall({ importJob: { uuid: "job-1" } })).toBe("job-1");
    expect(W.jobIdFromInstall({ importJob: { "@id": "/api/3/import_jobs/job-2" } })).toBe("job-2");
    expect(W.jobIdFromInstall({})).toBeNull();
  });

  test("jobStatusUrl selects the progress fields, as pyfsr install_status does", () => {
    const url = W.jobStatusUrl("job-1");
    expect(url.startsWith("/api/3/import_jobs/job-1?")).toBe(true);
    ["status", "progressPercent", "errorMessage", "currentlyImporting"].forEach((f) => {
      expect(url).toContain("__selectFields=" + f);
    });
  });

  test("the generate, trigger, record and discard URLs are pyfsr's import_config routes", () => {
    expect(W.generateOptionsUrl("job-1")).toBe("/api/import/job-1");
    expect(W.triggerUrl("job-1")).toBe("/api/import/job-1");
    expect(W.jobRecordUrl("job-1")).toBe("/api/3/import_jobs/job-1");
    expect(W.discardJobUrl("job-1")).toBe("/api/3/import_jobs/job-1");
  });

  test("status helpers follow pyfsr's terminal and failed sets", () => {
    expect(W.isTerminal("Import Complete")).toBe(true);
    expect(W.isTerminal("Importing")).toBe(false);
    expect(W.isFailed("Error")).toBe(true);
    expect(W.isFailed("Import Complete")).toBe(false);
    expect(W.isDraft("Draft")).toBe(true);
  });

  test("inspectChanges flags module identity, attribute type and unique-constraint changes", () => {
    const options = { modules: { values: [
      { name: "notes", type: "notes", changes: [{ field: "tableName", message: "table renamed" }] },
      { name: "alerts", type: "alerts", attributes: [
        { name: "severity", changes: { any: [{ field: "type", message: "x" }] } },
        { name: "ref", inUniqueConstraint: true, changes: { any: [{ field: "label" }] } },
        { name: "skipped", include: false, changes: { any: [{ field: "type" }] } },
      ] },
      { name: "off", include: false, changes: [{ field: "name" }] },
    ] } };
    const risks = W.inspectChanges(options);
    expect(risks.map((r) => r.kind)).toEqual([
      "tableName change",
      "field type change",
      "unique-constraint field change",
    ]);
    expect(W.risksRefusal(risks)).toMatch(/does not run schema changes/);
  });

  test("inspectChanges is empty for options that change nothing risky, and risksRefusal is null", () => {
    expect(W.inspectChanges({ modules: { values: [{ name: "a", attributes: [{ name: "b", changes: {} }] }] } })).toEqual([]);
    expect(W.inspectChanges({})).toEqual([]);
    expect(W.risksRefusal([])).toBeNull();
  });
});

describe("text", () => {
  test("decodeText reads the bytes as UTF-8", () => {
    expect(W.decodeText(Buffer.from("café", "utf8"))).toBe("café");
  });
});
