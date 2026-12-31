// refrain-slides: draws ProPresenter slides with macOS's own text system, for the slide preview
// (server/slide-render.js). The words go through AppKit's RTF reader and NSLayoutManager, so line
// breaks, kerning, tabs, outlines and line heights are Cocoa's, not a browser's imitation of them.
//
// Reads one JSON job per line on stdin until it closes: { "out": "/path.jpg", "scale": 0.5,
// "slide": <scene from server/slide-scene.js> }. Writes each picture through a temp file and a
// rename, and prints one JSON line per job: {"out","ok","overflow":[box],"missingFonts":[name],
// "missingMedia":[name],"texts":[{id,name,lines}],"pictures":[{id,name,file,box,visible}]}, where
// lines and visible are in slide pixels, as drawn (server/typography.js reads them), or {"out","ok":false,"error"}.
//
// It reads only the files the scene names and writes only "out". No network. macOS only.
import AppKit
import AVFoundation
import CoreImage
import ImageIO
import UniformTypeIdentifiers

typealias Obj = [String: Any]

func num(_ v: Any?, _ d: CGFloat = 0) -> CGFloat { (v as? NSNumber).map { CGFloat($0.doubleValue) } ?? d }
func str(_ v: Any?) -> String? { v as? String }
func obj(_ v: Any?) -> Obj? { v as? Obj }
func rect(_ v: Any?) -> CGRect {
  let r = obj(v) ?? [:]
  return CGRect(x: num(r["x"]), y: num(r["y"]), width: num(r["w"]), height: num(r["h"]))
}
func color(_ v: Any?) -> NSColor? {
  guard let c = v as? [NSNumber], c.count == 4 else { return nil }
  return NSColor(srgbRed: CGFloat(c[0].doubleValue), green: CGFloat(c[1].doubleValue), blue: CGFloat(c[2].doubleValue), alpha: CGFloat(c[3].doubleValue))
}

struct Report {
  var overflow: [String] = []
  var missingFonts = Set<String>()
  var missingMedia = Set<String>()
  var texts: [Obj] = []
  var missingGlyphs: [Obj] = []
  var pictures: [Obj] = []
}

// MARK: - Pictures

var imageCache: [String: CGImage] = [:]
let ci = CIContext()

func firstFrame(_ generator: AVAssetImageGenerator) -> CGImage? {
  let done = DispatchSemaphore(value: 0)
  var frame: CGImage?
  generator.generateCGImagesAsynchronously(forTimes: [NSValue(time: .zero)]) { _, image, _, _, _ in
    frame = image
    done.signal()
  }
  _ = done.wait(timeout: .now() + 15)
  return frame
}

/** A picture, or a video's first frame, no larger than `limit` pixels on its long side. */
func load(_ path: String, video: Bool, limit: Int) -> CGImage? {
  let key = "\(path)\u{0}\(limit)"
  if let hit = imageCache[key] { return hit }
  var image: CGImage?
  if video {
    let generator = AVAssetImageGenerator(asset: AVURLAsset(url: URL(fileURLWithPath: path)))
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: limit, height: limit)
    image = firstFrame(generator)
  } else if let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) {
    image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: limit,
    ] as CFDictionary)
  }
  if let image {
    if imageCache.count > 24 { imageCache.removeAll() }
    imageCache[key] = image
  }
  return image
}

/** Draws `image` upright into `r` of a context whose y axis points down. */
func paint(_ ctx: CGContext, _ image: CGImage, in r: CGRect) {
  ctx.saveGState()
  ctx.translateBy(x: r.minX, y: r.maxY)
  ctx.scaleBy(x: 1, y: -1)
  ctx.draw(image, in: CGRect(x: 0, y: 0, width: r.width, height: r.height))
  ctx.restoreGState()
}

func missing(_ ctx: CGContext, _ name: String, in r: CGRect) {
  ctx.setFillColor(NSColor(srgbRed: 0.16, green: 0.13, blue: 0.2, alpha: 1).cgColor)
  ctx.fill(r)
  let style = NSMutableParagraphStyle()
  style.alignment = .center
  let text = NSAttributedString(string: "Missing: \(name)", attributes: [.font: NSFont.systemFont(ofSize: 28, weight: .semibold), .foregroundColor: NSColor(srgbRed: 0.8, green: 0.71, blue: 0.94, alpha: 1), .paragraphStyle: style])
  text.draw(in: CGRect(x: r.minX + 12, y: r.midY - 40, width: r.width - 24, height: 80))
}

/**
 * A picture placed as ProPresenter places it: cropped (insets in its own pixels), then 0 fit,
 * 1 fill, 2 stretch or 3 the file's own rectangle, all clipped to the box.
 */
@discardableResult
func picture(_ ctx: CGContext, _ p: Obj, in box: CGRect, scale: CGFloat, report: inout Report) -> CGRect? {
  let name = str(p["name"]) ?? "picture"
  let limit = Int(min(4096, max(box.width, box.height) * scale * 2))
  guard let path = str(p["path"]), let whole = load(path, video: (p["video"] as? Bool) == true, limit: max(limit, 64)) else {
    report.missingMedia.insert(name)
    missing(ctx, name, in: box)
    return nil
  }
  let naturalW = num(p["naturalWidth"]) > 0 ? num(p["naturalWidth"]) : CGFloat(whole.width)
  let naturalH = num(p["naturalHeight"]) > 0 ? num(p["naturalHeight"]) : CGFloat(whole.height)
  let crop = obj(p["crop"]) ?? [:]
  let l = num(crop["left"]), r = num(crop["right"]), t = num(crop["top"]), b = num(crop["bottom"])
  let cw = naturalW - l - r, ch = naturalH - t - b
  if cw <= 0 || ch <= 0 { return nil }
  let kx = CGFloat(whole.width) / naturalW, ky = CGFloat(whole.height) / naturalH
  let image = whole.cropping(to: CGRect(x: l * kx, y: t * ky, width: cw * kx, height: ch * ky)) ?? whole
  let mode = Int(num(p["scale"]))
  var target = box
  if mode == 3, let custom = obj(p["custom"]) {
    target = CGRect(x: box.minX + num(custom["x"]), y: box.minY + num(custom["y"]), width: num(custom["w"], box.width), height: num(custom["h"], box.height))
  } else if mode == 0 || mode == 1 {
    let k = mode == 0 ? min(box.width / cw, box.height / ch) : max(box.width / cw, box.height / ch)
    target = CGRect(x: box.midX - cw * k / 2, y: box.midY - ch * k / 2, width: cw * k, height: ch * k)
  }
  ctx.saveGState()
  ctx.clip(to: box)
  if (p["blur"] as? Bool) == true {
    let k = max(box.width / cw, box.height / ch) * 1.1
    let cover = CGRect(x: box.midX - cw * k / 2, y: box.midY - ch * k / 2, width: cw * k, height: ch * k)
    let soft = CIImage(cgImage: image)
    let radius = 40 * CGFloat(image.width) / cover.width
    if let out = ci.createCGImage(soft.clampedToExtent().applyingGaussianBlur(sigma: Double(radius)), from: soft.extent) {
      paint(ctx, out, in: cover)
    }
  }
  paint(ctx, image, in: target)
  ctx.restoreGState()
  // Where its picture can be seen: a small mark is often padded with clear pixels.
  if box.width > 400 || box.height > 400 { return nil }
  let part = opaquePart(image)
  let seen = CGRect(x: target.minX + part.minX * target.width, y: target.minY + part.minY * target.height, width: part.width * target.width, height: part.height * target.height).intersection(box)
  return seen.isNull ? nil : seen
}

/** The part of a picture that isn't clear, as fractions of it, from the top left. */
func opaquePart(_ image: CGImage) -> CGRect {
  let k = min(1, 600 / CGFloat(max(image.width, image.height)))
  let w = max(1, Int(CGFloat(image.width) * k)), h = max(1, Int(CGFloat(image.height) * k))
  var bytes = [UInt8](repeating: 0, count: w * h * 4)
  let all = CGRect(x: 0, y: 0, width: 1, height: 1)
  guard let space = CGColorSpace(name: CGColorSpace.sRGB),
        let ctx = CGContext(data: &bytes, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  else { return all }
  ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
  var minX = w, minY = h, maxX = -1, maxY = -1
  // The bitmap's first row is the top of the picture.
  for y in 0..<h {
    for x in 0..<w where bytes[(y * w + x) * 4 + 3] > 24 {
      minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
    }
  }
  if maxX < 0 { return all }
  return CGRect(x: CGFloat(minX) / CGFloat(w), y: CGFloat(minY) / CGFloat(h), width: CGFloat(maxX - minX + 1) / CGFloat(w), height: CGFloat(maxY - minY + 1) / CGFloat(h))
}

func boxed(_ r: CGRect) -> Obj { ["x": r.minX, "y": r.minY, "w": r.width, "h": r.height] }

/**
 * The characters a box's own font can't draw. Asked of the string before layout, which would swap a
 * font in without saying; ProPresenter may show something else again.
 */
func glyphless(_ text: NSAttributedString) -> [(String, String)] {
  var out: [(String, String)] = []
  text.enumerateAttribute(.font, in: NSRange(location: 0, length: text.length)) { value, range, _ in
    guard let font = value as? NSFont else { return }
    var missing = ""
    for c in (text.string as NSString).substring(with: range) where !c.isWhitespace && !c.isNewline {
      var units = Array(String(c).utf16)
      var glyphs = [CGGlyph](repeating: 0, count: units.count)
      if !CTFontGetGlyphsForCharacters(font as CTFont, &units, &glyphs, units.count) && !missing.contains(c) { missing.append(c) }
    }
    if !missing.isEmpty { out.append((font.fontName, missing)) }
  }
  return out
}

/** Each drawn line: its words, where its letters start and end, their cap height's top, and whether a typed break ends it. */
func drawnLines(_ laid: Laid, at origin: CGPoint) -> [Obj] {
  let s = laid.storage.string as NSString
  var out: [Obj] = []
  laid.manager.enumerateLineFragments(forGlyphRange: laid.glyphs) { fragment, usedRect, _, range, _ in
    let line = laid.manager.characterRange(forGlyphRange: range, actualGlyphRange: nil)
    if line.length == 0 { return }
    let whole = s.substring(with: line)
    let words = whole.trimmingCharacters(in: .whitespacesAndNewlines)
    let hard = whole.unicodeScalars.last.map { CharacterSet.newlines.contains($0) } ?? false
    if words.isEmpty { out.append(["text": "", "hard": hard]); return }
    let lead = (whole as NSString).rangeOfCharacter(from: CharacterSet.whitespacesAndNewlines.inverted).location
    let index = line.location + (lead == NSNotFound ? 0 : lead)
    let glyph = laid.manager.glyphIndexForCharacter(at: index)
    let at = laid.manager.location(forGlyphAt: glyph)
    var left = origin.x + fragment.minX + at.x
    var cap: CGFloat = 0
    if let font = laid.storage.attribute(.font, at: index, effectiveRange: nil) as? NSFont {
      var g = laid.manager.cgGlyph(at: glyph)
      var bounds = CGRect.zero
      CTFontGetBoundingRectsForGlyphs(font as CTFont, .horizontal, &g, &bounds, 1)
      left += bounds.minX
      cap = font.capHeight
    }
    let baseline = origin.y + fragment.minY + at.y
    out.append(["text": words, "hard": hard, "left": left, "top": baseline - cap, "baseline": baseline, "width": max(0, origin.x + usedRect.maxX - 5 - left), "size": cap])
  }
  return out
}

// MARK: - Words

/** The box's RTF as Cocoa reads it, with what the box adds to it. */
func words(_ text: Obj, report: inout Report) -> NSMutableAttributedString? {
  guard let data = str(text["rtf"]).flatMap({ Data(base64Encoded: $0) }),
        let read = try? NSAttributedString(data: data, options: [.documentType: NSAttributedString.DocumentType.rtf], documentAttributes: nil)
  else { return nil }
  let out = NSMutableAttributedString(attributedString: read)
  // Cocoa substitutes a font it can't find without saying so: ask for each by name.
  for name in (text["fonts"] as? [String]) ?? [] where !name.hasPrefix(".") && NSFont(name: name, size: 12) == nil {
    report.missingFonts.insert(name)
  }
  // Text tied to the slide's label shows the label, in the box's last style.
  if let label = str(text["label"]), out.length > 0 {
    let attrs = out.attributes(at: out.length - 1, effectiveRange: nil)
    out.setAttributedString(NSAttributedString(string: label, attributes: attrs))
  }
  if out.length == 0 { return nil }
  let all = NSRange(location: 0, length: out.length)

  // Capitals: the whole box, or ranges of it. From the end, so earlier offsets still hold.
  var ranges: [NSRange] = []
  if (text["caps"] as? Bool) == true { ranges = [all] }
  else {
    for r in (text["capsRanges"] as? [[NSNumber]]) ?? [] where r.count == 2 {
      let start = min(max(0, r[0].intValue), out.length), end = min(max(start, r[1].intValue), out.length)
      if end > start { ranges.append(NSRange(location: start, length: end - start)) }
    }
  }
  for range in ranges.sorted(by: { $0.location > $1.location }) {
    var runs: [NSRange] = []
    out.enumerateAttributes(in: range) { _, r, _ in runs.append(r) }
    for r in runs.reversed() { out.replaceCharacters(in: r, with: (out.string as NSString).substring(with: r).uppercased()) }
  }

  // White in the RTF is Cocoa's default: the box's own colour is what ProPresenter shows.
  if let base = color(text["color"]) {
    out.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: out.length)) { value, r, _ in
      let c = (value as? NSColor)?.usingColorSpace(.sRGB)
      if c == nil || (c!.redComponent > 0.995 && c!.greenComponent > 0.995 && c!.blueComponent > 0.995) {
        out.addAttribute(.foregroundColor, value: base, range: r)
      }
    }
  }

  // Line spacing: the RTF's own wins; a box whose RTF never sets it uses its paragraph style's.
  let multiple = num(text["lineMultiple"]), extra = num(text["lineSpacing"]), tab = num(text["tabInterval"], 84)
  let full = NSRange(location: 0, length: out.length)
  out.enumerateAttribute(.paragraphStyle, in: full) { value, r, _ in
    let style = ((value as? NSParagraphStyle) ?? NSParagraphStyle.default).mutableCopy() as! NSMutableParagraphStyle
    if (text["rtfSpacing"] as? Bool) != true && multiple > 0 { style.lineHeightMultiple = multiple }
    if extra != 0 { style.lineSpacing = extra }
    if tab > 0 { style.defaultTabInterval = tab }
    out.addAttribute(.paragraphStyle, value: style, range: r)
  }
  return out
}

func scaled(_ text: NSAttributedString, _ k: CGFloat) -> NSAttributedString {
  let out = NSMutableAttributedString(attributedString: text)
  out.enumerateAttribute(.font, in: NSRange(location: 0, length: out.length)) { value, r, _ in
    guard let font = value as? NSFont else { return }
    out.addAttribute(.font, value: NSFont(descriptor: font.fontDescriptor, size: font.pointSize * k) ?? font, range: r)
  }
  return out
}

struct Laid {
  let storage: NSTextStorage
  let manager: NSLayoutManager
  let container: NSTextContainer
  var height: CGFloat { manager.usedRect(for: container).height }
  var glyphs: NSRange { manager.glyphRange(for: container) }

  init(_ text: NSAttributedString, width: CGFloat) {
    storage = NSTextStorage(attributedString: text)
    manager = NSLayoutManager()
    container = NSTextContainer(size: CGSize(width: max(1, width), height: 1_000_000))
    container.lineFragmentPadding = 5
    manager.addTextContainer(container)
    storage.addLayoutManager(manager)
    manager.ensureLayout(for: container)
  }

  /** Whether any line begins in the middle of a word: a word too long for the box. */
  var breaksAWord: Bool {
    let s = storage.string as NSString
    var broken = false
    manager.enumerateLineFragments(forGlyphRange: glyphs) { _, _, _, range, _ in
      let start = self.manager.characterIndexForGlyph(at: range.location)
      if start > 0, let before = UnicodeScalar(s.character(at: start - 1)), let first = UnicodeScalar(s.character(at: start)) {
        if CharacterSet.alphanumerics.contains(before) && CharacterSet.alphanumerics.contains(first) { broken = true }
      }
    }
    return broken
  }
}

/** ProPresenter's scale to fit: 2 shrinks, 3 grows, 4 either. One factor for every size, found by halving. */
func fitted(_ text: NSAttributedString, mode: Int, width: CGFloat, height: CGFloat) -> Laid {
  let asIs = Laid(text, width: width)
  if mode != 2 && mode != 3 && mode != 4 { return asIs }
  func fits(_ l: Laid) -> Bool { l.height <= height + 0.5 && !l.breaksAWord }
  let fitsAsIs = fits(asIs)
  if (fitsAsIs && mode == 2) || (!fitsAsIs && mode == 3) { return asIs }
  var lo: CGFloat = fitsAsIs ? 1 : 0.02, hi: CGFloat = fitsAsIs ? 20 : 1
  for _ in 0..<18 {
    let mid = (lo + hi) / 2
    if fits(Laid(scaled(text, mid), width: width)) { lo = mid } else { hi = mid }
  }
  return Laid(scaled(text, lo), width: width)
}

/** The box's words, with the line mask's tags behind them. `box` is in slide pixels. */
func drawText(_ ctx: CGContext, _ text: Obj, box: CGRect, mask: Obj?, name: String, id: String, scale: CGFloat, report: inout Report) {
  guard let string = words(text, report: &report) else { return }
  let m = obj(text["margins"]) ?? [:]
  let inner = CGRect(x: box.minX + num(m["left"]), y: box.minY + num(m["top"]),
                     width: box.width - num(m["left"]) - num(m["right"]), height: box.height - num(m["top"]) - num(m["bottom"]))
  for (font, chars) in glyphless(string) { report.missingGlyphs.append(["id": id, "name": name, "font": font, "chars": chars]) }
  let laid = fitted(string, mode: Int(num(text["fit"])), width: inner.width, height: inner.height)
  let used = laid.height
  let grows = (text["grows"] as? Bool) == true
  let valign = Int(num(text["valign"]))
  let origin = CGPoint(x: inner.minX, y: inner.minY + (valign == 1 ? (inner.height - used) / 2 : valign == 2 ? inner.height - used : 0))

  // Cut off: letters that land outside the box itself (its margins may be overrun unseen), or a
  // word split down the middle. A box that grows with its words is never cut.
  // Measured by the lines, not the glyphs' bounding box: a tight line height or a script with marks
  // makes that box far taller than anything visible.
  // A line also holds empty space below its letters, so a few pixels past the box hide nothing.
  let room = box.insetBy(dx: 0, dy: -16)
  if !grows && (origin.y < room.minY || origin.y + used > room.maxY || laid.breaksAWord) { report.overflow.append(name) }
  report.texts.append(["id": id, "name": name, "lines": drawnLines(laid, at: origin)])

  if let mask, let fill = color(mask["color"]) {
    let style = Int(num(mask["style"])), w = num(mask["w"]), h = num(mask["h"]), dy = num(mask["dy"])
    var tags: [CGRect] = []
    let s = laid.storage.string as NSString
    laid.manager.enumerateLineFragments(forGlyphRange: laid.glyphs) { fragment, usedRect, _, range, _ in
      let line = laid.manager.characterRange(forGlyphRange: range, actualGlyphRange: nil)
      var chars = line
      while chars.length > 0, let last = UnicodeScalar(s.character(at: NSMaxRange(chars) - 1)), CharacterSet.whitespacesAndNewlines.contains(last) { chars.length -= 1 }
      if chars.length == 0 { return }
      // The words' own span: from the first letter to the first trailing space. The used
      // rectangle also holds the padding, and a returned line's can hold its trailing space.
      let left = fragment.minX + laid.manager.location(forGlyphAt: range.location).x
      var right = usedRect.maxX - 5
      if NSMaxRange(chars) < NSMaxRange(line) {
        let space = laid.manager.glyphIndexForCharacter(at: NSMaxRange(chars))
        let at = fragment.minX + laid.manager.location(forGlyphAt: space).x
        if at > left { right = min(right, at) }
      }
      let baseline = fragment.minY + laid.manager.location(forGlyphAt: range.location).y
      var ascent: CGFloat = 0, descent: CGFloat = 0
      laid.storage.enumerateAttribute(.font, in: chars) { value, _, _ in
        if let font = value as? NSFont { ascent = max(ascent, font.ascender); descent = max(descent, -font.descender) }
      }
      tags.append(CGRect(x: origin.x + left - w / 2, y: origin.y + baseline - ascent - h / 2 + dy, width: right - left + w, height: ascent + descent + h))
    }
    // 1: each line its own; 2: one block as wide as the widest line; 0: one block across the box.
    if style != 1, var block = tags.first {
      for tag in tags.dropFirst() { block = block.union(tag) }
      if style == 0 { block.origin.x = inner.minX + 5 - w / 2; block.size.width = inner.width - 10 + w }
      tags = [block]
    }
    ctx.saveGState()
    ctx.clip(to: box)
    ctx.setFillColor(fill.cgColor)
    for tag in tags { ctx.fill(tag) }
    ctx.restoreGState()
  }

  ctx.saveGState()
  // Words past the box's edges are cut, as ProPresenter cuts them.
  if !grows { ctx.clip(to: box) }
  if let shadow = obj(text["shadow"]) { setShadow(ctx, shadow, scale: scale) }
  laid.manager.drawBackground(forGlyphRange: laid.glyphs, at: origin)
  laid.manager.drawGlyphs(forGlyphRange: laid.glyphs, at: origin)
  ctx.restoreGState()
}

// MARK: - Boxes

/** A shadow as ProPresenter stores one: degrees (315 is down and right), offset, radius, colour. */
func setShadow(_ ctx: CGContext, _ s: Obj, scale: CGFloat) {
  let angle = num(s["angle"], 315) * .pi / 180, offset = num(s["offset"])
  // A shadow's offset is in the bitmap's own space, where y points up.
  ctx.setShadow(offset: CGSize(width: offset * cos(angle) * scale, height: offset * sin(angle) * scale),
                blur: num(s["radius"]) * scale, color: (color(s["color"]) ?? .black).cgColor)
}

func outline(_ shape: Obj, in r: CGRect) -> CGPath {
  let kind = str(shape["kind"]) ?? "rect"
  if kind == "ellipse" { return CGPath(ellipseIn: r, transform: nil) }
  if kind == "path", let points = shape["points"] as? [[[NSNumber]]], points.count > 2 {
    func at(_ p: [NSNumber]) -> CGPoint { CGPoint(x: r.minX + CGFloat(p[0].doubleValue) * r.width, y: r.minY + CGFloat(p[1].doubleValue) * r.height) }
    let path = CGMutablePath()
    path.move(to: at(points[0][0]))
    let closed = (shape["closed"] as? Bool) != false
    for i in 1...points.count {
      if i == points.count && !closed { break }
      let a = points[i - 1], c = points[i % points.count]
      path.addCurve(to: at(c[0]), control1: at(a[2]), control2: at(c[1]))
    }
    if closed { path.closeSubpath() }
    return path
  }
  return CGPath(rect: r, transform: nil)
}

/** A grey ramp that fades in from both ends over `f` pixels of `length`, for feathered fills. */
func ramp(_ length: Int, _ f: CGFloat, horizontal: Bool) -> CGImage? {
  let n = max(2, length)
  var bytes = [UInt8](repeating: 0, count: n)
  for i in 0..<n {
    let d = min(CGFloat(i), CGFloat(n - 1 - i))
    bytes[i] = UInt8(max(0, min(1, f > 0 ? d / f : 1)) * 255)
  }
  guard let provider = CGDataProvider(data: Data(bytes) as CFData) else { return nil }
  return CGImage(width: horizontal ? n : 1, height: horizontal ? 1 : n, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: horizontal ? n : 1,
                 space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGBitmapInfo(rawValue: 0), provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
}

func drawBox(_ ctx: CGContext, _ box: Obj, scale: CGFloat, report: inout Report) {
  let r = rect(box["rect"])
  let shape = obj(box["shape"]) ?? [:]
  let path = outline(shape, in: r)
  let custom = (str(shape["kind"]) ?? "rect") != "rect"
  ctx.saveGState()
  defer { ctx.restoreGState() }
  if num(box["rotation"]) != 0 {
    ctx.translateBy(x: r.midX, y: r.midY)
    ctx.rotate(by: num(box["rotation"]) * .pi / 180)
    ctx.translateBy(x: -r.midX, y: -r.midY)
  }
  let opacity = num(box["opacity"], 1)
  let shadow = obj(box["shadow"])
  let grouped = opacity < 1 || shadow != nil
  if grouped {
    ctx.setAlpha(opacity)
    if let shadow { setShadow(ctx, shadow, scale: scale) }
    ctx.beginTransparencyLayer(auxiliaryInfo: nil)
  }
  if custom { ctx.saveGState(); ctx.addPath(path); ctx.clip() }

  let mask = obj(box["mask"])
  if let p = obj(box["picture"]) {
    if let seen = picture(ctx, p, in: r, scale: scale, report: &report) {
      report.pictures.append(["id": str(box["id"]) ?? "", "name": str(box["name"]) ?? "", "file": str(p["name"]) ?? "", "box": boxed(r), "visible": boxed(seen)])
    }
  } else if let fill = color(box["fill"]), mask == nil {
    ctx.saveGState()
    let feather = num(box["feather"])
    if feather > 0 {
      let f = 2.2 * feather * min(r.width, r.height)
      if let h = ramp(Int(r.width), f, horizontal: true) { ctx.clip(to: r, mask: h) }
      if let v = ramp(Int(r.height), f, horizontal: false) { ctx.clip(to: r, mask: v) }
    }
    ctx.setFillColor(fill.cgColor)
    ctx.addPath(path)
    ctx.fillPath()
    ctx.restoreGState()
  }
  if let text = obj(box["text"]) { drawText(ctx, text, box: r, mask: mask, name: str(box["name"]) ?? "", id: str(box["id"]) ?? "", scale: scale, report: &report) }
  if custom { ctx.restoreGState() }

  if let stroke = obj(box["stroke"]), num(stroke["width"]) > 0, let c = color(stroke["color"]) {
    let w = num(stroke["width"])
    ctx.saveGState()
    ctx.setStrokeColor(c.cgColor)
    ctx.setLineWidth(w)
    if let dash = stroke["dash"] as? [NSNumber] { ctx.setLineDash(phase: 0, lengths: dash.map { CGFloat($0.doubleValue) * w }) }
    // Drawn inside the box.
    ctx.addPath(outline(shape, in: r.insetBy(dx: w / 2, dy: w / 2)))
    ctx.strokePath()
    ctx.restoreGState()
  }
  if grouped { ctx.endTransparencyLayer() }
}

// MARK: - Slides

func render(_ slide: Obj, scale: CGFloat) -> (CGImage?, Report) {
  var report = Report()
  let w = num(slide["width"], 1920), h = num(slide["height"], 1080)
  let pw = max(1, Int((w * scale).rounded())), ph = max(1, Int((h * scale).rounded()))
  guard pw <= 4096, ph <= 4096, let space = CGColorSpace(name: CGColorSpace.sRGB),
        let ctx = CGContext(data: nil, width: pw, height: ph, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { return (nil, report) }
  ctx.translateBy(x: 0, y: CGFloat(ph))
  ctx.scaleBy(x: scale, y: -scale)
  ctx.interpolationQuality = .high

  let all = CGRect(x: 0, y: 0, width: w, height: h)
  ctx.setFillColor(NSColor.black.cgColor)
  ctx.fill(all)
  // A see-through slide shows the checkerboard ProPresenter's own editor shows.
  if (slide["clear"] as? Bool) == true {
    for row in 0..<Int((h / 16).rounded(.up)) {
      for col in 0..<Int((w / 16).rounded(.up)) {
        ctx.setFillColor(NSColor(white: (row + col) % 2 == 0 ? 0.133 : 0.039, alpha: 1).cgColor)
        ctx.fill(CGRect(x: CGFloat(col) * 16, y: CGFloat(row) * 16, width: 16, height: 16))
      }
    }
  }

  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
  for layer in (slide["layers"] as? [Obj]) ?? [] {
    switch str(layer["type"]) {
    case "color":
      if let c = color(layer["color"]) { ctx.setFillColor(c.cgColor); ctx.fill(all) }
    case "picture":
      picture(ctx, layer, in: all, scale: scale, report: &report)
    case "box":
      drawBox(ctx, layer, scale: scale, report: &report)
    default:
      break
    }
  }
  NSGraphicsContext.restoreGraphicsState()
  return (ctx.makeImage(), report)
}

func say(_ line: Obj) {
  if let data = try? JSONSerialization.data(withJSONObject: line), let text = String(data: data, encoding: .utf8) { print(text) }
  fflush(stdout)
}

/** JPEG through a temp file and a rename, so a page never reads half a picture. */
func save(_ image: CGImage, to out: String) throws {
  let temp = out + ".tmp"
  guard let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: temp) as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
    throw NSError(domain: "refrain-slides", code: 1, userInfo: [NSLocalizedDescriptionKey: "can't write \(out)"])
  }
  CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
  if !CGImageDestinationFinalize(dest) || Darwin.rename(temp, out) != 0 {
    try? FileManager.default.removeItem(atPath: temp)
    throw NSError(domain: "refrain-slides", code: 2, userInfo: [NSLocalizedDescriptionKey: "can't write \(out)"])
  }
}

while let line = readLine() {
  autoreleasepool {
    guard let job = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? Obj, let out = str(job["out"]), let slide = obj(job["slide"]) else { return }
    let (image, report) = render(slide, scale: num(job["scale"], 0.5))
    do {
      guard let image else { throw NSError(domain: "refrain-slides", code: 3, userInfo: [NSLocalizedDescriptionKey: "no picture"]) }
      try save(image, to: out)
      say(["out": out, "ok": true, "overflow": report.overflow, "missingFonts": report.missingFonts.sorted(), "missingMedia": report.missingMedia.sorted(), "texts": report.texts, "pictures": report.pictures, "missingGlyphs": report.missingGlyphs])
    } catch {
      say(["out": out, "ok": false, "error": error.localizedDescription])
    }
  }
}
