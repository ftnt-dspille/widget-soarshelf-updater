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
    expect(rows).toEqual([{ slug: "a", type: "widget", title: "A", version: "1.0.0" }]);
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
