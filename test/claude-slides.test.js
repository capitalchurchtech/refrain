import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createSlideRenderer, sceneKey } from "../server/slide-render.js";
import { claudeSlidesRouter } from "../server/claude-slides.js";
import { baselineName } from "../server/drafts.js";

const lib = await import("propresenter-bundle").catch(() => null);
const skip = lib ? false : "propresenter-bundle is not installed";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "refrain-slides-"));

const fakeRun = (drawn) => async (_tool, jobs) => jobs.map((j) => {
  drawn.push(j);
  fs.writeFileSync(j.out, "jpg");
  return { out: j.out, ok: true, overflow: [], missingFonts: [], missingMedia: [] };
});

test("an unchanged slide is drawn once; a changed one is drawn again", async () => {
  const drawn = [];
  const helper = path.join(tmp(), "tool");
  fs.writeFileSync(helper, "x");
  const r = createSlideRenderer({ dir: tmp(), helper: () => helper, run: fakeRun(drawn) });
  const scene = (w) => ({ width: w, height: 1080, layers: [] });
  await r.draw([scene(1), scene(1), scene(2)]);
  await r.draw([scene(1)]);
  assert.equal(drawn.length, 2);
  assert.notEqual(sceneKey(scene(1), 0.5), sceneKey(scene(1), 1));
  assert.equal(await createSlideRenderer({ dir: tmp(), helper: () => null }).draw([scene(1)]), null);
});

test("the screen lists a working copy, marks what changed since it was made, and serves the pictures", { skip }, async () => {
  const root = tmp();
  const id = "11111111-2222-4333-8444-555555555555";
  const dir = path.join(root, "data", "probundle-staging", "copies", id);
  fs.mkdirSync(dir, { recursive: true });
  const uid = (n) => ({ string: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` });
  const { Presentation } = lib.loadSchema();
  const pro = (labels) => Buffer.from(Presentation.encode(Presentation.fromObject({
    name: "Demo",
    cues: labels.map((text, i) => ({ uuid: uid(i + 1), actions: [{ uuid: uid(i + 20), label: { text }, type: 11, slide: { presentation: { base_slide: { elements: [] } } } }] })),
  })).finish());
  fs.writeFileSync(path.join(dir, "Demo.pro"), pro(["One", "Two, changed", "Three"]));
  fs.writeFileSync(path.join(dir, baselineName("Demo.pro")), pro(["One", "Two"]));
  fs.writeFileSync(path.join(dir, "copy.json"), JSON.stringify({ file: "Demo.pro", made: "2026-01-01T00:00:00Z" }));

  const helper = path.join(root, "tool");
  fs.writeFileSync(helper, "x");
  const renderer = createSlideRenderer({ dir: path.join(root, "data", "probundle-staging", "slides"), helper: () => helper, run: fakeRun([]) });
  let busy = null;
  const app = express().use(claudeSlidesRouter({ appRoot: root, userWorkspaces: tmp(), helper: () => helper, renderer, busyReason: () => busy }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  const at = `http://127.0.0.1:${server.address().port}`;
  try {
    const { drafts } = await (await fetch(`${at}/drafts`)).json();
    assert.deepEqual(drafts.map((d) => [d.id, d.name, "file" in d]), [[`copy:${id}`, "Demo", false]]);
    const deck = await (await fetch(`${at}/deck?id=copy:${id}`)).json();
    assert.deepEqual(deck.slides.map((s) => [s.label, s.changed, s.added]), [["One", false, false], ["Two, changed", true, false], ["Three", true, true]]);
    assert.equal(await (await fetch(at + deck.slides[0].image.replace("/api/claude", ""))).text(), "jpg");
    assert.equal((await fetch(`${at}/image/..%2Fcopy`)).status, 404);
    assert.equal((await fetch(`${at}/deck?id=copy:../../etc`)).status, 404);
    busy = "Something is on the screens.";
    assert.equal((await fetch(`${at}/deck?id=copy:${id}`)).status, 409);
  } finally {
    server.close();
  }
});
