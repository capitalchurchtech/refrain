import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import JSZip from "jszip";
import { readPack, importPack, packRouter, missingMacros, missingFonts } from "../server/church-pack.js";
import { parseConventions } from "../server/conventions.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "refrain-pack-"));
const info = JSON.stringify({ format: "refrain-church-pack", version: 1, source: "Example Builder" });
const conventions = JSON.stringify({
  format: "refrain-conventions", version: 1, types: [{ key: "sermon", naming: "MM.YY", images: [{ use: "title", width: 10, height: 5 }], layouts: [{ slide: "intro", boxes: [{ font: "F", size: 3, x: 1, y: 2, width: 3, height: 4 }] }] }],
  fonts: ["No Such Font Here"], requiredMacros: ["Set > Go"],
});
const skill = "---\nname: talk-slides\ndescription: Make a talk\n---\nDo it.";
const zip = async (files, options = {}) => {
  const z = new JSZip();
  for (const [name, data] of Object.entries(files)) z.file(name, data, { createFolders: false, ...(options[name] ?? {}) });
  return z.generateAsync({ type: "nodebuffer", platform: "UNIX" });
};
const good = { "pack.json": info, "conventions.json": conventions, "skills/talk-slides/SKILL.md": skill, "skills/talk-slides/files/One, #1.probundle": "example" };

test("new conventions keys are passed through", () => {
  const data = parseConventions(conventions);
  assert.deepEqual([data.fonts, data.requiredMacros], [["No Such Font Here"], ["Set > Go"]]);
  const t = data.types[0];
  assert.deepEqual([t.naming, t.images[0].width, t.layouts[0].boxes[0].height], ["MM.YY", 10, 4]);
});

test("anything outside a pack's layout refuses the whole zip", async () => {
  const bad = ["../out.md", "/abs.md", "skills/../x/SKILL.md", "skills/a/files/../../x.pro", "skills/a/files/.hidden.pro", "skills/a/files/run.command", "notes.txt", "skills/A/SKILL.md"];
  for (const name of bad) {
    // JSZip tidies some of these as it writes, so the names are patched into the bytes afterwards.
    const stand = "q".repeat(Buffer.byteLength(name));
    const buf = await zip({ ...good, [stand]: "x" });
    for (let at = buf.indexOf(stand); at >= 0; at = buf.indexOf(stand, at + 1)) buf.write(name, at);
    assert.throws(() => readPack(buf), /Not imported/, name);
  }
  const link = await zip({ ...good, "skills/talk-slides/files/l.pro": "/etc/hosts" }, { "skills/talk-slides/files/l.pro": { unixPermissions: 0o120777 } });
  assert.throws(() => readPack(link), /link/);
  assert.throws(() => readPack(Buffer.from("no")), /zip/);
  const noInfo = await zip({ "conventions.json": conventions });
  assert.throws(() => readPack(noInfo), /pack\.json/);
  const huge = await zip({ ...good, "skills/talk-slides/SKILL.md": "a".repeat(300 * 1024) });
  assert.throws(() => readPack(huge), /too big/);
});

test("a second import keeps what it replaces and says what changed", async () => {
  const dir = tmp();
  const first = await importPack(dir, await zip(good), { now: new Date("2026-01-01T00:00:00Z") });
  assert.deepEqual([first.source, first.files.map((f) => f.what)], ["Example Builder", ["new", "new", "new", "new"]]);
  const second = await importPack(dir, await zip({ ...good, "skills/talk-slides/SKILL.md": `${skill}\nMore.`, "skills/talk-slides/files/One, #1.probundle": "changed" }), { now: new Date("2026-02-02T00:00:00Z") });
  assert.deepEqual(second.files.map((f) => f.what), ["unchanged", "unchanged", "replaced", "replaced"]);
  const at = (...p) => path.join(dir, "skills", "talk-slides", ...p);
  assert.equal(fs.readFileSync(at(".history", "SKILL-2026-02-02T00-00-00-000Z.md"), "utf8"), skill);
  assert.equal(fs.readFileSync(at("files", ".history", "One, #1-2026-02-02T00-00-00-000Z.probundle"), "utf8"), "example");
});

test("a link in the church folder is not written through", async () => {
  const dir = tmp();
  const outside = tmp();
  fs.mkdirSync(path.join(dir, "skills"));
  fs.symlinkSync(outside, path.join(dir, "skills", "talk-slides"));
  await assert.rejects(importPack(dir, await zip(good)), /is a link/);
  assert.deepEqual([fs.readdirSync(outside), fs.existsSync(path.join(dir, "conventions.json"))], [[], false]);
});

test("the route imports, lists the skills and says what this computer lacks", async () => {
  const root = tmp();
  const dir = path.join(root, "data", "probundle-packs");
  const server = express().use(packRouter(() => ({ config: {}, root, userWorkspaces: tmp() }), () => dir)).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  try {
    const url = `http://127.0.0.1:${server.address().port}/pack`;
    const got = await (await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-refrain-pack" }, body: await zip(good) })).json();
    assert.deepEqual(got.skills, [{ skill: "talk-slides", examples: 1 }]);
    assert.equal(got.macros.missing, null);
    if (process.platform === "darwin") assert.deepEqual(got.fonts.missing, ["No Such Font Here"]);
  } finally {
    server.close();
  }
  assert.deepEqual(await missingMacros([], { config: {}, root }), []);
});

test("a font name that looks like an osascript option is only ever a name", { skip: process.platform !== "darwin" }, async () => {
  const names = ["-e", "function run() { return JSON.stringify(['INJECTED']); }"];
  assert.deepEqual(await missingFonts(names), names);
});
