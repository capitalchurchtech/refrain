import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { playlistsOf, structureOf } from "../server/claude-playlist.js";
import { createSlideRenderer } from "../server/slide-render.js";
import { claudeSlidesRouter } from "../server/claude-slides.js";

const lib = await import("propresenter-bundle").catch(() => null);
const skip = lib ? false : "propresenter-bundle is not installed";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "refrain-playlist-"));
const uid = (n) => ({ string: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` });
const encode = (type, value) => {
  const T = lib.loadSchema().root.lookupType(type);
  return Buffer.from(T.encode(T.fromObject(value)).finish());
};

const presentation = (name, id) => encode("rv.data.Presentation", {
  name,
  uuid: uid(id),
  cues: [1, 2, 3].map((i) => ({ uuid: uid(id + i), actions: [{ uuid: uid(id + 20 + i), type: 11, label: { text: `Slide ${i}` }, slide: { presentation: { base_slide: { elements: [] } } } }] })),
  cue_groups: [
    { group: { uuid: uid(id + 40), name: "Verse", color: { red: 1 } }, cue_identifiers: [uid(id + 1)] },
    { group: { uuid: uid(id + 41), name: "Chorus" }, cue_identifiers: [uid(id + 2)] },
  ],
  arrangements: [{ uuid: uid(id + 50), name: "Short", group_identifiers: [uid(id + 41), uid(id + 40), uid(id + 41)] }],
});

const node = {
  uuid: uid(1), name: "PLAYLIST",
  playlists: { playlists: [{ uuid: uid(2), name: "Sunday", items: { items: [
    { uuid: uid(3), name: "Worship", header: { color: { green: 1 } } },
    { uuid: uid(4), name: "Song", presentation: { document_path: { local: { root: 10, path: "Libraries/Songs/Song.pro" } }, arrangement: uid(150) } },
    { uuid: uid(5), name: "Talk", presentation: { document_path: { absolute_string: "file:///x/Libraries/My%20Talk.pro" } } },
    { uuid: uid(6), name: "Gone", presentation: { document_path: { local: { root: 10, path: "Libraries/Gone.pro" } } } },
  ] } }] },
};

test("a slide in no group is listed last, and arrangements name their groups in order", { skip }, () => {
  const { doc } = lib.decodePresentation(presentation("Song", 100));
  const s = structureOf(doc);
  assert.deepEqual(s.groups.map((g) => [g.name, g.slides.length]), [["Verse", 1], ["Chorus", 1], ["No group", 1]]);
  assert.deepEqual(s.arrangements.map((a) => [a.name, a.groups.length]), [["Short", 3]]);
});

test("both shapes of playlist index are read, headers and all", { skip }, () => {
  for (const data of [encode("rv.data.PlaylistDocument", { root_node: node }), encode("rv.data.Playlist", node)]) {
    const [list] = playlistsOf(lib, data);
    assert.equal(list.name, "Sunday");
    assert.deepEqual(list.items.map((i) => [i.kind, i.name, i.entry]), [["header", "Worship", null], ["presentation", "Song", "Song.pro"], ["presentation", "Talk", "My Talk.pro"], ["presentation", "Gone", "Gone.pro"]]);
    assert.deepEqual(list.items[0].color, [0, 1, 0]);
  }
});

test("a copy from a playlist lists it, marks the copy, and draws another item without copying it", { skip }, async () => {
  const root = tmp();
  const source = path.join(root, "Sunday.proplaylist");
  fs.writeFileSync(source, await lib.writeBundle([
    { name: "data", data: encode("rv.data.PlaylistDocument", { root_node: node }) },
    { name: "Song.pro", data: presentation("Song", 100) },
    { name: "My Talk.pro", data: presentation("Talk", 200) },
  ]));
  const id = "11111111-2222-4333-8444-555555555555";
  const dir = path.join(root, "data", "probundle-staging", "copies", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "Song.pro"), presentation("Song", 100));
  // No `inside` recorded, as copies made before it was: the document's own id says which item it is.
  fs.writeFileSync(path.join(dir, "copy.json"), JSON.stringify({ source, file: "Song.pro", made: "2026-01-01T00:00:00Z" }));

  const helper = path.join(root, "tool");
  fs.writeFileSync(helper, "x");
  const renderer = createSlideRenderer({ dir: path.join(root, "data", "probundle-staging", "slides"), helper: () => helper, run: async (_t, jobs) => jobs.map((j) => (fs.writeFileSync(j.out, "jpg"), { out: j.out, ok: true, overflow: [], missingFonts: [], missingMedia: [] })) });
  const app = express().use(claudeSlidesRouter({ appRoot: root, userWorkspaces: tmp(), helper: () => helper, renderer }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  const get = async (url) => (await fetch(`http://127.0.0.1:${server.address().port}${url}`)).json();
  try {
    const list = await get(`/playlist?id=copy:${id}`);
    assert.equal(list.name, "Sunday");
    assert.equal(list.current, 1);
    assert.deepEqual(list.items.map((i) => [i.name, i.available, i.draft]), [["Worship", false, null], ["Song", true, `copy:${id}`], ["Talk", true, null], ["Gone", false, null]]);
    assert.ok(!("entry" in list.items[1]) && !("source" in list));

    const own = await get(`/deck?id=copy:${id}`);
    assert.deepEqual([own.item, own.readOnly, own.order], [1, false, uid(150).string]);
    const other = await get(`/deck?id=copy:${id}&item=2`);
    assert.deepEqual([other.name, other.readOnly, other.order, other.slides.length], ["Talk", true, "", 3]);
    assert.ok((await get(`/deck?id=copy:${id}&item=3`)).error);

    fs.rmSync(source);
    const alone = await get(`/playlist?id=copy:${id}`);
    assert.equal(alone.items.length, 1);
    assert.match(alone.note, /can't be opened/);
  } finally {
    server.close();
  }
});
