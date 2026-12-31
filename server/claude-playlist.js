/**
 * A playlist file (.proplaylist) as the MCP screen's Item menu lists it, and a presentation's groups
 * and arrangements for the overview. Pure: the caller reads the file and passes the package in.
 */

const rgb = (c) => (c ? [c.red ?? 0, c.green ?? 0, c.blue ?? 0] : null);
export const entryKey = (name) => String(name ?? "").toLowerCase().replace(/\.pro$/, "");

/**
 * The playlist's index is a PlaylistDocument in the exports seen from ProPresenter 21, and a bare
 * Playlist in what propresenter-bundle expects, so both are read.
 */
function rootNode(lib, data) {
  const { root } = lib.loadSchema();
  const read = (type) => {
    const T = root.lookupType(type);
    return T.toObject(T.decode(data), { longs: String, enums: Number, defaults: false });
  };
  try {
    const node = read("rv.data.PlaylistDocument").root_node;
    if (node?.playlists || node?.items) return node;
  } catch { /* the other shape */ }
  return read("rv.data.Playlist");
}

const leaves = (node, out = []) => {
  if (node.playlists) for (const n of node.playlists.playlists ?? []) leaves(n, out);
  else out.push(node);
  return out;
};

function itemOf(it) {
  const kind = it.header ? "header" : it.presentation ? "presentation" : it.placeholder ? "placeholder" : it.cue ? "cue" : "other";
  const p = it.presentation;
  const where = p?.document_path?.local?.path ?? p?.document_path?.absolute_string ?? "";
  let file = where.split("/").pop();
  if (!p?.document_path?.local?.path) { try { file = decodeURIComponent(file); } catch { /* kept as written */ } }
  return {
    kind,
    name: it.name ?? "",
    color: rgb(it.header?.color),
    entry: p ? file : null,
    arrangement: p?.arrangement?.string ?? null,
    arrangementName: p?.arrangement_name ?? "",
  };
}

/** Every playlist in the file, each with its items in order. */
export function playlistsOf(lib, data) {
  return leaves(rootNode(lib, data)).map((n) => ({ name: n.name ?? "", items: (n.items?.items ?? []).map(itemOf) }));
}

/**
 * A presentation's groups in file order, and its arrangements as lists of those groups. A slide in no
 * group is listed under "No group", last, where the file order puts it.
 */
export function structureOf(doc) {
  const cues = new Set((doc.cues ?? []).map((c) => c.uuid?.string));
  const grouped = new Set();
  const groups = (doc.cue_groups ?? []).map((g) => {
    const slides = (g.cue_identifiers ?? []).map((i) => i.string).filter((i) => cues.has(i));
    for (const i of slides) grouped.add(i);
    return { id: g.group?.uuid?.string ?? "", name: g.group?.name ?? "", color: rgb(g.group?.color), slides };
  });
  const loose = [...cues].filter((i) => !grouped.has(i));
  if (loose.length) groups.push({ id: "", name: "No group", color: null, slides: loose });
  const arrangements = (doc.arrangements ?? []).map((a) => ({ id: a.uuid?.string ?? "", name: a.name ?? "", groups: (a.group_identifiers ?? []).map((i) => i.string) }));
  return { groups, arrangements, selected: doc.selected_arrangement?.string ?? null };
}
