// Iconic Studio — Mockup engine (window.StudioMockup).
// Draws mockups in the browser on canvas: free, private, and nothing is sent to an outside service.
// Mesh warping (perspective, curved surfaces, arcs), lighting and fold displacement taken from the product photo itself,
// masks, textures, decoration effects, product recoloring, background modes, quality checks, export, ZIP and PSD reading.
// Results are labeled overlay / enhanced / simulated and are never presented as photographs or as print files.
(() => {
  const T = window.StudioTools;
  const WORK_MAX = 2400;
  const cache = new Map();

  function load(url) {
    if (!url) return Promise.reject(new Error("Missing image."));
    if (cache.has(url)) return cache.get(url);
    const p = T.loadImage(url).catch((e) => { cache.delete(url); throw e; });
    cache.set(url, p);
    if (cache.size > 40) cache.delete(cache.keys().next().value);
    return p;
  }
  const canvas = (w, h) => T.makeCanvas(w, h);
  const ctx2d = (c) => c.getContext("2d", { willReadFrequently: true });
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const hexRgb = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ""); if (!m) return null; const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  // ---------- geometry ----------
  // Homography from the unit square to a quad (corners TL, TR, BR, BL).
  function homography(q) {
    const [p0, p1, p2, p3] = q;
    const sx = p0.x - p1.x + p2.x - p3.x;
    const sy = p0.y - p1.y + p2.y - p3.y;
    let a, b, c, d, e, f, g, h;
    if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) {
      a = p1.x - p0.x; b = p3.x - p0.x; c = p0.x; d = p1.y - p0.y; e = p3.y - p0.y; f = p0.y; g = 0; h = 0;
    } else {
      const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y;
      const det = dx1 * dy2 - dx2 * dy1 || 1e-9;
      g = (sx * dy2 - dx2 * sy) / det; h = (dx1 * sy - sx * dy1) / det;
      a = p1.x - p0.x + g * p1.x; b = p3.x - p0.x + h * p3.x; c = p0.x;
      d = p1.y - p0.y + g * p1.y; e = p3.y - p0.y + h * p3.y; f = p0.y;
    }
    return (u, v) => { const w = g * u + h * v + 1; return { x: (a * u + b * v + c) / w, y: (d * u + e * v + f) / w }; };
  }
  const side = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  function quadSize(q) { return { w: (side(q[0], q[1]) + side(q[3], q[2])) / 2, h: (side(q[0], q[3]) + side(q[1], q[2])) / 2 }; }

  // Maps art coordinates (s, t in 0..1) through fit, warp and the quad to output pixels. Returns null for hidden points.
  function makeMapper(layer, quadPx, artAspect) {
    const H = homography(quadPx);
    const { w: qw, h: qh } = quadSize(quadPx);
    const A = (layer.wrapAngle * Math.PI) / 180;
    const half = Math.min(A / 2, Math.PI / 2);
    // On a cylinder the unrolled surface is wider than its silhouette.
    const unrolled = layer.warp === "cylinder" ? qw * (A / 2) / Math.sin(half) : qw;
    const quadAspect = unrolled / Math.max(1, qh);
    let fw, fh;
    // "stretch": the art IS the whole print area (live previews pass the print area itself), so it fills the quad exactly.
    if (layer.fit === "stretch") { fw = 1; fh = 1; } else if (layer.fit === "cover" ? artAspect < quadAspect : artAspect > quadAspect || layer.fit === "width") { fw = 1; fh = quadAspect / artAspect; } else { fh = 1; fw = artAspect / quadAspect; }
    fw *= layer.scale; fh *= layer.scale;
    const u0 = (1 - fw) / 2 + layer.offsetX;
    const v0 = (layer.anchor === "top" ? 0 : (1 - fh) / 2) + layer.offsetY;
    const map = (s, t) => {
      let u = u0 + s * fw;
      let v = v0 + t * fh;
      let shade = 1;
      if (layer.warp === "cylinder") {
        const theta = (u - 0.5) * A;
        if (Math.abs(theta) > Math.PI / 2) return null;
        u = 0.5 + (0.5 * Math.sin(theta)) / Math.sin(half);
        v = v + layer.curvature * 0.09 * (Math.cos(theta) - Math.cos(half));
        shade = 1 - 0.35 * layer.curvature * (1 - Math.cos(theta));
      } else if (layer.warp === "arc") {
        v = v + layer.bend * (1 - (2 * u - 1) ** 2);
      }
      const p = H(u, v);
      p.shade = shade;
      return p;
    };
    return { map, fit: { u0, v0, fw, fh }, quadAspect, unrolledPx: unrolled };
  }

  // Draws an image through a mesh of small triangles (affine per triangle): perspective, curves and arcs.
  function meshDraw(ctx, img, mapper, n = 28) {
    const iw = img.width, ih = img.height;
    const grid = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) grid.push(mapper(i / n, j / n));
    const tri = (s0, d0, s1, d1, s2, d2) => {
      if (!d0 || !d1 || !d2) return;
      const [x0, y0] = s0, [x1, y1] = s1, [x2, y2] = s2;
      const den = x0 * (y2 - y1) - x1 * y2 + x2 * y1 + (x1 - x2) * y0;
      if (Math.abs(den) < 1e-9) return;
      const a = -(y0 * (d2.x - d1.x) - y1 * d2.x + y2 * d1.x + (y1 - y2) * d0.x) / den;
      const b = (y1 * d2.y + y0 * (d1.y - d2.y) - y2 * d1.y + (y2 - y1) * d0.y) / den;
      const c = (x0 * (d2.x - d1.x) - x1 * d2.x + x2 * d1.x + (x1 - x2) * d0.x) / den;
      const d = -(x1 * d2.y + x0 * (d1.y - d2.y) - x2 * d1.y + (x2 - x1) * d0.y) / den;
      const e = (x0 * (y2 * d1.x - y1 * d2.x) + y0 * (x1 * d2.x - x2 * d1.x) + (x2 * y1 - x1 * y2) * d0.x) / den;
      const f = (x0 * (y2 * d1.y - y1 * d2.y) + y0 * (x1 * d2.y - x2 * d1.y) + (x2 * y1 - x1 * y2) * d0.y) / den;
      // Clip slightly outside the triangle so neighbouring triangles don't leave hairline gaps.
      const cx = (d0.x + d1.x + d2.x) / 3, cy = (d0.y + d1.y + d2.y) / 3;
      const grow = (p) => { const dx = p.x - cx, dy = p.y - cy, l = Math.hypot(dx, dy) || 1; return [p.x + (dx / l) * 1.6, p.y + (dy / l) * 1.6]; };
      ctx.save();
      ctx.beginPath();
      const g0 = grow(d0), g1 = grow(d1), g2 = grow(d2);
      ctx.moveTo(g0[0], g0[1]); ctx.lineTo(g1[0], g1[1]); ctx.lineTo(g2[0], g2[1]); ctx.closePath();
      ctx.clip();
      ctx.transform(a, b, c, d, e, f);
      ctx.drawImage(img, 0, 0);
      ctx.restore();
    };
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const s0 = [(i / n) * iw, (j / n) * ih], s1 = [((i + 1) / n) * iw, (j / n) * ih], s2 = [((i + 1) / n) * iw, ((j + 1) / n) * ih], s3 = [(i / n) * iw, ((j + 1) / n) * ih];
        const k = j * (n + 1) + i;
        const d0 = grid[k], d1 = grid[k + 1], d2 = grid[k + n + 2], d3 = grid[k + n + 1];
        tri(s0, d0, s1, d1, s2, d2);
        tri(s0, d0, s2, d2, s3, d3);
      }
    }
    return grid.filter(Boolean);
  }

  // ---------- product mask & background ----------
  // Alpha of the product: the photo's own transparency, or a flood fill of the plain backdrop from the edges.
  function productMask(base, tolerance = 28) {
    const { width: W, height: H } = base;
    const data = ctx2d(base).getImageData(0, 0, W, H).data;
    const mask = new Uint8ClampedArray(W * H);
    let transparent = 0;
    for (let i = 0; i < W * H; i++) { mask[i] = data[i * 4 + 3]; if (data[i * 4 + 3] < 250) transparent++; }
    if (transparent > W * H * 0.02) return { mask, native: true, removed: transparent / (W * H) };
    mask.fill(255);
    const corners = [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1]].map(([x, y]) => { const i = (y * W + x) * 4; return [data[i], data[i + 1], data[i + 2]]; });
    const bg = corners.reduce((s, c) => [s[0] + c[0] / 4, s[1] + c[1] / 4, s[2] + c[2] / 4], [0, 0, 0]);
    // Edge-aware fill: a pixel is backdrop if it's near the backdrop color AND only a small step from the backdrop
    // pixel next to it, so the fill stops at the product's outline even when the product is a similar color.
    const tol = tolerance;
    const step = Math.max(6, tolerance * 0.45);
    const seen = new Uint8Array(W * H);
    const stack = [];
    for (let x = 0; x < W; x++) stack.push(x, (H - 1) * W + x);
    for (let y = 0; y < H; y++) stack.push(y * W, y * W + W - 1);
    let removed = 0;
    const near = (a, b) => { const i = a * 4, j = b * 4; return Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) + Math.abs(data[i + 2] - data[j + 2]) <= step * 1.7; };
    while (stack.length) {
      const p = stack.pop();
      if (seen[p]) continue;
      seen[p] = 1;
      const i = p * 4;
      if (Math.hypot(data[i] - bg[0], data[i + 1] - bg[1], data[i + 2] - bg[2]) > tol) continue;
      mask[p] = 0; removed++;
      const x = p % W;
      if (x > 0 && !seen[p - 1] && near(p, p - 1)) stack.push(p - 1);
      if (x < W - 1 && !seen[p + 1] && near(p, p + 1)) stack.push(p + 1);
      if (p >= W && !seen[p - W] && near(p, p - W)) stack.push(p - W);
      if (p < W * (H - 1) && !seen[p + W] && near(p, p + W)) stack.push(p + W);
    }
    // Soften the cut edge by one pixel.
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const p = y * W + x;
      if (mask[p] && (!mask[p - 1] || !mask[p + 1] || !mask[p - W] || !mask[p + W])) mask[p] = 140;
    }
    return { mask, native: false, removed: removed / (W * H), backdrop: bg };
  }

  // The product's outline, retrying with tighter tolerances when a light product sits on a light backdrop.
  function productOutline(base, tolerance = 28) {
    let last = null;
    for (const tol of [tolerance, 14, 7]) {
      const pm = productMask(base, tol);
      if (pm.native || (pm.removed > 0.03 && pm.removed < 0.9)) return pm;
      last = pm;
    }
    return last;
  }
  function maskCanvas(mask, W, H) {
    const c = canvas(W, H);
    const ctx = ctx2d(c);
    const img = ctx.createImageData(W, H);
    for (let i = 0; i < W * H; i++) { img.data[i * 4 + 3] = mask[i]; }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  // Recolors a light blank to the variant color: multiply keeps the folds and shading from the photo.
  function recolor(base, alpha, rgb, strength, regionMask) {
    const { width: W, height: H } = base;
    const ctx = ctx2d(base);
    const img = ctx.getImageData(0, 0, W, H);
    const d = img.data;
    for (let p = 0; p < W * H; p++) {
      const m = (regionMask ? regionMask[p] : alpha[p]) / 255;
      if (m <= 0) continue;
      const i = p * 4;
      const L = Math.min(1, lum(d[i], d[i + 1], d[i + 2]) / 235);
      const k = strength * m;
      for (let c = 0; c < 3; c++) d[i + c] = d[i + c] * (1 - k) + rgb[c] * L * k;
    }
    ctx.putImageData(img, 0, 0);
  }

  // ---------- decoration effects (applied to the flat artwork, before warping) ----------
  function getData(c) { return ctx2d(c).getImageData(0, 0, c.width, c.height); }
  function alphaOnly(src, color, alphaScale = 1) {
    const c = canvas(src.width, src.height);
    const ctx = ctx2d(c);
    ctx.drawImage(src, 0, 0);
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = color;
    ctx.globalAlpha = alphaScale;
    ctx.fillRect(0, 0, c.width, c.height);
    return c;
  }
  function shifted(src, dx, dy, color, blur = 0) {
    const c = canvas(src.width, src.height);
    const ctx = ctx2d(c);
    if (blur && "filter" in ctx) ctx.filter = `blur(${blur}px)`;
    ctx.drawImage(alphaOnly(src, color), dx, dy);
    return c;
  }
  // The part of a shape uncovered when it shifts: an inner edge (recessed or raised look).
  function innerEdge(src, dx, dy, color) {
    const c = canvas(src.width, src.height);
    const ctx = ctx2d(c);
    ctx.drawImage(alphaOnly(src, color), 0, 0);
    ctx.globalCompositeOperation = "destination-out";
    ctx.drawImage(alphaOnly(src, "#000"), dx, dy);
    return c;
  }
  function posterize(src, levels, alphaCut = 0) {
    const c = canvas(src.width, src.height);
    const ctx = ctx2d(c);
    ctx.drawImage(src, 0, 0);
    const img = getData(c);
    const d = img.data;
    const step = 255 / (levels - 1);
    for (let i = 0; i < d.length; i += 4) {
      for (let k = 0; k < 3; k++) d[i + k] = Math.round(d[i + k] / step) * step;
      if (alphaCut) d[i + 3] = d[i + 3] >= alphaCut ? 255 : 0;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }
  // Reduces artwork to its N most used colors (thread / ink / vinyl colors), keeping those colors as they are.
  function quantize(src, maxColors, alphaCut = 0) {
    const c = canvas(src.width, src.height);
    const ctx = ctx2d(c);
    ctx.drawImage(src, 0, 0);
    const img = getData(c);
    const d = img.data;
    const buckets = new Map();
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue;
      const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
      const b = buckets.get(k) || [0, 0, 0, 0];
      b[0] += d[i]; b[1] += d[i + 1]; b[2] += d[i + 2]; b[3]++;
      buckets.set(k, b);
    }
    const palette = [];
    for (const b of [...buckets.values()].sort((x, y) => y[3] - x[3])) {
      const col = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
      if (palette.every((p) => dist(p, col) > 40)) palette.push(col);
      if (palette.length >= maxColors) break;
    }
    if (!palette.length) return c;
    for (let i = 0; i < d.length; i += 4) {
      if (alphaCut) d[i + 3] = d[i + 3] >= alphaCut ? 255 : 0;
      if (!d[i + 3]) continue;
      const px = [d[i], d[i + 1], d[i + 2]];
      let best = palette[0], bd = Infinity;
      for (const p of palette) { const dd = dist(p, px); if (dd < bd) { bd = dd; best = p; } }
      d[i] = best[0]; d[i + 1] = best[1]; d[i + 2] = best[2];
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }
  function noise(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

  function effectLayers(art, effect, { surfaceLum = 0.5, unit = 1 } = {}) {
    const u = Math.max(1, unit);
    switch (effect) {
      case "embroidery": {
        // Thread colors, satin stitches whose direction alternates by color, a raised edge and a soft shadow.
        const flat = quantize(art, 8, 110);
        const ctx = ctx2d(flat);
        const img = ctx.getImageData(0, 0, flat.width, flat.height);
        const d = img.data;
        const W = flat.width;
        const period = 3.2 * u;
        const rand = noise(7);
        for (let p = 0; p < d.length / 4; p++) {
          const i = p * 4;
          if (!d[i + 3]) continue;
          const x = p % W, y = (p / W) | 0;
          const dir = ((d[i] + d[i + 1] * 3 + d[i + 2] * 7) >> 5) & 1 ? 1 : -1;
          const stripe = Math.sin(((x + dir * y) / period) * Math.PI * 2);
          const k = 0.8 + 0.2 * stripe + (rand() - 0.5) * 0.08;
          d[i] = clamp(d[i] * k + 10 * stripe, 0, 255); d[i + 1] = clamp(d[i + 1] * k + 10 * stripe, 0, 255); d[i + 2] = clamp(d[i + 2] * k + 10 * stripe, 0, 255);
        }
        ctx.putImageData(img, 0, 0);
        return {
          mode: "simulated",
          layers: [
            { canvas: shifted(flat, 1.5 * u, 2.5 * u, "#000", 2 * u), blend: "multiply", opacity: 0.45 },
            { canvas: flat, blend: "source-over", opacity: 1 },
            { canvas: innerEdge(flat, 1.2 * u, 1.2 * u, "#ffffff"), blend: "screen", opacity: 0.35 },
            { canvas: innerEdge(flat, -1.2 * u, -1.2 * u, "#000000"), blend: "multiply", opacity: 0.4 }
          ]
        };
      }
      case "rhinestones": {
        // The artwork redrawn as a grid of stones, each with a highlight and a dark rim.
        const src = getData(art);
        const W = art.width, H = art.height;
        const pitch = Math.max(6, Math.round(Math.max(W, H) / 46));
        const out = canvas(W, H);
        const ctx = ctx2d(out);
        const r = pitch * 0.43;
        let row = 0;
        for (let y = pitch / 2; y < H; y += pitch * 0.87, row++) {
          for (let x = pitch / 2 + (row % 2 ? pitch / 2 : 0); x < W; x += pitch) {
            const i = ((Math.min(H - 1, Math.round(y)) * W) + Math.min(W - 1, Math.round(x))) * 4;
            if (src.data[i + 3] < 128) continue;
            const c = [src.data[i], src.data[i + 1], src.data[i + 2]];
            const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r);
            g.addColorStop(0, "#ffffff");
            g.addColorStop(0.35, `rgb(${c.map((v) => clamp(v + 70, 0, 255)).join(",")})`);
            g.addColorStop(0.8, `rgb(${c.join(",")})`);
            g.addColorStop(1, `rgb(${c.map((v) => v * 0.45).join(",")})`);
            ctx.fillStyle = g;
            ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = "rgba(255,255,255,0.9)";
            ctx.beginPath(); ctx.arc(x - r * 0.3, y - r * 0.3, r * 0.16, 0, Math.PI * 2); ctx.fill();
          }
        }
        return { mode: "simulated", layers: [{ canvas: shifted(out, 1 * u, 1.5 * u, "#000", 1.5 * u), blend: "multiply", opacity: 0.4, lighting: false }, { canvas: out, blend: "source-over", opacity: 1, lighting: false }] };
      }
      case "engraving": {
        // No artwork colors: the shape is etched into the surface. Dark finishes reveal bright metal; light ones burn darker.
        const light = surfaceLum < 0.45;
        const etch = alphaOnly(posterize(art, 2, 100), light ? "#d6d7d3" : "#5a4636");
        const ctx = ctx2d(etch);
        const img = ctx.getImageData(0, 0, etch.width, etch.height);
        const rand = noise(11);
        const W = etch.width;
        let streak = 0;
        for (let p = 0; p < img.data.length / 4; p++) {
          if (p % W === 0) streak = (rand() - 0.5) * 22;
          const i = p * 4;
          if (!img.data[i + 3]) continue;
          const n = streak + (rand() - 0.5) * 14;
          img.data[i] = clamp(img.data[i] + n, 0, 255); img.data[i + 1] = clamp(img.data[i + 1] + n, 0, 255); img.data[i + 2] = clamp(img.data[i + 2] + n, 0, 255);
        }
        ctx.putImageData(img, 0, 0);
        return {
          mode: "simulated",
          layers: [
            { canvas: etch, blend: light ? "source-over" : "multiply", opacity: light ? 0.92 : 0.85 },
            // Recessed: shadow on the upper-left inner edge, light catching the lower-right edge.
            { canvas: innerEdge(etch, 1.4 * u, 1.4 * u, "#000"), blend: "multiply", opacity: 0.55, lighting: false },
            { canvas: innerEdge(etch, -1.2 * u, -1.2 * u, "#fff"), blend: "screen", opacity: light ? 0.25 : 0.4, lighting: false }
          ]
        };
      }
      case "ink": return { mode: "enhanced", layers: [{ canvas: quantize(art, 6, 90), blend: "source-over", opacity: 0.94, texture: 0.12 }] };
      case "vinyl": {
        const flat = quantize(art, 5, 128);
        const sheen = alphaOnly(flat, "#fff");
        const sctx = ctx2d(sheen);
        sctx.globalCompositeOperation = "source-in";
        const g = sctx.createLinearGradient(0, 0, sheen.width, sheen.height);
        g.addColorStop(0, "rgba(255,255,255,0.55)"); g.addColorStop(0.45, "rgba(255,255,255,0)"); g.addColorStop(1, "rgba(255,255,255,0.2)");
        sctx.fillStyle = g; sctx.fillRect(0, 0, sheen.width, sheen.height);
        return { mode: "enhanced", layers: [{ canvas: shifted(flat, 0.6 * u, 0.8 * u, "#000", 0.6 * u), blend: "multiply", opacity: 0.35 }, { canvas: flat, blend: "source-over", opacity: 1 }, { canvas: sheen, blend: "screen", opacity: 0.35, lighting: false }] };
      }
      case "gloss": {
        const sheen = alphaOnly(art, "#fff");
        const sctx = ctx2d(sheen);
        sctx.globalCompositeOperation = "source-in";
        const g = sctx.createLinearGradient(0, 0, sheen.width * 0.6, sheen.height);
        g.addColorStop(0, "rgba(255,255,255,0)"); g.addColorStop(0.42, "rgba(255,255,255,0.7)"); g.addColorStop(0.5, "rgba(255,255,255,0)");
        sctx.fillStyle = g; sctx.fillRect(0, 0, sheen.width, sheen.height);
        return { mode: "enhanced", layers: [{ canvas: art, blend: "source-over", opacity: 1 }, { canvas: sheen, blend: "screen", opacity: 0.45, lighting: false }] };
      }
      case "dye": return { mode: "enhanced", layers: [{ canvas: art, blend: "source-over", opacity: 0.9, texture: 0.22 }] };
      case "print": return { mode: "enhanced", layers: [{ canvas: art, blend: "source-over", opacity: 1 }] };
      default: return { mode: "overlay", layers: [{ canvas: art, blend: "source-over", opacity: 1, lighting: false }] };
    }
  }

  // ---------- lighting & displacement (from the photo itself) ----------
  function lumMap(src, W, H) {
    const c = canvas(W, H);
    const ctx = ctx2d(c);
    if ("filter" in ctx) ctx.filter = "blur(1.2px)";
    ctx.drawImage(src, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data;
    const L = new Float32Array(W * H);
    for (let p = 0; p < W * H; p++) L[p] = lum(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]);
    return L;
  }

  // Shades the warped artwork with the photo's folds and highlights, and nudges it along fold edges.
  function applyLighting(layerCanvas, L, W, H, box, { shadows, highlights, displacement, dispL, extraTexture = 0, alphaMask = null }) {
    const ctx = ctx2d(layerCanvas);
    const x0 = clamp(Math.floor(box.x0), 0, W - 1), y0 = clamp(Math.floor(box.y0), 0, H - 1);
    const x1 = clamp(Math.ceil(box.x1), 1, W), y1 = clamp(Math.ceil(box.y1), 1, H);
    const bw = x1 - x0, bh = y1 - y0;
    if (bw < 2 || bh < 2) return;
    const img = ctx.getImageData(x0, y0, bw, bh);
    const src = new Uint8ClampedArray(img.data);
    const d = img.data;
    // Median brightness under the artwork = "flat" fabric; darker is shadow, brighter is highlight.
    const hist = new Uint32Array(256);
    let n = 0;
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (src[(y * bw + x) * 4 + 3] > 40) { hist[Math.min(255, L[(y + y0) * W + x + x0] | 0)]++; n++; }
    if (!n) return;
    let acc = 0, median = 128;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= n / 2) { median = Math.max(20, i); break; } }
    const D = dispL || L;
    const rand = noise(3);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const gx = x + x0, gy = y + y0;
        const p = gy * W + gx;
        const i = (y * bw + x) * 4;
        let sx = x, sy = y;
        if (displacement > 0 && gx > 0 && gx < W - 1 && gy > 0 && gy < H - 1) {
          sx = clamp(Math.round(x + ((D[p + 1] - D[p - 1]) / 255) * displacement), 0, bw - 1);
          sy = clamp(Math.round(y + ((D[p + W] - D[p - W]) / 255) * displacement), 0, bh - 1);
        }
        const j = (sy * bw + sx) * 4;
        const a = src[j + 3];
        if (!a) { d[i + 3] = 0; continue; }
        const s = L[p] / median;
        let r = src[j], g = src[j + 1], b = src[j + 2];
        // Shadows 1.0 = the ink darkens exactly as much as the fabric does in the photo (above 1 exaggerates).
        if (s < 1) { const f = Math.max(0, 1 - shadows * (1 - s)); r *= f; g *= f; b *= f; } else { const hl = Math.min(1, highlights * (s - 1)); r += (255 - r) * hl; g += (255 - g) * hl; b += (255 - b) * hl; }
        if (extraTexture) { const t = 1 + (rand() - 0.5) * extraTexture * 0.5; r *= t; g *= t; b *= t; }
        d[i] = r; d[i + 1] = g; d[i + 2] = b;
        d[i + 3] = alphaMask ? (a * alphaMask[p]) / 255 : a;
      }
    }
    ctx.putImageData(img, x0, y0);
  }

  // ---------- artwork ----------
  async function artworkFor(design) {
    if (!design) return null;
    if (design.image_url) return load(design.image_url);
    if (design.svg_url) return load(design.svg_url);
    if (design.kind === "typography" && design.spec) return T.renderTypography(design.spec, { size: 2400 });
    throw new Error(`${design.code || "Design"} has no artwork image.`);
  }
  function rotated(img, deg, maxSide) {
    const k = Math.min(1, maxSide / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
    if (!deg) { const c = canvas(w, h); ctx2d(c).drawImage(img, 0, 0, w, h); return c; }
    const r = (deg * Math.PI) / 180;
    const cw = Math.ceil(Math.abs(w * Math.cos(r)) + Math.abs(h * Math.sin(r))), ch = Math.ceil(Math.abs(w * Math.sin(r)) + Math.abs(h * Math.cos(r)));
    const c = canvas(cw, ch);
    const ctx = ctx2d(c);
    ctx.translate(cw / 2, ch / 2); ctx.rotate(r); ctx.drawImage(img, -w / 2, -h / 2, w, h);
    return c;
  }
  // Does the artwork touch its own edges (a sign it was cropped)?
  function touchesEdge(img) {
    const c = canvas(Math.min(400, img.width), Math.min(400, img.height));
    const ctx = ctx2d(c);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const W = c.width, H = c.height;
    let opaqueEdge = 0, edge = 0;
    const at = (x, y) => d[(y * W + x) * 4 + 3];
    for (let x = 0; x < W; x++) { edge += 2; if (at(x, 0) > 200) opaqueEdge++; if (at(x, H - 1) > 200) opaqueEdge++; }
    for (let y = 0; y < H; y++) { edge += 2; if (at(0, y) > 200) opaqueEdge++; if (at(W - 1, y) > 200) opaqueEdge++; }
    return { ratio: opaqueEdge / edge, fullyOpaque: opaqueEdge === edge };
  }

  async function layerMask(url, W, H) {
    const mc = canvas(W, H);
    const mctx = ctx2d(mc);
    mctx.drawImage(await load(url), 0, 0, W, H);
    const md = mctx.getImageData(0, 0, W, H).data;
    const mask = new Uint8ClampedArray(W * H);
    for (let p = 0; p < W * H; p++) mask[p] = (lum(md[p * 4], md[p * 4 + 1], md[p * 4 + 2]) * md[p * 4 + 3]) / 255;
    return mask;
  }

  // ---------- main render ----------
  // payload: { template (settings, base_url, refs, base_*), design, color, colorHex, decoration, effect, export }
  // Per-photo analysis reused between live renders (the photo doesn't change while artwork is adjusted).
  const analysis = new Map();
  function analysed(key, make) {
    if (!analysis.has(key)) { analysis.set(key, make()); if (analysis.size > 12) analysis.delete(analysis.keys().next().value); }
    return analysis.get(key);
  }

  // options.live: a fast in-browser preview while artwork is adjusted (no file checks, no hash).
  // payload.layerArt: { [layer.key]: canvas } draws a different image into each print-area layer (front, back, sleeves…).
  async function render(payload, { maxSide = WORK_MAX, preview = false, live = false } = {}) {
    const t = payload.template;
    const settings = t.settings || {};
    const refs = t.refs || {};
    const checks = [];
    const add = (id, label, status, detail) => checks.push({ id, label, status, detail });
    const baseImg = await load(t.base_url).catch(() => { throw new Error("The mockup photo couldn't be loaded."); });
    const k = Math.min(1, maxSide / Math.max(baseImg.width, baseImg.height));
    const W = Math.round(baseImg.width * k), H = Math.round(baseImg.height * k);
    const base = canvas(W, H);
    ctx2d(base).drawImage(baseImg, 0, 0, W, H);
    try { ctx2d(base).getImageData(0, 0, 1, 1); } catch { throw new Error("The mockup photo is on a site that blocks editing. Upload it to the Mockup Library instead of linking it."); }
    const original = canvas(W, H);
    ctx2d(original).drawImage(base, 0, 0);

    const bg = settings.background || { mode: "original" };
    const needsMask = bg.mode !== "original" || settings.productColor?.enabled;
    // A product mask (white = product) is the reliable way to separate the product; without one the backdrop is
    // found automatically, which only works on a plain backdrop that contrasts with the product.
    let region = null;
    let pm = null;
    if (settings.productColor?.maskId && refs[settings.productColor.maskId]) {
      const m = canvas(W, H);
      const mctx = ctx2d(m);
      mctx.drawImage(await load(refs[settings.productColor.maskId]), 0, 0, W, H);
      const md = mctx.getImageData(0, 0, W, H).data;
      region = new Uint8ClampedArray(W * H);
      let off = 0;
      for (let p = 0; p < W * H; p++) { region[p] = (lum(md[p * 4], md[p * 4 + 1], md[p * 4 + 2]) * md[p * 4 + 3]) / 255; if (region[p] < 128) off++; }
      if (needsMask) pm = { mask: region, native: false, masked: true, removed: off / (W * H) };
    }
    if (needsMask && !region) pm = productMask(base, bg.tolerance);

    // Product color.
    const wantHex = payload.colorHex || null;
    const wantRgb = hexRgb(wantHex);
    if (settings.productColor?.enabled && wantRgb) recolor(base, pm.mask, wantRgb, settings.productColor.strength ?? 0.9, region);

    // Artwork layers.
    const L = live ? analysed(`L|${t.base_url}|${W}x${H}`, () => lumMap(original, W, H)) : lumMap(original, W, H);
    const layerArt = payload.layerArt || null;
    const art = layerArt ? null : await artworkFor(payload.design).catch((e) => { throw new Error(e.message || "The design image couldn't be loaded."); });
    const anyArt = layerArt ? Object.values(layerArt).some(Boolean) : Boolean(art);
    const sharedArt = art;
    const effectName = payload.effect?.effect || "print";
    // The artwork is drawn straight onto the product so blend modes (multiply, screen…) see the fabric underneath;
    // artLayer keeps a plain copy for the contrast check.
    const artLayer = canvas(W, H);
    const alctx = ctx2d(artLayer);
    const product = canvas(W, H);
    const pctx = ctx2d(product);
    pctx.drawImage(base, 0, 0);
    let modeUsed = "overlay";
    const surfaceLum = (() => { const q = settings.layers?.[0]?.quad; if (!q) return 0.5; const cx = Math.round(((q[0].x + q[2].x) / 2) * W), cy = Math.round(((q[0].y + q[2].y) / 2) * H); return (L[clamp(cy, 0, H - 1) * W + clamp(cx, 0, W - 1)] || 128) / 255; })();
    if (anyArt) {
      if (art && !live) {
        const edge = touchesEdge(art);
        if (edge.ratio > 0.25 && !edge.fullyOpaque) add("clipped", "Artwork cropped", "warn", "The design's artwork runs into its own edges: part of it may have been cut off.");
      }
      for (let layer of settings.layers || []) {
        const art = layerArt ? layerArt[layer.key] : sharedArt;
        if (!art) continue;
        // "stretch" only makes sense when the art is the whole print area; a plain design is fitted instead of distorted.
        if (layer.fit === "stretch" && !layerArt) layer = { ...layer, fit: "contain" };
        const quadPx = layer.quad.map((p) => ({ x: p.x * W, y: p.y * H }));
        if (layer.quad.some((p) => p.x < -0.001 || p.x > 1.001 || p.y < -0.001 || p.y > 1.001)) add("boundary", `${layer.label}: outside the photo`, "fail", "The print area runs past the edge of the photo, so part of the design is cut off.");
        const size = quadSize(quadPx);
        const maxArt = Math.min(preview ? 900 : 1800, Math.max(300, Math.max(size.w, size.h) * 1.6));
        const flat = rotated(art, layer.rotation, maxArt);
        const mapper = makeMapper(layer, quadPx, flat.width / flat.height);
        // Resolution: the design's pixels versus the pixels it fills on the image (at the export size).
        const exportScale = payload.export?.width ? Math.max(payload.export.width, payload.export.height || 0) / Math.max(W, H) : 1 / k;
        const destPx = mapper.unrolledPx * mapper.fit.fw * exportScale;
        const srcPx = art.width;
        if (!live && srcPx < destPx * 0.5) add("resolution", `${layer.label}: low resolution`, "warn", `The design is ${Math.round(art.width)} px wide but fills about ${Math.round(destPx)} px here: it will look soft.`);
        if (mapper.fit.u0 < -0.01 || mapper.fit.v0 < -0.01 || mapper.fit.u0 + mapper.fit.fw > 1.01 || mapper.fit.v0 + mapper.fit.fh > 1.01) add("boundary_fit", `${layer.label}: outside the print area`, "warn", "With this scale and offset the design spills past the printable boundary.");
        if (layer.warp === "cylinder" && layer.wrapAngle > 180) add("wrap_hidden", `${layer.label}: wraps out of view`, "pass", "Part of the wrap is on the far side of the product (normal for a full wrap; add a back view to show it).");
        const ratio = Math.max(side(quadPx[0], quadPx[1]) / Math.max(1, side(quadPx[3], quadPx[2])), side(quadPx[3], quadPx[2]) / Math.max(1, side(quadPx[0], quadPx[1])),
          side(quadPx[0], quadPx[3]) / Math.max(1, side(quadPx[1], quadPx[2])), side(quadPx[1], quadPx[2]) / Math.max(1, side(quadPx[0], quadPx[3])));
        if (ratio > 2.2) add("distortion", `${layer.label}: strong distortion`, "warn", "The print area's opposite sides differ a lot: the design will look stretched.");
        if (pm) {
          const c = mapper.map(0.5, 0.5);
          if (c && pm.mask[clamp(Math.round(c.y), 0, H - 1) * W + clamp(Math.round(c.x), 0, W - 1)] < 128) add("placement", `${layer.label}: not on the product`, "fail", "The center of the print area is on the background, not the product.");
        }

        const unit = Math.max(1, flat.width / 500);
        const fx = effectLayers(flat, effectName, { surfaceLum, unit });
        const layerMode = fx.mode === "simulated" ? "simulated" : fx.mode === "overlay" || (layer.warp === "flat" && !layer.shadows && !layer.displacement) ? "overlay" : "enhanced";
        const rank = { overlay: 0, enhanced: 1, simulated: 2 };
        if (rank[layerMode] > rank[modeUsed]) modeUsed = layerMode;
        let mask = null;
        if (layer.maskId && refs[layer.maskId]) mask = live ? await analysed(`M|${refs[layer.maskId]}|${W}x${H}`, () => layerMask(refs[layer.maskId], W, H)) : await layerMask(refs[layer.maskId], W, H);
        // Keep the artwork on the product: clip to the product's outline, found from the photo's plain backdrop
        // (or its transparency). Skipped when the backdrop can't be told apart from the product.
        if (layer.clipToProduct) {
          const outline = analysed(`P|${t.base_url}|${W}x${H}|${bg.tolerance || 28}`, () => productOutline(original, bg.tolerance || 28));
          if (outline.native || (outline.removed > 0.03 && outline.removed < 0.9)) {
            if (!mask) mask = outline.mask;
            else { const m = new Uint8ClampedArray(W * H); for (let p = 0; p < W * H; p++) m[p] = Math.min(mask[p], outline.mask[p]); mask = m; }
          } else if (!live) add("outline", `${layer.label}: product outline not found`, "warn", "The photo's backdrop isn't plain, so the artwork isn't clipped to the product. Use a blank photo on a plain backdrop or add a mask.");
        }
        let dispL = null;
        if (layer.displacementMapId && refs[layer.displacementMapId]) dispL = lumMap(await load(refs[layer.displacementMapId]), W, H);
        const texture = layer.textureId && refs[layer.textureId] ? await load(refs[layer.textureId]) : null;
        for (const fl of fx.layers) {
          const warped = canvas(W, H);
          const wctx = ctx2d(warped);
          const pts = meshDraw(wctx, fl.canvas, mapper.map, preview ? 18 : 30);
          const box = pts.reduce((b, p) => ({ x0: Math.min(b.x0, p.x), y0: Math.min(b.y0, p.y), x1: Math.max(b.x1, p.x), y1: Math.max(b.y1, p.y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
          box.x0 -= 4; box.y0 -= 4; box.x1 += 4; box.y1 += 4;
          if (fl.lighting !== false) applyLighting(warped, L, W, H, box, { shadows: layer.shadows, highlights: layer.highlights, displacement: layer.displacement * (W / 1200), dispL, extraTexture: fl.texture || 0, alphaMask: mask });
          else if (mask) applyLighting(warped, L, W, H, box, { shadows: 0, highlights: 0, displacement: 0, alphaMask: mask });
          if (texture && fl.lighting !== false) {
            const tc = canvas(W, H);
            const tctx = ctx2d(tc);
            tctx.drawImage(warped, 0, 0);
            tctx.globalCompositeOperation = "source-atop";
            tctx.globalAlpha = layer.textureStrength;
            const pat = tctx.createPattern(texture, "repeat");
            tctx.fillStyle = pat; tctx.fillRect(0, 0, W, H);
            wctx.globalCompositeOperation = layer.textureBlend;
            wctx.drawImage(tc, 0, 0);
            wctx.globalCompositeOperation = "destination-in";
            wctx.drawImage(alphaOnly(warped, "#000"), 0, 0);
            wctx.globalCompositeOperation = "source-over";
          }
          // A cylinder darkens toward its edges as the surface turns away.
          if (layer.warp === "cylinder" && layer.curvature > 0) {
            const g = wctx.createLinearGradient(box.x0, 0, box.x1, 0);
            const e = `rgba(0,0,0,${0.32 * layer.curvature})`;
            g.addColorStop(0, e); g.addColorStop(0.22, "rgba(0,0,0,0)"); g.addColorStop(0.78, "rgba(0,0,0,0)"); g.addColorStop(1, e);
            wctx.globalCompositeOperation = "source-atop"; wctx.fillStyle = g; wctx.fillRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0); wctx.globalCompositeOperation = "source-over";
          }
          pctx.globalCompositeOperation = fl.blend === "source-over" ? layer.blend : fl.blend;
          pctx.globalAlpha = fl.opacity * layer.opacity;
          pctx.drawImage(warped, 0, 0);
          if (fl.blend === "source-over") { alctx.globalAlpha = fl.opacity * layer.opacity; alctx.drawImage(warped, 0, 0); }
        }
        pctx.globalAlpha = 1; alctx.globalAlpha = 1;
        pctx.globalCompositeOperation = "source-over";
      }
    } else {
      modeUsed = "overlay";
    }

    // Compose: background → (shadow/reflection) → product → artwork.
    const out = canvas(W, H);
    const octx = ctx2d(out);
    let transparentOut = false;
    if (bg.mode === "original") {
      octx.drawImage(product, 0, 0);
    } else {
      pctx.globalCompositeOperation = "destination-in";
      pctx.drawImage(maskCanvas(pm.mask, W, H), 0, 0);
      pctx.globalCompositeOperation = "source-over";
      if (bg.mode === "color") { octx.fillStyle = bg.color || "#FFFFFF"; octx.fillRect(0, 0, W, H); }
      if (bg.mode === "image" && bg.imageId && refs[bg.imageId]) {
        const bimg = await load(refs[bg.imageId]);
        const s = Math.max(W / bimg.width, H / bimg.height);
        octx.drawImage(bimg, (W - bimg.width * s) / 2, (H - bimg.height * s) / 2, bimg.width * s, bimg.height * s);
      } else if (bg.mode === "image") add("background", "Background image missing", "warn", "The background image wasn't found; the product is on a plain background.");
      if (bg.mode === "remove") transparentOut = true;
      if (bg.reflection > 0) {
        let maxY = 0;
        for (let p = pm.mask.length - 1; p >= 0; p--) if (pm.mask[p] > 128) { maxY = (p / W) | 0; break; }
        const r = canvas(W, H);
        const rctx = ctx2d(r);
        rctx.translate(0, maxY * 2); rctx.scale(1, -1); rctx.drawImage(product, 0, 0);
        rctx.setTransform(1, 0, 0, 1, 0, 0);
        rctx.globalCompositeOperation = "destination-in";
        const g = rctx.createLinearGradient(0, maxY, 0, maxY + H * 0.18);
        g.addColorStop(0, `rgba(0,0,0,${0.35 * bg.reflection})`); g.addColorStop(1, "rgba(0,0,0,0)");
        rctx.fillStyle = g; rctx.fillRect(0, 0, W, H);
        octx.drawImage(r, 0, 0);
      }
      if (bg.shadow > 0) {
        octx.save();
        octx.shadowColor = `rgba(0,0,0,${0.45 * bg.shadow})`;
        octx.shadowBlur = Math.round(W * 0.025);
        octx.shadowOffsetY = Math.round(H * 0.012);
        octx.drawImage(product, 0, 0);
        octx.restore();
      } else octx.drawImage(product, 0, 0);
      if (pm.removed < 0.03 && !pm.native && !pm.masked) add("background", "Background not removed", "warn", "Almost nothing was recognized as backdrop: the photo may not be on a plain background.");
      if (pm.removed > 0.9) add("background", "Product removed", "fail", "Most of the image was treated as backdrop: raise the tolerance or use a transparent PNG.");
    }

    if (live) return { canvas: out, transparent: transparentOut, mode: modeUsed, checks, hash: null, width: W, height: H, baseWidth: baseImg.width, baseHeight: baseImg.height };
    // ---------- checks on the finished image ----------
    const fd = octx.getImageData(0, 0, W, H).data;
    if (anyArt && settings.layers?.length) {
      // Contrast: the artwork against the product right under it.
      const ad = alctx.getImageData(0, 0, W, H).data;
      const od = ctx2d(base).getImageData(0, 0, W, H).data;
      let sa = 0, sb = 0, n = 0;
      for (let p = 0; p < W * H; p += 7) { const i = p * 4; if (ad[i + 3] > 160) { sa += lum(fd[i], fd[i + 1], fd[i + 2]); sb += lum(od[i], od[i + 1], od[i + 2]); n++; } }
      if (!n) add("placement", "Artwork not visible", "fail", "The design didn't land on the image: check the print area.");
      else {
        // Contrast ratio (as used for readable text): 1 = identical, 21 = black on white.
        const rel = (v) => Math.pow(Math.max(0, v) / 255, 2.2);
        const la = rel(sa / n), lb = rel(sb / n);
        const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
        if (ratio < 1.6 && effectName !== "engraving") add("contrast", "Low contrast", "warn", `The design is close in brightness to the product color (contrast ${ratio.toFixed(1)}:1) and may be hard to see.`);
        else add("contrast", "Contrast", "pass", "The design stands out from the product.");
      }
    }
    if (wantRgb) {
      if (settings.productColor?.enabled && pm) {
        let r = 0, g = 0, b = 0, n = 0;
        const bd = ctx2d(base).getImageData(0, 0, W, H).data;
        for (let p = 0; p < W * H; p += 11) if (pm.mask[p] > 200) { const i = p * 4; const Lp = lum(bd[i], bd[i + 1], bd[i + 2]); if (Lp > 15) { r += bd[i]; g += bd[i + 1]; b += bd[i + 2]; n++; } }
        // Compare hue rather than brightness: folds make the photo darker than the swatch.
        const avg = n ? [r / n, g / n, b / n] : [0, 0, 0];
        const norm = (c) => { const s = c[0] + c[1] + c[2] || 1; return c.map((v) => v / s); };
        const off = dist(norm(avg).map((v) => v * 255), norm(wantRgb).map((v) => v * 255));
        add("variant_color", "Variant color", off > 28 ? "warn" : "pass", off > 28 ? `The product looks different from ${payload.color || wantHex} (check the product mask, or use a photo of that color).` : `Matches ${payload.color || wantHex}.`);
      } else if (t.base_color_hex && hexRgb(t.base_color_hex) && dist(hexRgb(t.base_color_hex), wantRgb) > 60) {
        add("variant_color", "Variant color", "fail", `The photo shows ${t.base_color || t.base_color_hex}, not ${payload.color || wantHex}. Turn on product recoloring or use a photo in that color.`);
      } else add("variant_color", "Variant color", "pass", payload.color ? `Photo color is ${payload.color}.` : "No variant color.");
    }
    if (payload.export?.width && Math.max(payload.export.width, payload.export.height || 0) > Math.max(baseImg.width, baseImg.height) * 1.15) add("base_resolution", "Photo resolution", "warn", `The mockup photo (${baseImg.width}×${baseImg.height}) is smaller than the export size: it will be enlarged.`);
    const hash = await T.visualHash(out);
    if (!checks.some((c) => c.status !== "pass")) add("overall", "Checks", "pass", "No problems found.");
    return { canvas: out, transparent: transparentOut, mode: modeUsed, checks, hash, width: W, height: H, baseWidth: baseImg.width, baseHeight: baseImg.height };
  }

  // ---------- export ----------
  function exportCanvas(src, exp = {}, { transparent = false } = {}) {
    if (!exp.width || !exp.height) {
      if (transparent && exp.format !== "jpeg") return src;
      const c = canvas(src.width, src.height);
      const ctx = ctx2d(c);
      ctx.fillStyle = exp.background || "#FFFFFF"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(src, 0, 0);
      return c;
    }
    const c = canvas(exp.width, exp.height);
    const ctx = ctx2d(c);
    if (!transparent || exp.format === "jpeg") { ctx.fillStyle = exp.background || "#FFFFFF"; ctx.fillRect(0, 0, c.width, c.height); }
    const s = exp.fit === "cover" ? Math.max(c.width / src.width, c.height / src.height) : Math.min(c.width / src.width, c.height / src.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src, (c.width - src.width * s) / 2, (c.height - src.height * s) / 2, src.width * s, src.height * s);
    return c;
  }
  const MIME = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
  async function toBlob(c, format = "jpeg") { return T.canvasToBlob(c, MIME[format] || "image/jpeg", format === "png" ? undefined : 0.9); }
  async function thumbnail(src, size = 400) {
    const s = Math.min(1, size / Math.max(src.width, src.height));
    const c = canvas(src.width * s, src.height * s);
    ctx2d(c).drawImage(src, 0, 0, c.width, c.height);
    const blob = await T.canvasToBlob(c, "image/webp", 0.82);
    return { blob: blob.type === "image/webp" ? blob : await T.canvasToBlob(c, "image/jpeg", 0.82), width: c.width, height: c.height };
  }

  // ---------- ZIP (stored, no compression: images are already compressed) ----------
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  async function zip(files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    const used = new Set();
    for (const f of files) {
      let name = String(f.name).replace(/[^a-zA-Z0-9._\-/ ]+/g, "-");
      while (used.has(name)) name = name.replace(/(\.[a-z0-9]+)?$/i, (ext) => `-1${ext}`);
      used.add(name);
      const data = new Uint8Array(await f.blob.arrayBuffer());
      const nameBytes = enc.encode(name);
      const crc = crc32(data);
      const head = new DataView(new ArrayBuffer(30));
      head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(6, 0x0800, true); head.setUint16(8, 0, true);
      head.setUint16(10, 0, true); head.setUint16(12, 0x21, true); head.setUint32(14, crc, true); head.setUint32(18, data.length, true); head.setUint32(22, data.length, true);
      head.setUint16(26, nameBytes.length, true); head.setUint16(28, 0, true);
      parts.push(head.buffer, nameBytes, data);
      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true); cd.setUint16(10, 0, true);
      cd.setUint16(12, 0, true); cd.setUint16(14, 0x21, true); cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true);
      cd.setUint16(28, nameBytes.length, true); cd.setUint32(42, offset, true);
      central.push(cd.buffer, nameBytes);
      offset += 30 + nameBytes.length + data.length;
    }
    const cdSize = central.reduce((n, p) => n + (p.byteLength ?? p.length), 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
  }

  // ---------- PSD: the flattened composite only ----------
  // Reads the merged image Photoshop stores when "Maximize compatibility" is on. Layers, smart objects and
  // adjustment layers are NOT applied separately; 16/32-bit, CMYK and large-document (PSB) files aren't supported.
  function readPsd(buffer) {
    const v = new DataView(buffer);
    const u8 = new Uint8Array(buffer);
    if (v.getUint32(0) !== 0x38425053) throw new Error("Not a Photoshop (PSD) file.");
    if (v.getUint16(4) !== 1) throw new Error("Large documents (PSB) aren't supported: save as PSD or export a PNG.");
    const channels = v.getUint16(12), H = v.getUint32(14), W = v.getUint32(18), depth = v.getUint16(22), mode = v.getUint16(24);
    if (depth !== 8) throw new Error(`This PSD is ${depth}-bit: save it as 8-bit, or export a PNG.`);
    if (mode !== 3 && mode !== 1) throw new Error("Only RGB and grayscale PSDs are supported: convert CMYK to RGB, or export a PNG.");
    if (W * H > 60e6) throw new Error("This PSD is too large to read in the browser: export a PNG under 60 megapixels.");
    let p = 26;
    p += 4 + v.getUint32(p); // color mode data
    p += 4 + v.getUint32(p); // image resources
    p += 4 + v.getUint32(p); // layer and mask info
    const compression = v.getUint16(p); p += 2;
    const n = W * H;
    const planes = [];
    if (compression === 0) {
      for (let c = 0; c < channels; c++) { planes.push(u8.subarray(p, p + n)); p += n; }
    } else if (compression === 1) {
      const counts = [];
      for (let i = 0; i < channels * H; i++) { counts.push(v.getUint16(p)); p += 2; }
      for (let c = 0; c < channels; c++) {
        const out = new Uint8Array(n);
        let o = 0;
        for (let row = 0; row < H; row++) {
          const end = p + counts[c * H + row];
          while (p < end) {
            const len = (u8[p] << 24) >> 24; p++;
            if (len >= 0) { out.set(u8.subarray(p, p + len + 1), o); o += len + 1; p += len + 1; } else if (len !== -128) { out.fill(u8[p], o, o + 1 - len); o += 1 - len; p++; }
          }
        }
        planes.push(out);
      }
    } else throw new Error("This PSD uses ZIP compression, which isn't supported: export a PNG.");
    if (!planes.length) throw new Error("This PSD has no composite image: re-save it with “Maximize compatibility” on, or export a PNG.");
    const c = canvas(W, H);
    const ctx = ctx2d(c);
    const img = ctx.createImageData(W, H);
    const gray = mode === 1;
    const alpha = gray ? planes[1] : planes[3];
    for (let i = 0; i < n; i++) {
      img.data[i * 4] = planes[0][i];
      img.data[i * 4 + 1] = gray ? planes[0][i] : planes[1][i];
      img.data[i * 4 + 2] = gray ? planes[0][i] : planes[2][i];
      img.data[i * 4 + 3] = alpha ? alpha[i] : 255;
    }
    ctx.putImageData(img, 0, 0);
    return { canvas: c, width: W, height: H, hasAlpha: Boolean(alpha), note: "Flattened composite: layers and smart objects are merged as saved." };
  }

  window.StudioMockup = { render, exportCanvas, quadSize, productOutline, toBlob, thumbnail, zip, crc32, readPsd, homography, makeMapper, meshDraw, productMask, effectLayers, load, clearCache: () => cache.clear() };
})();
