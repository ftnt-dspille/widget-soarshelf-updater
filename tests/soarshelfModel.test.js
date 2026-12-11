"use strict";
// Unit tests for the pure model (widget/widgetAssets/js/soarshelfModel.js).
const crypto = require("crypto");
const m = require("../widget/widgetAssets/js/soarshelfModel.js");

const subtle = crypto.webcrypto.subtle;
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

describe("version compare", () => {
  test("compares numerically, not lexically", () => {
    expect(m.compareVersions("1.10.0", "1.9.2")).toBe(1);
    expect(m.compareVersions("1.0.0", "1.0.1")).toBe(-1);
    expect(m.compareVersions("2.0", "2.0.0")).toBe(0);
  });
});

describe("status", () => {
  test("not installed when the box has no record", () => {
    expect(m.statusFor(null, "1.0.1")).toBe("not-installed");
  });
  test("update available when the box is behind soarshelf", () => {
    expect(m.statusFor({ version: "1.0.0", draft: false }, "1.0.1")).toBe("update-available");
  });
  test("up to date when versions match", () => {
    expect(m.statusFor({ version: "1.0.1", draft: false }, "1.0.1")).toBe("up-to-date");
  });
  test("installed newer than the catalog", () => {
    expect(m.statusFor({ version: "1.2.0", draft: false }, "1.0.1")).toBe("installed-newer");
  });
  test("a draft is reported as a draft whatever its version", () => {
    expect(m.statusFor({ version: "1.0.0", draft: true }, "1.0.1")).toBe("draft");
  });
});

describe("matching installed records", () => {
  const installed = [
    { name: "ztpTemplateMap", version: "1.0.0", draft: false },
    { name: "ztpTemplateMap", version: "1.0.1", draft: false },
    { name: "ztpTemplateMapX", version: "9.0.0", draft: false },
  ];
  test("matches by exact name and takes the highest version", () => {
    const rec = m.findInstalled({}, installed, "ztpTemplateMap");
    expect(rec.version).toBe("1.0.1");
  });
  test("no match on a prefix or a missing name", () => {
    expect(m.findInstalled({}, installed, "ztpTemplate")).toBeNull();
    expect(m.findInstalled({}, installed, "")).toBeNull();
  });
});

describe("catalog rows", () => {
  test("keeps only the wanted types and skips junk", () => {
    const rows = m.catalogRows(
      { items: [{ slug: "a", type: "widget", version: "1.0.0", title: "A" }, { slug: "b", type: "playbook" }, null] },
      ["widget"]
    );
    expect(rows).toEqual([{ slug: "a", type: "widget", title: "A", version: "1.0.0",
      summary: "", tags: [], published: "", updated: "" }]);
  });
});

describe("catalogue browsing", () => {
  test("markdown becomes plain sections: headings, paragraphs, bullets and code, never HTML", () => {
    const md = "Intro with **bold** and `code`.\n\n## Install\nRun it.\n- one\n- two\n```\nx <b>\n```\n### Notes\n[docs](https://example.test) text";
    const sections = m.markdownSections(md);
    expect(sections[0]).toEqual({ heading: "", blocks: [{ type: "p", text: "Intro with bold and code." }] });
    expect(sections[1].heading).toBe("Install");
    expect(sections[1].blocks).toEqual([
      { type: "p", text: "Run it." },
      { type: "ul", items: ["one", "two"] },
      { type: "code", text: "x <b>" },
    ]);
    expect(sections[2]).toEqual({ heading: "Notes", blocks: [{ type: "p", text: "docs text" }] });
  });

  test("an empty description gives no sections", () => {
    expect(m.markdownSections("")).toEqual([]);
    expect(m.markdownSections(undefined)).toEqual([]);
  });

  test("search needs every word in the title, summary, type, tags or description", () => {
    const row = { title: "Soarshelf Updates", summary: "Installs widgets", type: "widget", tags: ["updates"] };
    const text = m.searchTextOf(row, { description: "Pictures of the catalogue" });
    const r = Object.assign({ searchText: text }, row);
    expect(m.matchesQuery(r, "")).toBe(true);
    expect(m.matchesQuery(r, "installs UPDATES")).toBe(true);
    expect(m.matchesQuery(r, "catalogue")).toBe(true);
    expect(m.matchesQuery(r, "playbook")).toBe(false);
    expect(m.matchesQuery(Object.assign({ searchText: text }, row), "widget updates missing")).toBe(false);
  });

  test("status filter: all shows installed and updates, not-installed only when asked", () => {
    const inst = { installed: { version: "1.0.0" }, status: "update-available" };
    const up = { installed: { version: "2.0.0" }, status: "up-to-date" };
    const none = { installed: null, status: "not-installed" };
    expect(m.matchesStatus(none, "all", false)).toBe(false);
    expect(m.matchesStatus(none, "all", true)).toBe(true);
    expect(m.matchesStatus(none, "notInstalled", false)).toBe(true);
    expect(m.matchesStatus(inst, "update", false)).toBe(true);
    expect(m.matchesStatus(up, "update", false)).toBe(false);
    expect(m.matchesStatus(up, "installed", false)).toBe(true);
  });

  test("sorting by version uses version order, and a second sort reverses", () => {
    const rows = [
      { title: "B", version: "1.10.0", installed: { version: "1.9.0" }, type: "widget", statusLabel: "x" },
      { title: "A", version: "1.9.2", installed: { version: "1.10.0" }, type: "connector", statusLabel: "y" },
    ];
    expect(m.sortRows(rows, "title", "asc").map((r) => r.title)).toEqual(["A", "B"]);
    expect(m.sortRows(rows, "title", "desc").map((r) => r.title)).toEqual(["B", "A"]);
    expect(m.sortRows(rows, "latest", "asc").map((r) => r.title)).toEqual(["A", "B"]);
    expect(m.sortRows(rows, "installed", "asc").map((r) => r.title)).toEqual(["B", "A"]);
    expect(rows[0].title).toBe("B"); // the input is not reordered
  });

  test("the read-back backoff adds up to about 60 seconds", () => {
    const total = m.PACK_READBACK_WAITS_MS.reduce((a, b) => a + b, 0);
    expect(total).toBe(60000);
  });
});

describe("sha256 gate", () => {
  const body = Buffer.from("tgz-bytes-for-test");
  test("accepts a download whose sha256 matches the catalog", async () => {
    const out = await m.verifySha256(body, sha(body), subtle);
    expect(out).toBe(body);
  });
  test("refuses a mismatched download with CHECKSUM_MISMATCH", async () => {
    const tampered = Buffer.from("tgz-bytes-for-test-tampered");
    await expect(m.verifySha256(tampered, sha(body), subtle)).rejects.toMatchObject({ code: "CHECKSUM_MISMATCH" });
  });
  test("refuses when the catalog gave no checksum", async () => {
    await expect(m.verifySha256(body, "", subtle)).rejects.toMatchObject({ code: "NO_CHECKSUM" });
  });
});

describe("base url", () => {
  test("falls back to the default for a non-https value", () => {
    expect(m.normalizeBase("http://x.example")).toBe(m.DEFAULT_CATALOG_BASE);
    expect(m.normalizeBase("https://c.example/")).toBe("https://c.example");
  });
});

describe("badges, counts and progress tone", () => {
  test("every status has a readable badge label and tone", () => {
    expect(m.statusView("update-available")).toEqual({ label: "Update available", tone: "warn" });
    expect(m.statusView("up-to-date")).toEqual({ label: "Up to date", tone: "ok" });
    expect(m.statusView("installed-newer")).toEqual({ label: "Newer than soarshelf", tone: "info" });
    expect(m.statusView("draft")).toEqual({ label: "Draft", tone: "draft" });
    expect(m.statusView("not-installed").tone).toBe("muted");
    expect(m.statusView("bogus").label).toBe("bogus");
  });
  test("summary counts installed rows and the updates among them, not the not-installed ones", () => {
    const rows = [
      { installed: { version: "1.0.0" }, status: "update-available" },
      { installed: { version: "2.0.0" }, status: "up-to-date" },
      { installed: null, status: "not-installed" },
      { installed: { version: "3.0.0" }, status: "update-available" },
    ];
    expect(m.summarize(rows)).toEqual({ installed: 3, updates: 2 });
    expect(m.summarize([])).toEqual({ installed: 0, updates: 0 });
  });
  test("progress tone: ok on Updated., busy while a step runs, error otherwise", () => {
    expect(m.progressTone("Updated.")).toBe("ok");
    expect(m.progressTone("Updated to 2.0.4. Configurations kept: 2.")).toBe("ok");
    expect(m.progressTone("Updated to 2.0.4. No configurations to keep.")).toBe("ok");
    expect(m.progressTone("Updated to 2.0.4, but 1 configuration(s) are missing: Lab. Re-create them in Connectors.")).toBe("error");
    expect(m.progressTone("Installing x.tgz on FortiSOAR...")).toBe("busy");
    expect(m.progressTone("sha256 mismatch: the download does not match. Not installed.")).toBe("error");
    expect(m.progressTone("")).toBe("");
  });
});

describe("connector matching", () => {
  const box = [
    { name: "fortinet-fortiflex", version: "1.0.0" },
    { name: "fortinet-fortiflex", version: "1.1.0" },
    { name: "smtp", version: "2.6.0" },
  ];
  test("matches any catalog connectors[] name and takes the highest installed version", () => {
    expect(m.findInstalledConnector(["fortinet-fortiflex"], box)).toEqual({ name: "fortinet-fortiflex", version: "1.1.0" });
  });
  test("no match when the catalog names are not on the box, or the list is empty", () => {
    expect(m.findInstalledConnector(["fortinet-socaas"], box)).toBeNull();
    expect(m.findInstalledConnector([], box)).toBeNull();
    expect(m.findInstalledConnector(undefined, box)).toBeNull();
    expect(m.findInstalledConnector(["smtp"], [])).toBeNull();
  });
});

describe("Build Your Own Widget read", () => {
  const settings = (entry) => ({
    "hydra:member": [
      { name: "Other", privateValues: { values: [{ allowCustomWidget: true }] } },
      { name: "Advanced Development Settings", privateValues: { values: [entry] } },
    ],
  });
  test("on only when allowCustomWidget is true on the Advanced Development Settings record", () => {
    expect(m.byowEnabled(settings({ allowCustomWidget: true, allowCustomConnector: false }))).toBe(true);
    expect(m.byowEnabled(settings({ allowCustomWidget: false, allowCustomConnector: true }))).toBe(false);
  });
  test("a truthy-but-not-true value does not count as on", () => {
    expect(m.byowEnabled(settings({ allowCustomWidget: "true" }))).toBe(false);
  });
  test("off when the record is missing, unreadable, or the response is empty", () => {
    expect(m.byowEnabled({ "hydra:member": [{ name: "Other" }] })).toBe(false);
    expect(m.byowEnabled({ data: {} })).toBe(false);
    expect(m.byowEnabled(null)).toBe(false);
  });
  test("accepts an axios-style response wrapping the members", () => {
    expect(m.byowEnabled({ data: settings({ allowCustomWidget: true }) })).toBe(true);
  });
});

describe("install route and publish manifest", () => {
  test("the installer URL is the pyfsr JWT upload with $replace=true", () => {
    expect(m.installUrl()).toBe("/api/3/solutionpacks/install?$type=widget&$replace=true");
  });
  test("publish manifest drops tree and sets the live flags, keeping the rest of the record", () => {
    const dev = { "@id": "/api/3/widgets/old", name: "ztpTemplateMap", version: "1.0.1", draft: true, installed: false, tree: [1, 2] };
    const out = m.publishManifest(dev, "abc", 1700000000);
    expect(out.tree).toBeUndefined();
    expect(out["@id"]).toBe("/api/3/widgets/abc");
    expect(out).toMatchObject({ name: "ztpTemplateMap", version: "1.0.1", draft: false, installed: true, enablePublish: false, replace: true, replaceVersions: [], publishedDate: 1700000000 });
  });
  test("publish manifest accepts a hydra member list", () => {
    const out = m.publishManifest({ "hydra:member": [{ name: "x", version: "2.0.0", draft: true }] }, "u", 1);
    expect(out).toMatchObject({ name: "x", version: "2.0.0", draft: false });
  });
  test("isPublished needs the exact name+version live, not a draft", () => {
    const list = [
      { name: "ztpTemplateMap", version: "1.0.1", draft: true },
      { name: "ztpTemplateMap", version: "1.0.0", draft: false },
    ];
    expect(m.isPublished(list, "ztpTemplateMap", "1.0.1")).toBe(false);
    expect(m.isPublished([{ name: "ztpTemplateMap", version: "1.0.1", draft: false }], "ztpTemplateMap", "1.0.1")).toBe(true);
    expect(m.isPublished(list, "ztpTemplateMap", "1.0.2")).toBe(false);
  });
  test("download URL is the catalog base plus the package path", () => {
    expect(m.downloadUrl("https://soarshelf.cse-fortisoar.com/", { path: "/downloads/a.tgz" })).toBe("https://soarshelf.cse-fortisoar.com/downloads/a.tgz");
    expect(m.downloadUrl("https://soarshelf.cse-fortisoar.com", null)).toBe("");
  });
});

describe("Build Your Own Widget write (pyfsr set_development_mode(widgets=True) shape)", () => {
  const settings = (entry, uuid) => ({
    "hydra:member": [{ name: "Advanced Development Settings", uuid: uuid || "abc-123", privateValues: { values: [entry] } }],
  });
  test("byowRecord reads the uuid and the values list of the named record", () => {
    const rec = m.byowRecord(settings({ allowCustomWidget: false }, "u-1"));
    expect(rec.uuid).toBe("u-1");
    expect(rec.values).toEqual([{ allowCustomWidget: false }]);
    expect(m.byowRecord({ "hydra:member": [] })).toBeNull();
  });
  test("byowRecord falls back to the @id tail when there is no uuid field", () => {
    const resp = { "hydra:member": [{ name: "Advanced Development Settings", "@id": "/api/3/system_settings/u-9", privateValues: { values: [{}] } }] };
    expect(m.byowRecord(resp).uuid).toBe("u-9");
  });
  test("byowEnableBody changes only allowCustomWidget and keeps every other flag", () => {
    const rec = { uuid: "u-1", values: [{ allowCustomConnector: true, allow_ai_agent: false, allowCustomWidget: false, extra: "x" }] };
    expect(m.byowEnableBody(rec)).toEqual({
      privateValues: { values: [{ allowCustomConnector: true, allow_ai_agent: false, allowCustomWidget: true, extra: "x" }] },
    });
    // the input record is not mutated
    expect(rec.values[0].allowCustomWidget).toBe(false);
  });
  test("byowEnableBody on an empty record still sends one entry with the flag on", () => {
    expect(m.byowEnableBody({ uuid: "u-1", values: [] })).toEqual({ privateValues: { values: [{ allowCustomWidget: true }] } });
  });
  test("byowWriteFailure: a 403 names the account and carries the server message and the by-hand location", () => {
    const msg = m.byowWriteFailure({ status: 403, data: { message: "Access Denied." } });
    expect(msg).toMatch(/not allowed to change system settings/);
    expect(msg).toMatch(/HTTP 403/);
    expect(msg).toMatch(/Server said: Access Denied\./);
    expect(msg).toContain(m.BYOW_MANUAL_HINT);
    expect(msg).toMatch(/System Configuration > Advanced Development Features/);
  });
  test("byowWriteFailure falls back to the error message when the server sent no body", () => {
    const msg = m.byowWriteFailure({ status: 500, message: "boom" });
    expect(msg).toMatch(/Server said: boom\./);
    expect(msg).toContain(m.BYOW_MANUAL_HINT);
  });
});

describe("connector update rules", () => {
  const withPkg = { slug: "f", version: "1.1.0", detail: { download: { path: "/d/f.tgz", filename: "f.tgz", sha256: "aa" } } };
  const installed = { id: 183, name: "fortinet-fortiflex", version: "1.0.0" };

  test("connectorInstallUrl is the Content Hub connector installer with $replace=true", () => {
    expect(m.connectorInstallUrl()).toBe("/api/3/solutionpacks/install?$type=connector&$replace=true");
  });

  test("connectorConfigsUrl reads by the numeric install id", () => {
    expect(m.connectorConfigsUrl(183)).toBe("/api/integration/configuration/?connector=183&page_size=100");
  });

  test("connectorUpdateRefusal: nothing installed is refused", () => {
    expect(m.connectorUpdateRefusal(withPkg, null)).toMatch(/not installed/);
  });

  test("connectorUpdateRefusal: a catalog item without a verified package is refused", () => {
    expect(m.connectorUpdateRefusal({ version: "1.1.0", detail: { download: null } }, installed)).toMatch(/no verified package/);
    expect(m.connectorUpdateRefusal({ version: "1.1.0", detail: { download: { path: "/x" } } }, installed)).toMatch(/no verified package/);
  });

  test("connectorUpdateRefusal: a same or lower version is refused", () => {
    expect(m.connectorUpdateRefusal({ version: "1.0.0", detail: withPkg.detail }, installed)).toMatch(/already the newest/);
    expect(m.connectorUpdateRefusal({ version: "0.9.0", detail: withPkg.detail }, installed)).toMatch(/already the newest/);
  });

  test("connectorUpdateRefusal: a newer verified package is allowed (null)", () => {
    expect(m.connectorUpdateRefusal(withPkg, installed)).toBeNull();
  });

  test("configRows reads the envelope data and keeps config_id and name", () => {
    expect(m.configRows({ data: { data: [{ config_id: "c1", name: "Lab", id: 9 }] } })).toEqual([{ config_id: "c1", name: "Lab" }]);
    expect(m.configRows({ data: { "hydra:member": [{ config_id: "c2", name: "Two" }] } })).toEqual([{ config_id: "c2", name: "Two" }]);
    expect(m.configRows({ data: {} })).toEqual([]);
  });

  test("configsKept counts configs present after by config_id and names the missing ones", () => {
    const before = [{ config_id: "a", name: "Lab" }, { config_id: "b", name: "Prod-ish" }];
    expect(m.configsKept(before, [{ config_id: "a", name: "Lab" }, { config_id: "b", name: "Prod-ish" }])).toEqual({ kept: 2, missing: [] });
    expect(m.configsKept(before, [{ config_id: "b", name: "Prod-ish" }])).toEqual({ kept: 1, missing: ["Lab"] });
    expect(m.configsKept([], [])).toEqual({ kept: 0, missing: [] });
  });
});
