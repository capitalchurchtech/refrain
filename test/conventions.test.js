import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { conventionsRouter, loadConventions, parseConventions, saveConventions, removeConventions, MAX_BYTES } from "../server/conventions.js";
import { twinsOf } from "../server/claude-twins.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "refrain-conv-"));
const made = {
  format: "refrain-conventions",
  version: 1,
  source: "Example Builder",
  rules: ["Sentence case."],
  extra: "ignored",
  types: [{ key: "sermon", later: 1, groups: [
    { name: "Wide Talk", look: "fs", section: "talk" }, { name: "Wide After", look: "fs", section: "after" },
    { name: "Low Talk", look: "t", section: "talk" }, { name: "Low After", look: "t", section: "after" },
  ] }],
};

test("only the known keys are read, and a wrong or oversized paste says why", () => {
  const data = parseConventions(JSON.stringify(made));
  assert.ok(!("extra" in data) && !("later" in data.types[0]));
  assert.deepEqual([data.source, data.rules, data.types[0].groups.length], ["Example Builder", ["Sentence case."], 4]);
  assert.throws(() => parseConventions("{"), /JSON/);
  assert.throws(() => parseConventions("{}"), /format/);
  assert.throws(() => parseConventions(JSON.stringify({ ...made, version: 2 })), /version/);
  assert.throws(() => parseConventions("x".repeat(MAX_BYTES + 1)), /too big/);
});

test("saving keeps the one before, a bad paste changes nothing, and removing sets it aside", async () => {
  const dir = tmp();
  assert.deepEqual(await loadConventions(dir), { data: null, stamp: "" });
  await saveConventions(dir, JSON.stringify(made));
  await assert.rejects(saveConventions(dir, "nonsense"));
  await saveConventions(dir, JSON.stringify({ ...made, source: "Second" }));
  assert.equal((await loadConventions(dir)).data.source, "Second");
  assert.match(fs.readFileSync(path.join(dir, "conventions.previous.json"), "utf8"), /Example Builder/);
  await removeConventions(dir);
  assert.equal((await loadConventions(dir)).data, null);
  assert.ok(fs.existsSync(path.join(dir, "conventions.removed.json")));
});

test("the route takes its own content type, past the app's JSON limit", async () => {
  const dir = tmp();
  const server = express().use(express.json()).use(conventionsRouter(() => dir)).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  const url = `http://127.0.0.1:${server.address().port}/conventions`;
  const post = (body, type = "application/x-refrain-conventions") => fetch(url, { method: "POST", headers: { "Content-Type": type }, body });
  try {
    const big = JSON.stringify({ ...made, rules: Array(120).fill("r".repeat(1500)) });
    assert.equal((await (await post(big)).json()).loaded.rules, 120);
    assert.equal((await post(big, "text/plain")).status, 400);
    assert.equal((await (await fetch(url, { method: "DELETE" })).json()).loaded, null);
  } finally {
    server.close();
  }
});

test("conventions name the looks and keep each section to itself; otherwise the generic matching stands", () => {
  const groups = ["Wide Talk", "Wide After", "Low Talk", "Low After"].map((name, i) => ({ id: name, name, slides: [String(i + 1)] }));
  const slides = [1, 2, 3, 4].map((i) => ({ id: String(i), label: "Card", words: "" }));
  const structure = { groups, arrangements: [] };
  assert.deepEqual(twinsOf(structure, slides).lanes, []);
  const t = twinsOf(structure, slides, parseConventions(JSON.stringify(made)));
  assert.deepEqual(t.lanes, ["Full screen", "Lower thirds"]);
  assert.equal(t.of.get("1").twins[1], "3");
  assert.equal(t.of.get("2").twins[1], "4");
  const other = { types: [{ key: "x", groups: [{ name: "Nothing", look: "fs" }] }] };
  assert.deepEqual(twinsOf(structure, slides, other).lanes, []);
});
