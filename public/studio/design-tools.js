"use strict";

// Studio design tools: seamless pattern tiles (SVG), typography layouts (canvas),
// and print-file rendering. Exposed as window.StudioTools.

(function () {
  // 1 pattern unit = 5 print pixels. Yoycol print canvases are treated as 300 DPI,
  // so 60 units = 300 px = 1 inch at 100% pattern scale.
  const PATTERN_UNIT_PX = 5;
  const BASE_DPI = 300;

  const FONTS = {
    "Playfair Display": { weights: [500, 700], category: "Serif" },
    "Cormorant Garamond": { weights: [500, 600], category: "Serif" },
    "Bodoni Moda": { weights: [500, 700], category: "Serif" },
    "DM Serif Display": { weights: [400], category: "Serif" },
    "Cinzel": { weights: [500, 700], category: "Classical caps" },
    "Libre Baskerville": { weights: [400, 700], category: "Serif" },
    "Raleway": { weights: [500, 700], category: "Sans" },
    "Montserrat": { weights: [500, 700, 800], category: "Sans" },
    "Josefin Sans": { weights: [500, 700], category: "Sans" },
    "Oswald": { weights: [500, 700], category: "Condensed" },
    "Bebas Neue": { weights: [400], category: "Condensed" },
    "Archivo Black": { weights: [400], category: "Bold sans" },
    "Graduate": { weights: [400], category: "Collegiate" },
    "Alfa Slab One": { weights: [400], category: "Slab" }
  };

  const PALETTES = {
    "Navy & cream": ["#1B3F66", "#FBF8F3"],
    "Coastal": ["#1B3F66", "#D6E6F5", "#FBF8F3"],
    "Preppy pink": ["#E0097A", "#F7C6DE", "#FFFFFF"],
    "Hunter & tan": ["#24452F", "#D9C7A3", "#FBF8F3"],
    "Burgundy & oat": ["#6E1E2B", "#E8DCC8", "#FBF8F3"],
    "Black & ivory": ["#111111", "#F5F0E6"]
  };

  const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const color = (value, fallback) => (/^#[0-9a-f]{3,8}$/i.test(String(value || "")) ? value : fallback);
  const num = (value, min, max, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };

  // ---------- Seamless pattern tiles (pure SVG geometry) ----------
  const PATTERNS = {
    pinstripe: {
      label: "Pinstripe",
      defaults: { background: "#1B3F66", line: "#FBF8F3", lineWidth: 2, spacing: 48, direction: "vertical", doubleLine: false },
      fields: [["background", "color", "Background"], ["line", "color", "Stripe"], ["lineWidth", "range", "Stripe width", 0.5, 12, 0.5], ["spacing", "range", "Spacing", 8, 160, 1], ["direction", "select", "Direction", ["vertical", "horizontal", "diagonal"]], ["doubleLine", "checkbox", "Double stripe"]],
      tile(p) {
        const s = num(p.spacing, 8, 400, 48);
        const w = num(p.lineWidth, 0.25, s / 2, 2);
        const bg = color(p.background, "#1B3F66");
        const fg = color(p.line, "#FBF8F3");
        const gap = w * 1.6;
        if (p.direction === "diagonal") {
          const path = (offset) => `M${offset} ${s} L${s + offset} 0 M${offset - s} ${s} L${offset} 0 M${offset + s} ${s} L${offset + 2 * s} 0`;
          const lines = p.doubleLine ? [path(-gap / 2), path(gap / 2)] : [path(0)];
          return { width: s, height: s, svg: `<rect width="${s}" height="${s}" fill="${bg}"/>${lines.map((d) => `<path d="${d}" stroke="${fg}" stroke-width="${w}" stroke-linecap="square"/>`).join("")}` };
        }
        const positions = p.doubleLine ? [s / 2 - gap / 2 - w / 2, s / 2 + gap / 2 - w / 2] : [s / 2 - w / 2];
        const bars = positions.map((pos) => p.direction === "horizontal"
          ? `<rect x="0" y="${pos}" width="${s}" height="${w}" fill="${fg}"/>`
          : `<rect x="${pos}" y="0" width="${w}" height="${s}" fill="${fg}"/>`).join("");
        return { width: s, height: s, svg: `<rect width="${s}" height="${s}" fill="${bg}"/>${bars}` };
      }
    },
    stripes: {
      label: "Cabana stripes",
      defaults: { colorA: "#1B3F66", colorB: "#FBF8F3", colorC: "", widthA: 30, widthB: 30, widthC: 0, direction: "vertical" },
      fields: [["colorA", "color", "Color 1"], ["widthA", "range", "Width 1", 2, 160, 1], ["colorB", "color", "Color 2"], ["widthB", "range", "Width 2", 2, 160, 1], ["colorC", "color", "Accent (optional)"], ["widthC", "range", "Accent width", 0, 80, 1], ["direction", "select", "Direction", ["vertical", "horizontal"]]],
      tile(p) {
        const bands = [[color(p.colorA, "#1B3F66"), num(p.widthA, 1, 400, 30)], [color(p.colorB, "#FBF8F3"), num(p.widthB, 1, 400, 30)]];
        if (p.colorC && num(p.widthC, 0, 400, 0) > 0) bands.push([color(p.colorC, "#E0097A"), num(p.widthC, 0, 400, 0)], [color(p.colorB, "#FBF8F3"), num(p.widthB, 1, 400, 30)]);
        const total = bands.reduce((sum, [, w]) => sum + w, 0);
        let at = 0;
        const rects = bands.map(([c, w]) => {
          const r = p.direction === "horizontal" ? `<rect x="0" y="${at}" width="${total}" height="${w}" fill="${c}"/>` : `<rect x="${at}" y="0" width="${w}" height="${total}" fill="${c}"/>`;
          at += w;
          return r;
        }).join("");
        return { width: total, height: total, svg: rects };
      }
    },
    gingham: {
      label: "Gingham",
      defaults: { background: "#FBF8F3", color: "#1B3F66", size: 24, intensity: 0.45 },
      fields: [["background", "color", "Background"], ["color", "color", "Check color"], ["size", "range", "Check size", 4, 120, 1], ["intensity", "range", "Intensity", 0.15, 0.8, 0.05]],
      tile(p) {
        const s = num(p.size, 2, 400, 24);
        const c = color(p.color, "#1B3F66");
        const o = num(p.intensity, 0.05, 1, 0.45);
        return { width: 2 * s, height: 2 * s, svg: `<rect width="${2 * s}" height="${2 * s}" fill="${color(p.background, "#FBF8F3")}"/><rect x="0" y="0" width="${s}" height="${2 * s}" fill="${c}" fill-opacity="${o}"/><rect x="0" y="0" width="${2 * s}" height="${s}" fill="${c}" fill-opacity="${o}"/>` };
      }
    },
    tartan: {
      label: "Tartan plaid",
      defaults: { background: "#1B3F66", band1: "#24452F", band1Width: 36, band2: "#FBF8F3", band2Width: 4, band3: "#E0097A", band3Width: 2, gap: 18, opacity: 0.6 },
      fields: [["background", "color", "Ground"], ["band1", "color", "Wide band"], ["band1Width", "range", "Wide width", 4, 120, 1], ["band2", "color", "Fine line"], ["band2Width", "range", "Fine width", 1, 20, 0.5], ["band3", "color", "Accent line"], ["band3Width", "range", "Accent width", 0, 12, 0.5], ["gap", "range", "Spacing", 4, 80, 1], ["opacity", "range", "Weave depth", 0.3, 0.9, 0.05]],
      tile(p) {
        const half = [[color(p.band1, "#24452F"), num(p.band1Width, 1, 300, 36)], [null, num(p.gap, 1, 300, 18)], [color(p.band2, "#FBF8F3"), num(p.band2Width, 0.5, 60, 4)], [null, num(p.gap, 1, 300, 18) / 2], [color(p.band3, "#E0097A"), num(p.band3Width, 0, 60, 2)], [null, num(p.gap, 1, 300, 18)]];
        const sett = [...half, ...half.slice().reverse()];
        const size = sett.reduce((sum, [, w]) => sum + w, 0);
        const o = num(p.opacity, 0.1, 1, 0.6);
        let at = 0;
        const shapes = [];
        for (const [c, w] of sett) {
          if (c && w > 0) shapes.push(`<rect x="${at}" y="0" width="${w}" height="${size}" fill="${c}" fill-opacity="${o}"/><rect x="0" y="${at}" width="${size}" height="${w}" fill="${c}" fill-opacity="${o}"/>`);
          at += w;
        }
        return { width: size, height: size, svg: `<rect width="${size}" height="${size}" fill="${color(p.background, "#1B3F66")}"/>${shapes.join("")}` };
      }
    },
    polka: {
      label: "Polka dot",
      defaults: { background: "#FBF8F3", dot: "#E0097A", radius: 7, spacing: 40, layout: "half-drop" },
      fields: [["background", "color", "Background"], ["dot", "color", "Dot"], ["radius", "range", "Dot size", 1, 40, 0.5], ["spacing", "range", "Spacing", 6, 160, 1], ["layout", "select", "Layout", ["half-drop", "grid"]]],
      tile(p) {
        const s = num(p.spacing, 4, 400, 40);
        const r = num(p.radius, 0.5, s / 2.2, 7);
        const d = color(p.dot, "#E0097A");
        const centers = p.layout === "grid" ? [[s / 2, s / 2]] : [[s / 2, s / 2], [0, 0], [s, 0], [0, s], [s, s]];
        return { width: s, height: s, svg: `<rect width="${s}" height="${s}" fill="${color(p.background, "#FBF8F3")}"/>${centers.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${d}"/>`).join("")}` };
      }
    },
    checkerboard: {
      label: "Checkerboard",
      defaults: { colorA: "#1B3F66", colorB: "#FBF8F3", size: 30 },
      fields: [["colorA", "color", "Color 1"], ["colorB", "color", "Color 2"], ["size", "range", "Square size", 4, 160, 1]],
      tile(p) {
        const s = num(p.size, 2, 400, 30);
        const a = color(p.colorA, "#1B3F66");
        return { width: 2 * s, height: 2 * s, svg: `<rect width="${2 * s}" height="${2 * s}" fill="${color(p.colorB, "#FBF8F3")}"/><rect width="${s}" height="${s}" fill="${a}"/><rect x="${s}" y="${s}" width="${s}" height="${s}" fill="${a}"/>` };
      }
    },
    chevron: {
      label: "Chevron",
      defaults: { background: "#FBF8F3", line: "#1B3F66", width: 60, height: 30, thickness: 8 },
      fields: [["background", "color", "Background"], ["line", "color", "Chevron"], ["width", "range", "Width", 10, 200, 1], ["height", "range", "Height", 6, 120, 1], ["thickness", "range", "Thickness", 1, 40, 0.5]],
      tile(p) {
        const w = num(p.width, 4, 600, 60);
        const h = num(p.height, 4, 400, 30);
        const t = num(p.thickness, 0.5, h * 0.9, 8);
        const amp = Math.max(1, (h - t) / 2);
        const y1 = h / 2 + amp / 2;
        const y0 = h / 2 - amp / 2;
        return { width: w, height: h, svg: `<rect width="${w}" height="${h}" fill="${color(p.background, "#FBF8F3")}"/><path d="M${-w / 2} ${y0} L0 ${y1} L${w / 2} ${y0} L${w} ${y1} L${1.5 * w} ${y0}" fill="none" stroke="${color(p.line, "#1B3F66")}" stroke-width="${t}" stroke-linejoin="miter"/>` };
      }
    },
    argyle: {
      label: "Argyle",
      defaults: { background: "#FBF8F3", diamond: "#D6E6F5", line: "#1B3F66", width: 60, height: 90 },
      fields: [["background", "color", "Background"], ["diamond", "color", "Diamond"], ["line", "color", "Overcheck"], ["width", "range", "Width", 16, 200, 1], ["height", "range", "Height", 16, 300, 1]],
      tile(p) {
        const w = num(p.width, 4, 600, 60);
        const h = num(p.height, 4, 800, 90);
        const stroke = Math.max(0.8, w / 50);
        return { width: w, height: h, svg: `<rect width="${w}" height="${h}" fill="${color(p.background, "#FBF8F3")}"/><polygon points="${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}" fill="${color(p.diamond, "#D6E6F5")}"/><path d="M0 0 L${w} ${h} M${w} 0 L0 ${h}" stroke="${color(p.line, "#1B3F66")}" stroke-width="${stroke}" stroke-dasharray="${w / 12} ${w / 18}"/>` };
      }
    }
  };

  function patternSvg(type, params) {
    const generator = PATTERNS[type];
    if (!generator) throw new Error("Unknown pattern type.");
    const tile = generator.tile({ ...generator.defaults, ...params });
    const width = +tile.width.toFixed(4);
    const height = +tile.height.toFixed(4);
    return {
      width,
      height,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" shape-rendering="geometricPrecision"><defs><clipPath id="t"><rect width="${width}" height="${height}"/></clipPath></defs><g clip-path="url(#t)">${tile.svg}</g></svg>`
    };
  }

  // ---------- Images & canvases ----------
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      if (/^https?:/i.test(src) && !src.startsWith(location.origin)) img.crossOrigin = "anonymous";
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Couldn't load that image."));
      img.src = src;
    });
  }

  // data: URLs (not blob:) so the Studio's Content-Security-Policy (img-src 'self' https: data:) allows them.
  function svgImage(svg) {
    return loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  }

  function makeCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    return canvas;
  }

  function canvasToBlob(canvas, type = "image/png", quality = 0.92) {
    return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("This browser couldn't create the image (it may be too large)."))), type, quality));
  }

  function hasTransparency(source) {
    const sample = makeCanvas(Math.min(256, source.width || source.naturalWidth), Math.min(256, source.height || source.naturalHeight));
    const ctx = sample.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, sample.width, sample.height);
    const data = ctx.getImageData(0, 0, sample.width, sample.height).data;
    for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return true;
    return false;
  }

  // Draws a tile image as a repeating fill covering (0,0,width,height).
  // `phaseX/Y` keep the pattern aligned to the product canvas so neighbouring panels match.
  async function tileCanvasFor(design, tilePx) {
    if (design.spec?.patternType && PATTERNS[design.spec.patternType]) {
      const { svg, width, height } = patternSvg(design.spec.patternType, design.spec.params || {});
      const image = await svgImage(svg);
      const scale = tilePx / width;
      const canvas = makeCanvas(width * scale, height * scale);
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas;
    }
    if (design.spec?.patternType === "motif") {
      const motif = await loadImage(design.spec.motifUrl);
      return renderMotifTile(motif, { ...design.spec.params, tilePx });
    }
    const image = await loadImage(design.image_url);
    const canvas = makeCanvas(tilePx, tilePx * (image.naturalHeight / image.naturalWidth));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function patternTileUnits(design) {
    if (design.spec?.patternType && PATTERNS[design.spec.patternType]) return patternSvg(design.spec.patternType, design.spec.params || {}).width;
    if (design.spec?.patternType === "motif") return motifLayout(design.spec.params || {}).width;
    return 120;
  }

  async function fillPattern(ctx, design, { width, height, scale = 1, rotation = 0, phaseX = 0, phaseY = 0, pxPerUnit = PATTERN_UNIT_PX }) {
    const tilePx = Math.max(2, Math.round(patternTileUnits(design) * pxPerUnit * scale));
    const tile = await tileCanvasFor(design, tilePx);
    const pattern = ctx.createPattern(tile, "repeat");
    ctx.save();
    ctx.fillStyle = pattern;
    const matrix = new DOMMatrix().translateSelf(-phaseX, -phaseY).rotateSelf(rotation);
    pattern.setTransform(matrix);
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // ---------- Repeat artwork (a transparent motif from the library, repeated seamlessly) ----------
  // Units are pattern units (60 = 1 in at 100%). `spacing` is the distance between neighbouring motifs,
  // `motifSize` the motif's longest side. Straight: a plain grid. Staggered: every other row shifted
  // half a step (brick). Half-drop: every other column dropped half a step.
  const MOTIF_LAYOUTS = { grid: "Straight", brick: "Staggered (brick)", "half-drop": "Half-drop" };
  const MOTIF_DEFAULTS = { layout: "half-drop", spacing: 150, motifSize: 90, rotation: 0, alternate: false, background: "#FBF8F3", transparent: false };
  function motifLayout(params = {}) {
    const s = num(params.spacing, 12, 1200, MOTIF_DEFAULTS.spacing);
    const layout = MOTIF_LAYOUTS[params.layout] ? params.layout : MOTIF_DEFAULTS.layout;
    // Points as fractions of the tile, with the rotation direction for "alternate" (second motif mirrored).
    if (layout === "grid") return { layout, width: s, height: s, points: [[0.5, 0.5, 1]] };
    if (layout === "brick") return { layout, width: s, height: 2 * s, points: [[0.5, 0.25, 1], [0, 0.75, -1]] };
    return { layout, width: 2 * s, height: s, points: [[0.25, 0.5, 1], [0.75, 0, -1]] };
  }

  // Repeats a transparent motif on a transparent or colored background. `tilePx` is the tile width in
  // pixels; the tile height follows the layout. Motifs that cross an edge are drawn with their wrapped
  // copies, so the tile repeats with no seams or gaps.
  function renderMotifTile(motif, params = {}) {
    const p = { ...MOTIF_DEFAULTS, ...params };
    const { width, height, points } = motifLayout(p);
    const tilePx = Math.max(2, Number(p.tilePx) || width);
    const scale = tilePx / width;
    const canvas = makeCanvas(tilePx, height * scale);
    const ctx = canvas.getContext("2d");
    // Older specs used an empty background for "transparent".
    if (!p.transparent && p.background) {
      ctx.fillStyle = color(p.background, "#FBF8F3");
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    const W = canvas.width;
    const H = canvas.height;
    const long = num(p.motifSize, 2, 2400, MOTIF_DEFAULTS.motifSize) * scale;
    const mw = motif.naturalWidth || motif.width;
    const mh = motif.naturalHeight || motif.height;
    const fitScale = long / Math.max(mw, mh);
    const rotation = (num(p.rotation, -360, 360, 0) * Math.PI) / 180;
    ctx.imageSmoothingQuality = "high";
    // Enough wrapped copies for a motif up to twice the tile, at any rotation.
    const reach = Math.ceil((long * 0.75) / Math.min(W, H)) + 1;
    for (const [fx, fy, sign] of points) {
      for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) {
        const x = fx * W + i * W;
        const y = fy * H + j * H;
        if (x + long < 0 || x - long > W || y + long < 0 || y - long > H) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(p.alternate ? rotation * sign : rotation);
        ctx.drawImage(motif, (-mw * fitScale) / 2, (-mh * fitScale) / 2, mw * fitScale, mh * fitScale);
        ctx.restore();
      }
    }
    return canvas;
  }

  // ---------- Typography (canvas, transparent) ----------
  const TYPE_LAYOUTS = {
    editorial: { label: "Editorial stack", defaults: { top: "EST. 2026", title: "Coastal", subtitle: "SOCIAL CLUB", titleFont: "Playfair Display", subFont: "Raleway", color: "#1B3F66", accent: "#E0097A", rules: true } },
    varsity: { label: "Collegiate arc", defaults: { arc: "ICONIC", title: "Varsity", bottom: "SINCE 2026", titleFont: "Graduate", subFont: "Oswald", color: "#1B3F66", accent: "#E0097A" } },
    monogram: { label: "Monogram", defaults: { initials: "JMD", frame: "circle", titleFont: "Cinzel", color: "#1B3F66", accent: "#C9A96E" } },
    badge: { label: "Club badge", defaults: { ringTop: "MADE TO BE REMEMBERED", ringBottom: "EST. 2026", title: "Iconic", titleFont: "DM Serif Display", subFont: "Montserrat", color: "#1B3F66", accent: "#E0097A" } },
    minimal: { label: "Minimal line", defaults: { title: "GOOD THINGS TAKE TIME", titleFont: "Montserrat", color: "#1E2A36", accent: "#E0097A", underline: true } }
  };

  async function ensureFonts(spec) {
    const families = [spec.titleFont, spec.subFont].filter(Boolean);
    await Promise.all(families.flatMap((family) => (FONTS[family]?.weights || [400]).map((weight) => document.fonts.load(`${weight} 64px "${family}"`).catch(() => null))));
  }

  const fontStack = (family, weight, size) => `${weight} ${size}px "${family}", Georgia, serif`;
  function pickWeight(family, preferred) {
    const weights = FONTS[family]?.weights || [400];
    return weights.includes(preferred) ? preferred : weights[weights.length - 1];
  }

  function drawArcText(ctx, text, { cx, cy, radius, size, family, weight, color: fill, top = true, tracking = 0.12 }) {
    ctx.save();
    ctx.font = fontStack(family, weight, size);
    ctx.fillStyle = fill;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    const chars = [...String(text)];
    const widths = chars.map((char) => ctx.measureText(char).width + size * tracking);
    const total = widths.reduce((a, b) => a + b, 0);
    let angle = (top ? -Math.PI / 2 : Math.PI / 2) - (top ? 1 : -1) * (total / radius) / 2;
    for (const [index, char] of chars.entries()) {
      const step = widths[index] / radius;
      const a = angle + (top ? 1 : -1) * step / 2;
      ctx.save();
      ctx.translate(cx + radius * Math.cos(a), cy + radius * Math.sin(a));
      ctx.rotate(a + (top ? Math.PI / 2 : -Math.PI / 2));
      ctx.fillText(char, 0, 0);
      ctx.restore();
      angle += (top ? 1 : -1) * step;
    }
    ctx.restore();
  }

  function fitFont(ctx, text, family, weight, maxWidth, maxSize, tracking = 0) {
    let size = maxSize;
    for (let i = 0; i < 30; i++) {
      ctx.font = fontStack(family, weight, size);
      ctx.letterSpacing = `${size * tracking}px`;
      if (ctx.measureText(text).width <= maxWidth) break;
      size *= 0.92;
    }
    return size;
  }

  async function renderTypography(rawSpec, { size = 3600 } = {}) {
    const layout = TYPE_LAYOUTS[rawSpec.layout] ? rawSpec.layout : "editorial";
    const spec = { ...TYPE_LAYOUTS[layout].defaults, ...rawSpec, layout };
    await ensureFonts(spec);
    const canvas = makeCanvas(size, size);
    const ctx = canvas.getContext("2d");
    const c = size / 2;
    const ink = color(spec.color, "#1B3F66");
    const accent = color(spec.accent, "#E0097A");
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";

    if (layout === "editorial") {
      const titleWeight = pickWeight(spec.titleFont, 500);
      const subWeight = pickWeight(spec.subFont, 700);
      const titleSize = fitFont(ctx, spec.title, spec.titleFont, titleWeight, size * 0.86, size * 0.3);
      ctx.font = fontStack(spec.titleFont, titleWeight, titleSize);
      ctx.letterSpacing = "0px";
      ctx.fillStyle = ink;
      ctx.fillText(spec.title, c, c + titleSize * 0.3);
      if (spec.top) {
        const s = fitFont(ctx, spec.top, spec.subFont, subWeight, size * 0.5, size * 0.045, 0.32);
        ctx.font = fontStack(spec.subFont, subWeight, s);
        ctx.letterSpacing = `${s * 0.32}px`;
        ctx.fillStyle = accent;
        ctx.fillText(spec.top, c + (s * 0.32) / 2, c - titleSize * 0.62);
      }
      if (spec.subtitle) {
        const s = fitFont(ctx, spec.subtitle, spec.subFont, subWeight, size * 0.7, size * 0.07, 0.28);
        ctx.font = fontStack(spec.subFont, subWeight, s);
        ctx.letterSpacing = `${s * 0.28}px`;
        ctx.fillStyle = ink;
        const y = c + titleSize * 0.3 + s * 2.1;
        ctx.fillText(spec.subtitle, c + (s * 0.28) / 2, y);
        if (spec.rules) {
          const w = ctx.measureText(spec.subtitle).width;
          ctx.fillStyle = accent;
          const ruleW = size * 0.08;
          ctx.fillRect(c - w / 2 - ruleW - s * 0.6, y - s * 0.38, ruleW, Math.max(2, s * 0.06));
          ctx.fillRect(c + w / 2 + s * 0.6, y - s * 0.38, ruleW, Math.max(2, s * 0.06));
        }
      }
    } else if (layout === "varsity") {
      const titleWeight = pickWeight(spec.titleFont, 700);
      const subWeight = pickWeight(spec.subFont, 700);
      drawArcText(ctx, String(spec.arc).toUpperCase(), { cx: c, cy: c + size * 0.18, radius: size * 0.36, size: size * 0.11, family: spec.titleFont, weight: titleWeight, color: ink, top: true, tracking: 0.08 });
      const titleSize = fitFont(ctx, spec.title, spec.titleFont, titleWeight, size * 0.8, size * 0.2);
      ctx.font = fontStack(spec.titleFont, titleWeight, titleSize);
      ctx.letterSpacing = "0px";
      ctx.fillStyle = accent;
      ctx.fillText(spec.title, c, c + size * 0.1);
      if (spec.bottom) {
        const s = fitFont(ctx, spec.bottom, spec.subFont, subWeight, size * 0.6, size * 0.06, 0.3);
        ctx.font = fontStack(spec.subFont, subWeight, s);
        ctx.letterSpacing = `${s * 0.3}px`;
        ctx.fillStyle = ink;
        ctx.fillText(String(spec.bottom).toUpperCase(), c + (s * 0.3) / 2, c + size * 0.1 + s * 2.2);
      }
    } else if (layout === "monogram") {
      const letters = [...String(spec.initials || "").toUpperCase().replace(/[^A-Z0-9]/g, "")].slice(0, 3);
      const weight = pickWeight(spec.titleFont, 500);
      ctx.fillStyle = ink;
      ctx.strokeStyle = accent;
      ctx.lineWidth = size * 0.012;
      if (spec.frame === "circle") {
        ctx.beginPath(); ctx.arc(c, c, size * 0.42, 0, Math.PI * 2); ctx.stroke();
        ctx.lineWidth = size * 0.004; ctx.beginPath(); ctx.arc(c, c, size * 0.39, 0, Math.PI * 2); ctx.stroke();
      } else if (spec.frame === "diamond") {
        ctx.beginPath(); ctx.moveTo(c, c - size * 0.44); ctx.lineTo(c + size * 0.44, c); ctx.lineTo(c, c + size * 0.44); ctx.lineTo(c - size * 0.44, c); ctx.closePath(); ctx.stroke();
      }
      if (letters.length === 3) {
        const big = size * 0.36;
        const small = size * 0.22;
        ctx.font = fontStack(spec.titleFont, weight, big);
        const mid = ctx.measureText(letters[1]).width;
        ctx.fillText(letters[1], c, c + big * 0.35);
        ctx.font = fontStack(spec.titleFont, weight, small);
        ctx.fillText(letters[0], c - mid / 2 - small * 0.55, c + small * 0.35);
        ctx.fillText(letters[2], c + mid / 2 + small * 0.55, c + small * 0.35);
      } else {
        const s = fitFont(ctx, letters.join(""), spec.titleFont, weight, size * 0.6, size * 0.42);
        ctx.font = fontStack(spec.titleFont, weight, s);
        ctx.fillText(letters.join(""), c, c + s * 0.35);
      }
    } else if (layout === "badge") {
      const subWeight = pickWeight(spec.subFont, 700);
      const titleWeight = pickWeight(spec.titleFont, 400);
      ctx.strokeStyle = ink;
      ctx.lineWidth = size * 0.012;
      ctx.beginPath(); ctx.arc(c, c, size * 0.46, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = size * 0.005;
      ctx.beginPath(); ctx.arc(c, c, size * 0.3, 0, Math.PI * 2); ctx.stroke();
      drawArcText(ctx, String(spec.ringTop).toUpperCase(), { cx: c, cy: c, radius: size * 0.38, size: size * 0.055, family: spec.subFont, weight: subWeight, color: ink, top: true, tracking: 0.25 });
      drawArcText(ctx, String(spec.ringBottom).toUpperCase(), { cx: c, cy: c, radius: size * 0.38, size: size * 0.055, family: spec.subFont, weight: subWeight, color: ink, top: false, tracking: 0.25 });
      const star = (x, y, r) => {
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4 - Math.PI / 2;
          const rr = i % 2 ? r * 0.32 : r;
          ctx.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
        }
        ctx.closePath(); ctx.fill();
      };
      ctx.fillStyle = accent;
      star(c - size * 0.38, c, size * 0.025);
      star(c + size * 0.38, c, size * 0.025);
      const titleSize = fitFont(ctx, spec.title, spec.titleFont, titleWeight, size * 0.5, size * 0.15);
      ctx.font = fontStack(spec.titleFont, titleWeight, titleSize);
      ctx.letterSpacing = "0px";
      ctx.fillStyle = ink;
      ctx.fillText(spec.title, c, c + titleSize * 0.33);
    } else {
      const weight = pickWeight(spec.titleFont, 700);
      const text = String(spec.title).toUpperCase();
      const s = fitFont(ctx, text, spec.titleFont, weight, size * 0.92, size * 0.09, 0.3);
      ctx.font = fontStack(spec.titleFont, weight, s);
      ctx.letterSpacing = `${s * 0.3}px`;
      ctx.fillStyle = ink;
      ctx.fillText(text, c + (s * 0.3) / 2, c + s * 0.35);
      if (spec.underline) {
        ctx.fillStyle = accent;
        ctx.fillRect(c - size * 0.06, c + s * 1.1, size * 0.12, Math.max(3, s * 0.08));
      }
    }
    ctx.letterSpacing = "0px";
    return trimCanvas(canvas, size * 0.03);
  }

  function trimCanvas(canvas, padding = 0) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y += 2) {
      const row = y * width * 4;
      for (let x = 0; x < width; x += 2) {
        if (data[row + x * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return canvas;
    const pad = Math.round(padding);
    const out = makeCanvas(maxX - minX + 2 + pad * 2, maxY - minY + 2 + pad * 2);
    out.getContext("2d").drawImage(canvas, minX - pad, minY - pad, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  }

  // ---------- Hashes (duplicate detection) ----------
  // SHA-256 of the exact file bytes: identical uploads are stored once.
  async function sha256Hex(blob) {
    const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  // 64-bit difference hash: near-identical images (resized, re-saved) have hashes a few bits apart.
  function visualHash(image) {
    const canvas = makeCanvas(9, 8);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 9, 8);
    ctx.drawImage(image, 0, 0, 9, 8);
    const data = ctx.getImageData(0, 0, 9, 8).data;
    const gray = (x, y) => { const i = (y * 9 + x) * 4; return data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114; };
    let bits = "";
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += gray(x, y) > gray(x + 1, y) ? "1" : "0";
    let hex = "";
    for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    return hex;
  }

  // ---------- Placement math ----------
  // Placement zones come from the Product Placement Library (product.placementProfiles, served by the API):
  // { x, y, maxWidth, maxHeight } in print-area pixels, with status "verified" or "unverified".
  function profileFor(product, area) {
    return (product?.placementProfiles || []).find((p) => p.placement === area?.placement) || null;
  }
  function zoneFor(product, area) {
    return profileFor(product, area)?.zone || null;
  }
  function isWrapArea(area) {
    return /surface|wrap/i.test(String(area?.placement || ""));
  }

  // Fit artwork inside a print area (contain, centered, 90% of the area), or inside the
  // placement zone from the library when one is given.
  function autoPlace(image, area, fill = 0.9, zone = null) {
    const iw = image.naturalWidth || image.width;
    const ih = image.naturalHeight || image.height;
    if (zone && zone.maxWidth > 0 && zone.maxHeight > 0) {
      return { x: zone.x, y: zone.y, scale: +Math.min(zone.maxWidth / iw, zone.maxHeight / ih).toFixed(5), rotation: 0 };
    }
    const scale = Math.min((area.printAreaWidth * fill) / iw, (area.printAreaHeight * fill) / ih);
    return { x: area.printAreaWidth / 2, y: area.printAreaHeight / 2, scale: +scale.toFixed(5), rotation: 0 };
  }

  // Print pixels are treated as 300 DPI; artwork scaled above 100% loses resolution.
  function estimateDpi(scale) {
    if (!Number.isFinite(scale) || scale <= 0) return null;
    return Math.round(BASE_DPI / scale);
  }

  function dpiRating(dpi) {
    if (dpi === null || dpi === undefined) return { level: "unknown", label: "Unknown" };
    if (dpi >= 250) return { level: "good", label: "Print-ready" };
    if (dpi >= 150) return { level: "fair", label: "Acceptable" };
    return { level: "poor", label: "Too low: may print blurry" };
  }

  // Renders one print-area layer image (exact print-area size).
  async function renderPrintFile({ area, mode, design, image, transform, pattern, phase = { x: 0, y: 0 } }) {
    const canvas = makeCanvas(area.printAreaWidth, area.printAreaHeight);
    const ctx = canvas.getContext("2d");
    if (mode === "pattern") {
      await fillPattern(ctx, design, {
        width: canvas.width, height: canvas.height, scale: pattern.scale, rotation: pattern.rotation,
        phaseX: phase.x - (pattern.offsetX || 0), phaseY: phase.y - (pattern.offsetY || 0)
      });
    } else if (mode === "artwork" && image) {
      const iw = image.naturalWidth || image.width;
      const ih = image.naturalHeight || image.height;
      ctx.save();
      ctx.translate(transform.x, transform.y);
      ctx.rotate((transform.rotation * Math.PI) / 180);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, (-iw * transform.scale) / 2, (-ih * transform.scale) / 2, iw * transform.scale, ih * transform.scale);
      ctx.restore();
    }
    return canvas;
  }

  window.StudioTools = {
    PATTERN_UNIT_PX, BASE_DPI, FONTS, PALETTES, PATTERNS, TYPE_LAYOUTS,
    patternSvg, svgImage, loadImage, makeCanvas, canvasToBlob, hasTransparency,
    fillPattern, renderMotifTile, motifLayout, MOTIF_LAYOUTS, MOTIF_DEFAULTS, renderTypography, trimCanvas,
    autoPlace, profileFor, zoneFor, isWrapArea, visualHash, sha256Hex, estimateDpi, dpiRating, renderPrintFile, esc
  };
})();
