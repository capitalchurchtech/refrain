/**
 * Whether a presentation survives being read and written again, field for field.
 *
 * ProPresenter saves fields the community schema doesn't name. The package carries each through as raw
 * bytes, and this proves it for the file in hand instead of trusting it: the original and the
 * re-written bytes are compared as protobuf fields (which fields, how many, what bytes), so a file
 * that would lose anything is never changed. Only what protobuf itself treats as the same is ignored:
 * field order between different fields, packed against unpacked numbers, and a default value left out.
 */
const isMessage = (t) => Boolean(t && typeof t === "object" && "fieldsById" in t);
const empty = (v) => v === "0" || v === "";

/** Enough of the protobuf wire format to walk it. */
function reader(buf) {
  let pos = 0;
  const take = (n) => {
    if (pos + n > buf.length) throw new Error("The file ends early.");
    pos += n;
    return buf.subarray(pos - n, pos);
  };
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const [byte] = take(1);
      value |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) return value;
    }
    throw new Error("A number runs too long.");
  };
  return {
    done: () => pos >= buf.length,
    varint,
    bytes: () => take(Number(varint())),
    /** A four or eight byte value, as its little-endian number. */
    fixed: (n) => BigInt(`0x${Buffer.from(take(n)).reverse().toString("hex")}`),
  };
}

function fields(type, buf) {
  const r = reader(buf);
  const out = [];
  while (!r.done()) {
    const tag = Number(r.varint()), number = Math.floor(tag / 8), wire = tag & 7;
    const f = type.fieldsById[number];
    const repeated = Boolean(f?.repeated || f?.map);
    // A member of a oneof is meaningful even at its default.
    const keep = repeated || Boolean(f?.partOf);
    let values;
    if (wire === 2) {
      const bytes = r.bytes();
      if (f && !f.map && isMessage(f.resolvedType)) values = [fields(f.resolvedType, bytes)];
      else if (f?.repeated && !["string", "bytes"].includes(f.type)) {
        // Packed numbers: one value each, as if written one per tag.
        const p = reader(bytes);
        const size = ["float", "fixed32", "sfixed32"].includes(f.type) ? 4 : ["double", "fixed64", "sfixed64"].includes(f.type) ? 8 : 0;
        values = [];
        while (!p.done()) values.push((size ? p.fixed(size) : p.varint()).toString());
      } else values = [Buffer.from(bytes).toString("base64")];
    } else if (wire === 0) values = [r.varint().toString()];
    else if (wire === 1) values = [r.fixed(8).toString()];
    else if (wire === 5) values = [r.fixed(4).toString()];
    else throw new Error(`Unreadable wire type ${wire}.`);
    for (const value of values) if (keep || !empty(value)) out.push([number, value]);
  }
  // Stable: repeats of one field keep their order, which is meaningful.
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * @param {any} lib the propresenter-bundle package
 * @param {Uint8Array} pro
 */
export function survivesRewrite(lib, pro) {
  try {
    const bytes = Buffer.from(pro);
    const { doc, schema } = lib.decodePresentation(bytes);
    const again = lib.encodePresentation(schema, doc);
    return JSON.stringify(fields(schema.Presentation, bytes)) === JSON.stringify(fields(schema.Presentation, again));
  } catch {
    return false;
  }
}
