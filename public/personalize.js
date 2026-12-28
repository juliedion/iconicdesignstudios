"use strict";

// Iconic Design Shoppe — personalization (window.IconicPersonalize).
// Shared by the storefront customizer and the Studio (production files, template preview):
//   • renderArea(): draws one personalization area (text, monograms, jersey lettering, photos, logos) on canvas.
//   • secureUpload(): encrypts a file in the browser (AES-256-GCM, a new key per file) and uploads only ciphertext.
//   • pngWithDpi(), pdfFromCanvas(), svgForArea(): production file formats at real print size.
//   • open(): the customer customizer (desktop, tablet and phone). Prices always come from the server.
(() => {
  const API = "/api/personalize";
  const FONT_WEIGHTS = { "Abril Fatface":"400", "Baskervville":"400", "DM Serif Text":"400", "Forum":"400", "GFS Didot":"400", "Gilda Display":"400", "Italiana":"400", "Libre Caslon Display":"400", "Marcellus":"400", "Prata":"400", "Tenor Sans":"400", "Anton":"400", "Bungee":"400", "Staatliches":"400", "Archivo Black": "400", "Alfa Slab One": "400", "Bebas Neue": "400", "Graduate": "400", "DM Serif Display": "400", "Yellowtail": "400", "Great Vibes": "400", "Pinyon Script": "400" };
  const loadedFonts = new Map();
  const loadedScripts = new Map();

  // ---------- small helpers ----------
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
      else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : String(value));
    }
    for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    return node;
  }
  const put = (node, ...kids) => { node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false && k !== "")); return node; };
  const money = (n) => `$${Number(n || 0).toFixed(2)}`;
  const kindOf = (field) => ({ first_name: "text", last_name: "text", initials: "text", monogram: "text", custom_text: "text", message: "text", jersey_number: "number", birth_year: "year", date: "date", font: "font", text_color: "color", design_choice: "choice", image_choice: "choice", dropdown: "choice", radio: "choice", swatches: "choice", checkbox: "boolean", photo_upload: "upload", logo_upload: "upload", artwork_upload: "upload" })[field.type];
  const filled = (v) => v !== undefined && v !== null && v !== "" && v !== false;
  function formatDate(iso) {
    const d = new Date(`${iso}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  }
  function loadScript(src) {
    if (!loadedScripts.has(src)) loadedScripts.set(src, new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src; s.defer = true; s.onload = resolve; s.onerror = () => reject(new Error(`Couldn't load ${src}`));
      document.head.append(s);
    }));
    return loadedScripts.get(src);
  }
  // Google Fonts (free, open licenses that allow embedding and outlining).
  function ensureFont(family) {
    if (!family) return Promise.resolve();
    if (!loadedFonts.has(family)) {
      const weight = FONT_WEIGHTS[family] || "700";
      const href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@${weight === "400" ? "400" : "400;700"}&display=swap`;
      let link = document.querySelector(`link[data-font="${family}"]`);
      const css = new Promise(resolve => {
        if (link?.sheet) { resolve(); return; }
        if (!link) {
          link = el("link", { rel: "stylesheet", href, "data-font": family });
          link.addEventListener("load", resolve, {once:true});
          link.addEventListener("error", resolve, {once:true});
          document.head.append(link);
        } else {
          link.addEventListener("load", resolve, {once:true});
          link.addEventListener("error", resolve, {once:true});
        }
        setTimeout(resolve, 5000);
      });
      loadedFonts.set(family, css.then(() => document.fonts.load(`${weight} 48px "${family}"`)).catch(() => null));
    }
    return loadedFonts.get(family);
  }
  const loadImage = (src, cors = true) => new Promise((resolve, reject) => {
    const img = new Image();
    if (cors && /^https?:/i.test(src) && !src.startsWith(location.origin)) img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't load that image."));
    img.src = src;
  });

  // ---------- renderer ----------
  // Fields that style an area: the area's own font/color field, else a template-wide one, else the area default.
  function styleFor(template, area, values) {
    const pick = (type) => template.fields.find((f) => f.type === type && f.area === area.id && filled(values[f.id])) || template.fields.find((f) => f.type === type && !f.area && filled(values[f.id]));
    const fontField = pick("font");
    const colorField = pick("text_color");
    const color = colorField ? (colorField.options.find((o) => o.value === values[colorField.id])?.hex || values[colorField.id]) : area.defaults?.color;
    return { font: fontField ? values[fontField.id] : area.defaults?.font || "Montserrat", color: /^#[0-9a-f]{6}$/i.test(color || "") ? color : "#1B3F66" };
  }
  function areaContent(template, area, values, images) {
    const texts = [];
    const pictures = [];
    for (const f of template.fields) {
      if (f.area !== area.id || !filled(values[f.id])) continue;
      const kind = kindOf(f);
      if (["text", "number", "year"].includes(kind)) texts.push({ field: f, value: String(values[f.id]) });
      else if (kind === "date") texts.push({ field: f, value: formatDate(values[f.id]) });
      else if (kind === "upload" && images?.[f.id]) pictures.push({ field: f, image: images[f.id] });
      else if (kind === "choice") {
        const option = f.options?.find((o) => o.value === values[f.id]);
        if (option?.imageUrl && images?.[`${f.id}:${option.value}`]) pictures.push({ field: f, image: images[`${f.id}:${option.value}`] });
      }
    }
    return { texts, pictures };
  }

  const FONT_GROUPS = [["Script & calligraphy",["Great Vibes","Pinyon Script","Yellowtail"]],["Elegant serif",["Bodoni Moda","Cormorant Garamond","Cormorant Infant","Cormorant SC","GFS Didot","Gilda Display","Libre Caslon Display","Playfair Display","Prata"]],["Classic serif",["Baskervville","Cardo","Cinzel","DM Serif Display","DM Serif Text","EB Garamond","Forum","Italiana","Libre Baskerville","Libre Caslon Text","Lora","Marcellus","Newsreader","Noto Serif","Spectral","Tinos"]],["Sans serif",["DM Sans","Figtree","Inter","Josefin Sans","Jost","League Spartan","Manrope","Montserrat","Nunito Sans","Outfit","Poppins","Quicksand","Raleway","Tenor Sans","Urbanist"]],["Condensed & bold",["Anton","Archivo Black","Barlow Condensed","Bebas Neue","Oswald","Staatliches"]],["Slab serif & collegiate",["Alfa Slab One","Arvo","Graduate","Roboto Slab","Zilla Slab"]],["Display & decorative",["Abril Fatface","Bungee","Fraunces"]]];
  function groupFontOptions(options) {
    const remaining=new Map((options||[]).map(o=>{const item=typeof o==="string"?{value:o,label:o}:o;return [item.value,item];}));
    const result=[];
    for(const [label,names] of FONT_GROUPS){
      const items=names.filter(name=>remaining.has(name)).sort((a,b)=>a.localeCompare(b)).map(name=>{const item=remaining.get(name);remaining.delete(name);return item;});
      if(items.length)result.push([label,items]);
    }
    if(remaining.size)result.push(["Other fonts",[...remaining.values()].sort((a,b)=>a.value.localeCompare(b.value))]);
    return result;
  }

  const MONOGRAM_STYLES = [["classic","Classic — large center"],["straight","Straight — equal initials"],["stacked","Stacked — two small, one large"],["diamond","Raised center — diamond arrangement"],["circle","Circle frame"],["oval","Oval frame"],["round_block","Round block — shaped initials"],["diamond_block","Diamond block — shaped initials"],["hex_block","Hexagon — shaped initials"],["oct_block","Octagon — shaped initials"],["shield_block","Shield — shaped initials"],["tall_block","Tall narrow — geometric initials"],["double_round","Double-line round"],["square_block","Square block — geometric initials"],["interlock","Interlocking serif"],["formal_script","Formal calligraphy"],["ornate_script","Ornamental script"],["heritage","Heritage serif"],["crest","Heraldic crest"],["flourished","Flourished vintage"],["framed","Double rectangular frame"],["deco","Art Deco — tall center"],["varsity","Collegiate — bold initials"],["split_stack","Split stack — large last initial"]];
  const MONOGRAM_FONTS = {"interlock":"Bodoni Moda","formal_script":"Pinyon Script","ornate_script":"Great Vibes","heritage":"Cinzel","crest":"Cinzel","flourished":"Cormorant Garamond","framed":"Libre Caslon Display","deco":"Bebas Neue","varsity":"Graduate","split_stack":"Barlow Condensed"};
  const GEOMETRIC_MONOGRAMS = ["round_block","diamond_block","hex_block","oct_block","shield_block","tall_block","double_round","square_block"];
  // Original stroke alphabets; each glyph can be independently deformed into the requested silhouette.
  // Coordinates are normalized; sloped and curved silhouette edges are generated from the slot position.
  const MONOGRAM_GLYPHS = {
    A:"0,1 0,0.22 .5,0 1,.22 1,1|0,.52 1,.52",B:"0,1 0,0 .78,0 1,.16 1,.36 .77,.5 0,.5|.77,.5 1,.65 1,.84 .78,1 0,1",
    C:"1,.12 .78,0 .22,0 0,.14 0,.86 .22,1 .78,1 1,.88",D:"0,1 0,0 .72,0 1,.19 1,.81 .72,1 0,1",
    E:"1,0 0,0 0,1 1,1|0,.5 .82,.5",F:"1,0 0,0 0,1|0,.5 .82,.5",
    G:"1,.12 .78,0 .22,0 0,.14 0,.86 .22,1 1,1 1,.55 .58,.55",H:"0,0 0,1|1,0 1,1|0,.5 1,.5",
    I:"0,0 1,0|.5,0 .5,1|0,1 1,1",J:"0,0 1,0 1,.84 .78,1 .22,1 0,.84 0,.64",
    K:"0,0 0,1|1,0 0,.5 1,1",L:"0,0 0,1 1,1",M:"0,1 0,0 .5,.52 1,0 1,1",
    N:"0,1 0,0 1,1 1,0",O:".2,0 .8,0 1,.14 1,.86 .8,1 .2,1 0,.86 0,.14 .2,0",
    P:"0,1 0,0 .76,0 1,.18 1,.38 .76,.54 0,.54",Q:".2,0 .8,0 1,.14 1,.86 .8,1 .2,1 0,.86 0,.14 .2,0|.56,.7 1,1",
    R:"0,1 0,0 .76,0 1,.18 1,.38 .76,.54 0,.54|.48,.54 1,1",S:"1,.12 .78,0 .22,0 0,.15 0,.37 .22,.5 .78,.5 1,.63 1,.85 .78,1 .22,1 0,.88",
    T:"0,0 1,0|.5,0 .5,1",U:"0,0 0,.84 .22,1 .78,1 1,.84 1,0",
    V:"0,0 .5,1 1,0",W:"0,0 .25,1 .5,.54 .75,1 1,0",X:"0,0 1,1|1,0 0,1",Y:"0,0 .5,.48 1,0|.5,.48 .5,1",Z:"0,0 1,0 0,1 1,1"
  };
  function strokeVertices(ctx,pts){ctx.beginPath();pts.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.stroke();}
  function drawGeometricMonogram(ctx,letters,style,W,H,color,tracking){
    if(!letters.length||letters.some(l=>!Object.hasOwn(MONOGRAM_GLYPHS,l.toUpperCase())))return false;
    const d=Math.min(W,H), shaped=!["tall_block","square_block"].includes(style);
    const aw=shaped?d*.83:Math.min(W*.89,H*(style==="tall_block"?.66:1.15));
    const ah=shaped?d*.83:Math.min(H*.88,d*.91), x0=(W-aw)/2,y0=(H-ah)/2;
    const gap=style==='diamond_block'?Math.max(.015,.035+tracking*.15):Math.max(.025,.075+tracking*.12), slot=(1-gap*(letters.length-1))/letters.length;
    const envelope=u=>{
      const x=Math.abs(2*u-1);
      if(style==="round_block"||style==="double_round")return Math.sqrt(Math.max(.035,1-x*x));
      if(style==="diamond_block")return Math.max(.25,1-x*.92);
      if(style==="hex_block")return Math.min(1,1.7*(1-x)+.13);
      if(style==="oct_block")return Math.min(1,2.4*(1-x)+.33);
      if(style==="shield_block")return Math.max(.35,1-x*.68);
      return 1;
    };
    ctx.save();ctx.strokeStyle=color;ctx.lineCap="square";ctx.lineJoin="round";
    ctx.lineWidth=d*(style==="double_round"?.012:style==="tall_block"?.038:style==="diamond_block"?.038:.047);
    letters.forEach((letter,i)=>{
      const glyph=MONOGRAM_GLYPHS[letter.toUpperCase()];
      const map=(x,y,offset=0)=>{
        const u=.055+.89*(i*(slot+gap)+x*slot);
        const e=envelope(u), center=style==="shield_block"?.4+.09*e:.5;
        return [x0+u*aw+offset,y0+(center+(y-.5)*e)*ah];
      };
      for(const line of glyph.split("|")){
        const coords=line.split(" ").map(p=>p.split(",").map(Number)),pts=[];
        for(let k=0;k<coords.length-1;k++){const a=coords[k],b=coords[k+1];for(let j=0;j<9;j++){const t=j/8;pts.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);}}
        const offsets=style==="double_round"?[-d*.012,d*.012]:[0];
        offsets.forEach(o=>strokeVertices(ctx,pts.map(([x,y])=>map(x,y,o))));
      }
    });
    ctx.restore();return true;
  }
  function drawDecorativeFrame(ctx,style,W,H,color){
    const d=Math.min(W,H),x=W/2,y=H/2,r=d*.43;
    ctx.save();ctx.strokeStyle=color;ctx.lineWidth=d*.012;ctx.lineJoin="round";ctx.lineCap="round";
    if(style==="crest"){
      strokeVertices(ctx,[[x,y-r],[x+r*.8,y-r*.73],[x+r*.73,y+r*.30],[x,y+r],[x-r*.73,y+r*.30],[x-r*.8,y-r*.73],[x,y-r]]);
      strokeVertices(ctx,[[x,y-r*.88],[x+r*.67,y-r*.65],[x+r*.6,y+r*.26],[x,y+r*.85],[x-r*.6,y+r*.26],[x-r*.67,y-r*.65],[x,y-r*.88]]);
    }else if(style==="framed"){
      for(const k of [.92,.84]){const a=W*k/2,b=H*k/2;strokeVertices(ctx,[[x-a,y-b],[x+a,y-b],[x+a,y+b],[x-a,y+b],[x-a,y-b]]);}
    }else{
      const span=Math.min(W*.78,d*1.05),h=d*.14;
      for(const sign of [-1,1]){
        const cy=y+sign*d*.36;ctx.beginPath();ctx.moveTo(x-span/2,cy);
        ctx.bezierCurveTo(x-span*.35,cy-sign*h,x-span*.14,cy+sign*h,x,cy-sign*h*.25);
        ctx.bezierCurveTo(x+span*.14,cy+sign*h,x+span*.35,cy-sign*h,x+span/2,cy);ctx.stroke();
        if(style==="ornate_script"){ctx.beginPath();ctx.ellipse(x,cy,span*.08,h*.34,0,0,Math.PI*2);ctx.stroke();}
      }
    }
    ctx.restore();
  }
  const ORNAMENT_STYLES = [["none","None"],["line","Single line"],["double","Double line"],["swash","Elegant swash"],["swirl","Double swirl"],["flourish","Ornate flourish"]];
  const bound = (n,min,max,fallback=0) => Number.isFinite(Number(n)) ? Math.max(min,Math.min(max,Number(n))) : fallback;
  const trackingFor = area => bound(area.letterSpacing,-.15,.4);
  function trackedMetrics(ctx,text,size,tracking) {
    const chars = typeof Intl.Segmenter === "function" ? Array.from(new Intl.Segmenter(undefined,{granularity:"grapheme"}).segment(text),x=>x.segment) : Array.from(text);
    const widths = chars.map(c=>ctx.measureText(c).width);
    const gap = widths.length ? Math.max(-.7*Math.min(...widths),size*tracking) : 0;
    return {chars,widths,gap,width:tracking ? widths.reduce((a,b)=>a+b,0)+gap*Math.max(0,chars.length-1) : ctx.measureText(text).width};
  }
  function drawTracked(ctx,text,x,y,size,tracking) {
    if (!tracking) {ctx.fillText(text,x,y);return;}
    const m=trackedMetrics(ctx,text,size,tracking);
    ctx.save();ctx.textAlign="left";let left=x-m.width/2;
    m.chars.forEach((c,i)=>{ctx.fillText(c,left,y);left+=m.widths[i]+m.gap;});ctx.restore();
  }
  const ORNAMENT_PATHS = {
    line: [[["M",-.48,0],["L",.48,0]]],
    double: [[["M",-.48,-.13],["L",.48,-.13]],[["M",-.48,.13],["L",.48,.13]]],
    swash: [[["M",-.48,.12],["C",-.32,-.4,-.13,-.28,.03,.02],["C",.20,.35,.39,.29,.48,-.12]]],
    swirl: [[["M",-.49,0],["C",-.40,-.40,-.12,-.38,-.14,.02],["C",-.16,.29,-.38,.19,-.30,.02],["C",-.22,-.13,-.07,.13,0,0],["C",.07,-.13,.22,.13,.30,-.02],["C",.38,-.19,.16,-.29,.14,-.02],["C",.12,.38,.40,.40,.49,0]]],
    flourish: [[["M",-.48,.13],["C",-.35,-.31,-.20,.35,0,-.2],["C",.20,.35,.35,-.31,.48,.13]],[["M",-.37,-.13],["C",-.22,-.43,-.08,-.36,0,-.06],["C",.08,-.36,.22,-.43,.37,-.13]],[["M",-.11,.17],["C",-.06,.32,.06,.32,.11,.17]]]
  };
  function ornamentGeometry(area,W,H) {
    const o=area.ornaments||{}, min=Math.min(W,H),size=bound(o.size,.5,1.25,1),weight=bound(o.weight,.5,2,1);
    const band=min*.16*size, inset={top:0,bottom:0,left:0,right:0}, items=[];
    for(const side of Object.keys(inset)) if(Object.hasOwn(ORNAMENT_PATHS,o[side]))inset[side]=band;
    for(const side of Object.keys(inset)) {
      if(!inset[side])continue;
      const vertical=side==="left"||side==="right";
      const span=Math.max(1,(vertical?H-inset.top-inset.bottom:W-inset.left-inset.right)*.88);
      const cx=vertical?(side==="left"?band/2:W-band/2):(inset.left+(W-inset.left-inset.right)/2);
      const cy=vertical?(inset.top+(H-inset.top-inset.bottom)/2):(side==="top"?band/2:H-band/2);
      const paths=ORNAMENT_PATHS[o[side]].map(path=>path.map(([cmd,...coords])=>{
        const points=[];for(let i=0;i<coords.length;i+=2){const x=coords[i]*span,y=coords[i+1]*band;
          points.push(vertical?cx+(side==="left"?y:-y):cx+x,vertical?cy+x:cy+(side==="bottom"?-y:y));}
        return [cmd,...points];
      }));
      items.push({paths,lineWidth:Math.max(.2,min*.008*weight)});
    }
    return {items,inset,width:W-inset.left-inset.right,height:H-inset.top-inset.bottom};
  }
  function drawOrnaments(ctx,g,color) {
    ctx.save();ctx.strokeStyle=color;ctx.lineCap="round";ctx.lineJoin="round";
    for(const item of g.items){ctx.lineWidth=item.lineWidth;for(const path of item.paths){ctx.beginPath();for(const [cmd,...v] of path)ctx[cmd==="M"?"moveTo":cmd==="L"?"lineTo":"bezierCurveTo"](...v);ctx.stroke();}}
    ctx.restore();
  }
  function fitFont(ctx, text, family, maxWidth, maxSize, weight, tracking=0) {
    let size = maxSize;
    ctx.font = `${weight} ${size}px "${family}", Georgia, serif`;
    const w = trackedMetrics(ctx,text,size,tracking).width;
    if (w > maxWidth) size = Math.max(6, Math.floor(size * (maxWidth / w)));
    ctx.font = `${weight} ${size}px "${family}", Georgia, serif`;
    return size;
  }
  function drawArc(ctx, text, cx, cy, radius, size, family, weight, tracking=0) {
    ctx.font = `${weight} ${size}px "${family}", Georgia, serif`;
    const {chars,widths,gap}=trackedMetrics(ctx,text,size,.04+tracking);
    const total = widths.reduce((a,b)=>a+b,0)+gap*Math.max(0,chars.length-1);
    let angle = -total / radius / 2 - Math.PI / 2;
    for (let i = 0; i < chars.length; i += 1) {
      const a = angle + widths[i] / 2 / radius;
      ctx.save();
      ctx.translate(cx + radius * Math.cos(a), cy + radius * Math.sin(a));
      ctx.rotate(a + Math.PI / 2);
      ctx.fillText(chars[i], 0, 0);
      ctx.restore();
      angle += (widths[i] + gap) / radius;
    }
  }
  function drawContain(ctx, image, x, y, w, h) {
    const iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height;
    const k = Math.min(w / iw, h / ih);
    ctx.drawImage(image, x + (w - iw * k) / 2, y + (h - ih * k) / 2, iw * k, ih * k);
  }

  // Fit the stacked initials by measured ink widths so unequal letters remain compact and centered.
  function stackedMonogramLayout(ctx,letters,font,weight,W,H,tracking,reverse=false){
    const min=Math.min(W,H);let large=H*.88,small=H*.36;
    const measure=(t,size)=>{
      ctx.font=`${weight} ${size}px "${font}", Georgia, serif`;ctx.textAlign="center";ctx.textBaseline="middle";
      const m=ctx.measureText(t),left=Number.isFinite(m.actualBoundingBoxLeft)?m.actualBoundingBoxLeft:m.width/2,right=Number.isFinite(m.actualBoundingBoxRight)?m.actualBoundingBoxRight:m.width/2;
      const ascent=Number.isFinite(m.actualBoundingBoxAscent)?m.actualBoundingBoxAscent:size*.35,descent=Number.isFinite(m.actualBoundingBoxDescent)?m.actualBoundingBoxDescent:size*.35;
      return {t,size,w:Math.max(1,left+right),h:Math.max(1,ascent+descent),offsetX:(left-right)/2,offsetY:(ascent-descent)/2};
    };
    const calculate=()=>{
      const first=measure(letters[0],small),center=measure(letters[1],large),third=measure(letters[2],small);
      const gap=Math.max(min*.01,Math.min(min*.12,min*(.035+tracking*.12))),verticalGap=Math.max(min*.015,min*(.04+tracking*.04));
      return {first,center,third,gap,verticalGap,column:Math.max(first.w,third.w),height:Math.max(center.h,first.h+third.h+verticalGap)};
    };
    let q=calculate(),width=q.column+q.center.w+q.gap;
    const scale=Math.min(1,(W*.9-q.gap)/Math.max(1,q.column+q.center.w),(H*.9-q.verticalGap)/Math.max(1,q.height-q.verticalGap));
    if(scale<1&&scale>0){large*=scale;small*=scale;q=calculate();width=q.column+q.center.w+q.gap;}
    const left=(W-width)/2,sideX=reverse?left+q.center.w+q.gap+q.column/2:left+q.column/2;
    const centerX=reverse?left+q.center.w/2:left+q.column+q.gap+q.center.w/2;
    const top=(H-q.first.h-q.third.h-q.verticalGap)/2;
    return [{...q.first,x:sideX+q.first.offsetX,y:top+q.first.h/2+q.first.offsetY},{...q.third,x:sideX+q.third.offsetX,y:top+q.first.h+q.verticalGap+q.third.h/2+q.third.offsetY},{...q.center,x:centerX+q.center.offsetX,y:H/2+q.center.offsetY}];
  }

  function drawArtwork(ctx,area,texts,pictures,font,color,weight,fullW,fullH) {
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const tracking=trackingFor(area);
    const geometry=ornamentGeometry(area,fullW,fullH);
    if(texts.length||pictures.length)drawOrnaments(ctx,geometry,color);
    ctx.translate(geometry.inset.left,geometry.inset.top);
    let W=geometry.width,H=geometry.height;
    const pad = Math.min(W, H) * 0.04;
    const lines = texts.flatMap((t) => t.value.split("\n").map((line) => ({ ...t, value: line })));
    // A saved monogram field can predate the dedicated monogram layout.
    // Explicit monogram styling must still work for that field.
    const hasMonogram=lines.some(l=>["monogram","initials"].includes(l.field.type));
    if ((area.layout === "monogram" || (area.layout==="stack" && hasMonogram && area.monogramStyle)) && lines.length) {
      const m = lines.find((l) => ["monogram", "initials"].includes(l.field.type)) || lines[0];
      const letters = Array.from(m.value.trim().replace(/\s/g, ""));
      const style=MONOGRAM_STYLES.some(([id])=>id===area.monogramStyle)?area.monogramStyle:"classic";
      if (GEOMETRIC_MONOGRAMS.includes(style)&&drawGeometricMonogram(ctx,letters,style,W,H,color,tracking))return;
      if (["crest","framed","flourished","ornate_script"].includes(style)) {
        drawDecorativeFrame(ctx,style,W,H,color);
        const w=style==="crest"?Math.min(W,H)*.58:W*.73,h=H*(style==="crest"?.55:.59);
        ctx.translate((W-w)/2,(H-h)/2);W=w;H=h;
      }
      if (style==="circle"||style==="oval") {
        const rx=(style==="circle"?Math.min(W,H):W)*.46,ry=(style==="circle"?Math.min(W,H):H)*.46;
        ctx.save();ctx.strokeStyle=color;ctx.lineWidth=Math.min(W,H)*.012;ctx.beginPath();
        ctx.ellipse(W/2,H/2,rx,ry,0,0,Math.PI*2);ctx.stroke();ctx.restore();
        ctx.translate(W/2-rx*.79,H/2-ry*.65);W=rx*1.58;H=ry*1.30;
      }
      if (letters.length===2 && style==="stacked") {
        const first=fitFont(ctx,letters[0],font,W*.75,H*.44,weight,tracking);
        drawTracked(ctx,letters[0],W/2,H*.25,first,tracking);
        const second=fitFont(ctx,letters[1],font,W*.75,H*.44,weight,tracking);
        drawTracked(ctx,letters[1],W/2,H*.75,second,tracking);
      } else if (letters.length===2 && style==="diamond") {
        const size=fitFont(ctx,letters[0],font,W*.44,H*.64,weight,tracking);
        drawTracked(ctx,letters[0],W*.27,H*.36,size,tracking);
        const second=fitFont(ctx,letters[1],font,W*.44,H*.64,weight,tracking);
        drawTracked(ctx,letters[1],W*.73,H*.64,second,tracking);
      } else if (letters.length===3 && (style==="stacked"||style==="split_stack")) {
        for(const item of stackedMonogramLayout(ctx,letters,font,weight,W,H,tracking,style==="split_stack")){
          ctx.font=`${weight} ${item.size}px "${font}", Georgia, serif`;ctx.textAlign="center";ctx.fillText(item.t,item.x,item.y);
        }
      } else if (letters.length===3 && style==="varsity") {
        const size=fitFont(ctx,letters.join(""),font,W*.92,H*.72,weight,tracking);
        drawTracked(ctx,letters.join(""),W/2,H/2,size,tracking);
      } else if (letters.length === 3 && style!=="straight") {
        // Classic three-letter monogram: larger center letter, measured so letters never overlap and always fit.
        const measure = (text, size) => { ctx.font = `${weight} ${size}px "${font}", Georgia, serif`; return ctx.measureText(text).width; };
        let big = H * (style==="diamond"?.65:style==="deco"?.96:style==="formal_script"?.9:.82);
        const layout = (b) => { const sm = b * (style==="heritage"?.78:style==="deco"?.79:style==="formal_script"?.61:style==="diamond"?.71:.66); const gap = b * (style==="interlock"||style==="formal_script"||style==="ornate_script"?Math.max(-.24,-.14+tracking):style==="diamond"?Math.max(-.05,.025+tracking):Math.max(-.09,.06+tracking)); const wl = measure(letters[0], sm), wm = measure(letters[1], b), wr = measure(letters[2], sm); return { sm, gap, wl, wm, wr, total: wl + wm + wr + gap * 2 }; };
        let m = layout(big);
        if (m.total > W - pad * 2) { big *= (W - pad * 2) / m.total; m = layout(big); }
        const left = W / 2 - m.total / 2;
        ctx.textAlign = "left";
        ctx.font = `${weight} ${m.sm}px "${font}", Georgia, serif`;
        ctx.fillText(letters[0], left, H * (style==="diamond"?.64:.5));
        ctx.fillText(letters[2], left + m.wl + m.gap + m.wm + m.gap, H * (style==="diamond"?.64:.5));
        ctx.font = `${weight} ${big}px "${font}", Georgia, serif`;
        ctx.fillText(letters[1], left + m.wl + m.gap, H * (style==="diamond"?.40:.5));
        ctx.textAlign = "center";
      } else {
        const size=fitFont(ctx, letters.join(""), font, Math.max(1,W - pad * 2), H * 0.8, weight,tracking);
        drawTracked(ctx,letters.join(""),W/2,H/2,size,tracking);
      }
    } else if (area.layout === "jersey") {
      const number = lines.find((l) => l.field.type === "jersey_number");
      const rest = lines.filter((l) => l !== number);
      const nameH = rest.length ? H * 0.22 : 0;
      rest.forEach((l, i) => {
        const size = fitFont(ctx, l.value, font, W * 0.9, nameH * 0.8 / rest.length, weight,tracking);
        if (i === 0 && l.value.length > 3) drawArc(ctx, l.value, W / 2, H * 1.6, H * 1.6 - nameH * 0.55, size, font, weight,tracking);
        else drawTracked(ctx,l.value,W/2,nameH*(i+.5)/rest.length,size,tracking);
      });
      if (number) {
        const size=fitFont(ctx, number.value, font, W * 0.86, (H - nameH) * 0.92, weight,tracking);
        drawTracked(ctx,number.value,W/2,nameH+(H-nameH)/2,size,tracking);
      }
    } else {
      const photoShare = pictures.length ? (lines.length ? 0.72 : 1) : 0;
      const top = pad;
      if (pictures.length) {
        const ph = (H - pad * 2) * photoShare;
        const each = (W - pad * 2) / pictures.length;
        pictures.forEach((p, i) => drawContain(ctx, p.image, pad + i * each, top, each, ph - (lines.length ? pad : 0)));
      }
      if (lines.length) {
        const y0 = pictures.length ? top + (H - pad * 2) * photoShare : pad;
        const avail = H - pad - y0;
        const arcFirst = area.layout === "arc" && !pictures.length && lines[0].value.length > 2;
        const lineH = avail / (lines.length + (arcFirst ? 0.6 : 0));
        let y = y0;
        lines.forEach((l, i) => {
          const share = i === 0 && lines.length > 1 ? 1.25 : 0.9;
          if (i === 0 && arcFirst) {
            const size = fitFont(ctx, l.value, font, W * 0.78, lineH * 1.2, weight,tracking);
            drawArc(ctx, l.value, W / 2, y + W * 0.9, W * 0.9 - size * 0.6, size, font, weight,tracking);
            y += lineH * 1.6;
            return;
          }
          const size=fitFont(ctx, l.value, font, W - pad * 2, lineH * 0.78 * share, weight,tracking);
          drawTracked(ctx,l.value,W/2,y+lineH/2,size,tracking);
          y += lineH;
        });
      }
    }
  }

  // Renders one area to a transparent canvas at `pxPerInch` (preview: small; production: the area's DPI).
  async function renderArea(template, area, values, images = {}, { pxPerInch = 100, layout = null, guides = false } = {}) {
    const W = Math.max(1, Math.round(area.widthIn * pxPerInch));
    const H = Math.max(1, Math.round(area.heightIn * pxPerInch));
    const canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext("2d");
    const { font, color } = styleFor(template, area, values);
    await ensureFont(font);
    const weight = FONT_WEIGHTS[font] || "700";
    const { texts, pictures } = areaContent(template, area, values, images);
    ctx.save();
    if (layout) {
      ctx.translate(W / 2 + layout.x * W, H / 2 + layout.y * H);
      ctx.rotate(((layout.rotation || 0) * Math.PI) / 180);
      ctx.scale(layout.scale || 1, layout.scale || 1);
      ctx.translate(-W / 2, -H / 2);
    }
    drawArtwork(ctx,area,texts,pictures,font,color,weight,W,H);
    ctx.restore();
    if (guides) {
      ctx.save();
      ctx.setLineDash([Math.max(4, W / 80), Math.max(4, W / 80)]);
      ctx.strokeStyle = "rgba(224,9,122,.55)";
      ctx.lineWidth = Math.max(1, W / 400);
      ctx.strokeRect(1, 1, W - 2, H - 2);
      ctx.restore();
    }
    return canvas;
  }

  // ---------- encryption & upload ----------
  const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  async function encrypt(blob) {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, await blob.arrayBuffer()));
    const out = { sealed, key: b64(raw), iv: b64(iv) };
    raw.fill(0);
    return out;
  }
  async function decrypt(sealed, keyB64, ivB64) {
    const key = await crypto.subtle.importKey("raw", unb64(keyB64), "AES-GCM", false, ["decrypt"]);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(ivB64) }, key, sealed));
  }
  async function jsonFetch(url, options = {}) {
    const res = await fetch(url, { credentials: "same-origin", ...options, headers: { ...(options.body && !(options.body instanceof Blob) && !(options.body instanceof Uint8Array) ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, details: data.details });
    return data;
  }
  // storage: "blob" (private Vercel Blob, presigned direct upload) or "local" (development).
  async function secureUpload(blob, { base, storage, prefix, finalize, body = {} }) {
    const { sealed, key, iv } = await encrypt(blob);
    let source;
    if (storage === "blob") {
      await loadScript("/studio/vendor/blob-upload.js");
      const uploaded = await window.VercelBlob.uploadPresigned(`customer/${prefix}/${crypto.randomUUID()}.bin`, new Blob([sealed], { type: "application/octet-stream" }), {
        access: "private", handleUploadUrl: `${base}/upload-token`, contentType: "application/octet-stream", multipart: sealed.length > 8 * 1024 * 1024
      });
      source = { url: uploaded.url };
    } else {
      const { key: localKey } = await jsonFetch(`${base}/upload-local`, { method: "POST", body: sealed, headers: { "Content-Type": "application/octet-stream" } });
      source = { localKey };
    }
    return jsonFetch(finalize, { method: "POST", body: JSON.stringify({ ...body, source, key, iv, fileName: body.fileName || blob.name || "file" }) });
  }

  // ---------- production formats ----------
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const canvasBlob = (canvas, type = "image/png", q) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't create the image."))), type, q));
  // PNG with a pHYs chunk so design software opens it at the right print size.
  async function pngWithDpi(canvas, dpi) {
    const png = new Uint8Array(await (await canvasBlob(canvas)).arrayBuffer());
    const ppm = Math.round(dpi / 0.0254);
    const chunk = new Uint8Array(21);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, 9); chunk.set([0x70, 0x48, 0x59, 0x73], 4); view.setUint32(8, ppm); view.setUint32(12, ppm); chunk[16] = 1;
    view.setUint32(17, crc32(chunk.subarray(4, 17)));
    const at = 8 + 25; // after the signature and IHDR
    const out = new Uint8Array(png.length + chunk.length);
    out.set(png.subarray(0, at)); out.set(chunk, at); out.set(png.subarray(at), at + chunk.length);
    return new Blob([out], { type: "image/png" });
  }
  async function deflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  // One-page PDF at the area's real size, the artwork as a lossless image with its transparency (SMask).
  async function pdfFromCanvas(canvas, widthIn, heightIn, { title = "Production file" } = {}) {
    const { width: w, height: h } = canvas;
    const rgba = canvas.getContext("2d").getImageData(0, 0, w, h).data;
    const rgb = new Uint8Array(w * h * 3);
    const alpha = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < w * h; i += 1, j += 4) { rgb[i * 3] = rgba[j]; rgb[i * 3 + 1] = rgba[j + 1]; rgb[i * 3 + 2] = rgba[j + 2]; alpha[i] = rgba[j + 3]; }
    const [rgbZ, alphaZ] = await Promise.all([deflate(rgb), deflate(alpha)]);
    const pw = (widthIn * 72).toFixed(2), ph = (heightIn * 72).toFixed(2);
    const enc = new TextEncoder();
    const parts = [];
    const offsets = [];
    let length = 0;
    const push = (chunk) => { const bytes = typeof chunk === "string" ? enc.encode(chunk) : chunk; parts.push(bytes); length += bytes.length; };
    const obj = (n, head, stream) => { offsets[n] = length; push(`${n} 0 obj\n${head}\n`); if (stream) { push("stream\n"); push(stream); push("\nendstream\n"); } push("endobj\n"); };
    push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    const content = enc.encode(`q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`);
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /TrimBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 6 0 R >>`);
    obj(4, `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /SMask 5 0 R /Length ${rgbZ.length} >>`, rgbZ);
    obj(5, `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${alphaZ.length} >>`, alphaZ);
    obj(6, `<< /Length ${content.length} >>`, content);
    obj(7, `<< /Title (${String(title).replace(/[()\\]/g, "")}) /Producer (Iconic Design Shoppe) >>`);
    const xref = length;
    push(`xref\n0 8\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 8 /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(parts, { type: "application/pdf" });
  }
  // Text-only areas as SVG at real size. Fonts are referenced by name (free Google Fonts), not embedded.
  function svgForArea(template, area, values) {
    const { texts } = areaContent(template, area, values, {});
    // Only areas made purely of text: an area with an uploaded image or a picture choice needs the PNG/PDF.
    const hasPicture = template.fields.some((f) => f.area === area.id && filled(values[f.id]) && (kindOf(f) === "upload" || f.options?.some((o) => o.value === values[f.id] && o.imageUrl)));
    if (hasPicture || !texts.length) return null;
    const { font, color } = styleFor(template, area, values);
    const W = area.widthIn * 96, H = area.heightIn * 96;
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    // Record the same measured drawing operations used for the canvas. Text remains editable.
    const measure=document.createElement("canvas").getContext("2d"), elements=[], stack=[];
    let state={font:"",textAlign:"center",fillStyle:color,strokeStyle:color,lineWidth:1,lineCap:"round",lineJoin:"round",transform:""},path="";
    const transform=()=>state.transform?' transform="'+state.transform.trim()+'"':"";
    const ctx={
      save(){stack.push({...state});},restore(){state=stack.pop();},
      translate(x,y){state.transform+=" translate("+x+" "+y+")";},
      rotate(a){state.transform+=" rotate("+(a*180/Math.PI)+")";},
      measureText(t){measure.font=state.font;measure.textAlign=state.textAlign;measure.textBaseline=state.textBaseline||"middle";return measure.measureText(t);},
      fillText(t,x,y){const size=state.font.match(/([0-9.]+)px/)?.[1]||12;
        elements.push('<text x="'+x+'" y="'+y+'" font-family="'+esc(font)+'" font-weight="'+(FONT_WEIGHTS[font]||700)+'" font-size="'+size+'" fill="'+esc(state.fillStyle)+'" text-anchor="'+(state.textAlign==="left"?"start":"middle")+'" dominant-baseline="central"'+transform()+'>'+esc(t)+'</text>');},
      beginPath(){path="";},moveTo(x,y){path+="M"+x+" "+y+" ";},lineTo(x,y){path+="L"+x+" "+y+" ";},
      bezierCurveTo(...p){path+="C"+p.join(" ")+" ";},
      ellipse(x,y,rx,ry){path+="M"+(x-rx)+" "+y+" A"+rx+" "+ry+" 0 1 0 "+(x+rx)+" "+y+" A"+rx+" "+ry+" 0 1 0 "+(x-rx)+" "+y+" Z";},
      stroke(){elements.push('<path d="'+path+'" fill="none" stroke="'+esc(state.strokeStyle)+'" stroke-width="'+state.lineWidth+'" stroke-linecap="'+state.lineCap+'" stroke-linejoin="'+state.lineJoin+'"'+transform()+'/>');}
    };
    for(const key of ["font","textAlign","textBaseline","fillStyle","strokeStyle","lineWidth","lineCap","lineJoin"])Object.defineProperty(ctx,key,{get:()=>state[key],set:v=>{state[key]=v;}});
    drawArtwork(ctx,area,texts,[],font,color,FONT_WEIGHTS[font]||"700",W,H);
    const body=elements.join("\n  ");
    const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${area.widthIn}in" height="${area.heightIn}in" viewBox="0 0 ${W} ${H}">\n  <title>${esc(area.label)}</title>\n  ${body}\n</svg>\n`;
    return new Blob([svg], { type: "image/svg+xml" });
  }

  // Unit-square corners, normalized to the actual photo. Reject crossed or degenerate quads.
  function validPhotoQuad(q) {
    if (!Array.isArray(q) || q.length !== 4 || q.some(p=>!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x<0 || p.x>1 || p.y<0 || p.y>1)) return false;
    return q.every((a,i)=>{const b=q[(i+1)%4],c=q[(i+2)%4];return (b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x)>=0.0001;});
  }
  function photoQuadBounds(q) {
    const xs=q.map(p=>p.x),ys=q.map(p=>p.y),x=Math.min(...xs),y=Math.min(...ys);
    return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y};
  }
  // Reset to an undistorted rectangle fitted inside the previous photo-space bounds.
  // The ratio must be measured in pixels, not normalized photo coordinates.
  function fitPhotoQuad(q, photoW, photoH, artW, artH) {
    if (!validPhotoQuad(q) || ![photoW,photoH,artW,artH].every(v=>Number.isFinite(v)&&v>0)) return null;
    const b=photoQuadBounds(q), ratio=(artW/artH)*(photoH/photoW);
    const w=Math.min(b.w,b.h*ratio),h=w/ratio;
    const x=b.x+(b.w-w)/2,y=b.y+(b.h-h)/2;
    const next=[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
    return validPhotoQuad(next)?next:null;
  }
  // Linked resize scales an existing quad uniformly, preserving its perspective and photo-space aspect.
  function resizePhotoQuad(q,key,value,locked=true) {
    if(!validPhotoQuad(q)||!["x","y","w","h"].includes(key)||!Number.isFinite(value))return null;
    const b=photoQuadBounds(q),clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
    const next={...b,[key]:value};
    if(locked&&(key==="w"||key==="h")) {
      const factor=clamp(value/b[key],Math.min(1,.01/b[key]),Math.min(1/b.w,1/b.h));
      next.w=b.w*factor;next.h=b.h*factor;
      next.x=b.x+(b.w-next.w)/2;next.y=b.y+(b.h-next.h)/2;
    }else{
      if(key==="w")next.w=clamp(next.w,.01,1);
      if(key==="h")next.h=clamp(next.h,.01,1);
    }
    next.x=clamp(next.x,0,1-next.w);next.y=clamp(next.y,0,1-next.h);
    const result=q.map(p=>({x:clamp(next.x+(p.x-b.x)/b.w*next.w,0,1),y:clamp(next.y+(p.y-b.y)/b.h*next.h,0,1)}));
    return validPhotoQuad(result)?result:null;
  }
  // Physical print dimensions stay within the existing production limits while retaining their ratio.
  function linkedPrintSize(width,height,key,value,locked=true) {
    if(![width,height,value].every(Number.isFinite)||width<.25||height<.25||value<.25||value>60||!["w","h"].includes(key))return null;
    let w=key==="w"?value:width,h=key==="h"?value:height;
    if(locked) {
      const scale=Math.max(.25/width,.25/height,Math.min(value/(key==="w"?width:height),60/width,60/height));
      w=width*scale;h=height*scale;
    }
    return {w:Math.round(w*1000)/1000,h:Math.round(h*1000)/1000};
  }

  function perspectiveMatrix(q, photoW, photoH, artW, artH) {
    if (!validPhotoQuad(q) || ![photoW,photoH,artW,artH].every(v=>Number.isFinite(v)&&v>0)) return null;
    const [p0,p1,p2,p3]=q.map(p=>({x:p.x*photoW,y:p.y*photoH}));
    const sx=p0.x-p1.x+p2.x-p3.x, sy=p0.y-p1.y+p2.y-p3.y;
    const dx1=p1.x-p2.x,dx2=p3.x-p2.x,dy1=p1.y-p2.y,dy2=p3.y-p2.y;
    const det=dx1*dy2-dx2*dy1;
    if(Math.abs(det)<1e-9)return null;
    const g=(sx*dy2-dx2*sy)/det, h=(dx1*sy-sx*dy1)/det;
    const a=p1.x-p0.x+g*p1.x,b=p3.x-p0.x+h*p3.x,d=p1.y-p0.y+g*p1.y,e=p3.y-p0.y+h*p3.y;
    return [a/artW,d/artW,0,g/artW,b/artH,e/artH,0,h/artH,0,0,1,0,p0.x,p0.y,0,1];
  }

  // ---------- previews on the product ----------
  async function engineReady() {
    if (window.StudioMockup) return;
    await loadScript("/studio/design-tools.js");
    await loadScript("/studio/mockup-engine.js");
  }
  // Mockup Generator template (realistic) when there is one for this view and color, else the photo + area box.
  async function previewCanvas({ config, view, color, colorHex, photoUrl, areaCanvases, maxSide = 900 }) {
    const areasHere = config.template.areas.filter((a) => (a.view || "front") === view && areaCanvases[a.id]);
    // A hand-aligned perspective is calibrated to a specific finished photo, not a blank supplier template.
    const photo = (config.perspectivePhotos || []).find(p=>areasHere.length && areasHere.every(a=>String(a.photoMockupId)===p.id && validPhotoQuad(a.photoQuad)) && (!p.color || !color || String(p.color).toLowerCase()===String(color).toLowerCase()));
    if(photo) {
      try {
        const base=await loadImage(photo.url).catch(()=>loadImage(photo.url,false));
        await engineReady();
        const W=Math.min(maxSide,base.naturalWidth),H=Math.max(1,Math.round(W*base.naturalHeight/base.naturalWidth));
        const c=document.createElement("canvas");c.width=W;c.height=H;
        const ctx=c.getContext("2d");ctx.drawImage(base,0,0,W,H);
        const areas=areasHere.filter(a=>String(a.photoMockupId)===photo.id && validPhotoQuad(a.photoQuad));
        for(const a of areas) {
          const pts=a.photoQuad.map(p=>({x:p.x*W,y:p.y*H}));
          window.StudioMockup.meshDraw(ctx,areaCanvases[a.id],window.StudioMockup.homography(pts),20);
        }
        return {canvas:c,mode:"overlay"};
      } catch { /* unavailable calibrated image: use the existing preview fallback */ }
    }
    const candidates = config.views.filter((v) => (v.view || "front") === view);
    const tpl = candidates.find((v) => String(v.color || "").toLowerCase() === String(color || "").toLowerCase()) || candidates.find((v) => v.template.settings?.productColor?.enabled) || null;
    if (tpl && areasHere.length) {
      try {
        await engineReady();
        const area = areasHere[0];
        const layers = (tpl.template.settings.layers || []);
        const layer = layers.find((l) => String(l.placement || "").toLowerCase() === area.placement) || layers[0];
        const designUrl = URL.createObjectURL(await canvasBlob(areaCanvases[area.id]));
        try {
          const result = await window.StudioMockup.render({ template: { ...tpl.template, settings: { ...tpl.template.settings, layers: [layer] } }, design: { image_url: designUrl }, color, colorHex, effect: { effect: config.method } }, { maxSide, preview: true });
          return { canvas: result.canvas, mode: result.mode };
        } finally { URL.revokeObjectURL(designUrl); }
      } catch { /* fall through to the simple preview */ }
    }
    let base = null;
    if (photoUrl) base = await loadImage(photoUrl).catch(() => loadImage(photoUrl, false).catch(() => null));
    const W = base ? Math.min(maxSide, base.naturalWidth) : maxSide;
    const H = base ? Math.round(W * (base.naturalHeight / base.naturalWidth)) : maxSide;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    if (base) ctx.drawImage(base, 0, 0, W, H); else { ctx.fillStyle = "#EAF2FA"; ctx.fillRect(0, 0, W, H); }
    for (const area of areasHere.length ? areasHere : config.template.areas.filter((a) => (a.view || "front") === view)) {
      const b = area.box;
      const x = b.x * W, y = b.y * H, w = b.w * W, h = b.h * H;
      if (areaCanvases[area.id]) drawContain(ctx, areaCanvases[area.id], x, y, w, h);
      ctx.save(); ctx.setLineDash([6, 6]); ctx.strokeStyle = "rgba(224,9,122,.45)"; ctx.strokeRect(x, y, w, h); ctx.restore();
    }
    return { canvas: c, mode: "overlay" };
  }

  // ---------- customer customizer ----------
  let statusPromise = null;
  function status() {
    if (!statusPromise) statusPromise = jsonFetch(`${API}/status`).catch(() => ({ enabled: false }));
    return statusPromise;
  }

  // Called by the storefront when a product opens. Adds a "Personalize" button when the product supports it.
  async function attach(product, hooks) {
    const host = hooks.mount;
    host.querySelector(".personalize-entry")?.remove();
    const st = await status();
    if (!st.enabled) return;
    let config;
    try { config = await jsonFetch(`${API}/product?id=${encodeURIComponent(product.id)}`); } catch { return; }
    const required = config.template.fields.some((f) => f.required);
    const button = el("button", { class: "button button-pink personalize-open", type: "button", text: required ? "Personalize it" : "Add personalization" });
    button.addEventListener("click", () => open(product, config, hooks));
    host.append(el("div", { class: "personalize-entry" },
      config.preview ? el("p", { class: "personalize-preview-note", text: "Owner preview: customers can't see personalization yet." }) : null,
      button));
    hooks.setPlainAddVisible(!required);
  }

  function open(product, config, hooks) {
    const t = config.template;
    const state = { values: {}, files: {}, images: {}, layout: {}, quantity: 1, wantsProof: false, rights: false, spelling: false, view: t.areas[0]?.view || "front", price: null, busy: false };
    for (const f of t.fields) if (f.default) state.values[f.id] = f.default;
    const colors = [...new Set(config.variants.map((v) => v.color).filter(Boolean))];
    const sizes = [...new Set(config.variants.map((v) => v.size).filter(Boolean))];
    state.color = colors[0] || null;
    state.size = sizes[0] || null;
    const views = [...new Set([...t.areas.map((a) => a.view || "front")])];

    const dialog = el("dialog", { class: "personalize-dialog", "aria-labelledby": "pz-title" });
    const previewImg = el("canvas", { class: "pz-canvas", "aria-label": "Preview of your personalization" });
    const previewNote = el("p", { class: "pz-note" });
    const viewTabs = el("div", { class: "pz-views", role: "tablist" });
    const form = el("div", { class: "pz-form" });
    const priceBox = el("div", { class: "pz-price", "aria-live": "polite" });
    const errorsBox = el("div", { class: "pz-errors", role: "alert" });
    const reviewBox = el("div", { class: "pz-review", hidden: true });
    const nextBtn = el("button", { class: "button button-navy", type: "button", text: "Review personalization" });
    const backBtn = el("button", { class: "button button-ghost", type: "button", text: "Edit", hidden: true });
    const addBtn = el("button", { class: "button button-pink", type: "button", text: "Add to bag", hidden: true });
    const close = el("button", { class: "close-button pz-close", type: "button", "aria-label": "Close personalization", text: "×" });
    const bulkLink = el("button", { class: "pz-link", type: "button", text: "Ordering for a team or group? Upload a spreadsheet" });

    const variantFor = () => config.variants.find((v) => (!colors.length || v.color === state.color) && (!sizes.length || v.size === state.size));
    const photoFor = () => {
      const variant = product.variants.find((v) => v.id === variantFor()?.base);
      return variant?.image || product.image;
    };

    // ---- fields ----
    function visible(f) {
      const c = f.condition;
      if (!c) return true;
      const v = state.values[c.field];
      if (c.op === "filled") return filled(v);
      if (c.op === "empty") return !filled(v);
      if (c.op === "in") return (Array.isArray(c.value) ? c.value : [c.value]).includes(String(v));
      if (c.op === "not_equals") return String(v ?? "") !== String(c.value);
      return String(v === true ? "true" : v ?? "") === String(c.value);
    }
    function fieldControl(f) {
      const kind = kindOf(f);
      const id = `pz-${f.id}`;
      const label = el("label", { for: id, class: "pz-label" }, f.label, f.required ? el("span", { class: "pz-req", "aria-hidden": "true", text: " *" }) : el("span", { class: "pz-opt", text: " (optional)" }));
      const help = f.instructions ? el("p", { class: "pz-help", id: `${id}-help`, text: f.instructions }) : null;
      const set = (v) => { state.values[f.id] = v; changed(); };
      let control;
      if (kind === "text" || kind === "number" || kind === "year") {
        const multiline = (f.lines || 1) > 1;
        control = el(multiline ? "textarea" : "input", { id, class: "pz-input", ...(multiline ? { rows: f.lines } : { type: "text" }), maxlength: kind === "text" ? f.maxLength * (multiline ? 1 : 1) + (multiline ? f.lines : 0) : 4, inputmode: kind === "text" ? null : "numeric", placeholder: f.placeholder || null, autocomplete: "off", spellcheck: kind === "text" ? "true" : "false", "aria-describedby": help ? `${id}-help` : null });
        control.value = state.values[f.id] || "";
        const counter = kind === "text" ? el("span", { class: "pz-count", text: `${control.value.length}/${f.maxLength}` }) : null;
        control.addEventListener("input", () => { if (counter) counter.textContent = `${control.value.replace(/\n/g, "").length}/${f.maxLength}`; set(f.uppercase ? control.value.toUpperCase() : control.value); if (f.uppercase) control.value = control.value.toUpperCase(); });
        return el("div", { class: "pz-field" }, label, help, control, counter);
      }
      if (kind === "date") {
        control = el("input", { id, class: "pz-input", type: "date" });
        control.value = state.values[f.id] || "";
        control.addEventListener("change", () => set(control.value));
        return el("div", { class: "pz-field" }, label, help, control);
      }
      if (kind === "font") {
        control = el("div", { class: "pz-fonts", role: "radiogroup", "aria-label": f.label });
        for (const [category,options] of groupFontOptions(f.options)) {
          control.append(el("div",{class:"pz-font-category",style:{flexBasis:"100%",fontSize:".78rem",fontWeight:"600",marginTop:".35rem"},text:category}));
          for (const o of options) {
            ensureFont(o.value);
            const b = el("button", { type: "button", class: `pz-font${state.values[f.id] === o.value ? " is-on" : ""}`, role: "radio", "aria-checked": String(state.values[f.id] === o.value), style: { fontFamily: `"${o.value}", Georgia, serif` }, text: o.label + (o.price ? ` +${money(o.price)}` : "") });
            b.addEventListener("click", () => { set(o.value); render(); });
            control.append(b);
          }
        }
        return el("div", { class: "pz-field" }, el("p", { class: "pz-label" }, f.label, f.required ? " *" : ""), help, control);
      }
      if (kind === "color" || f.type === "swatches") {
        control = el("div", { class: "pz-swatches", role: "radiogroup", "aria-label": f.label });
        for (const o of f.options) {
          const b = el("button", { type: "button", class: `pz-swatch${state.values[f.id] === o.value ? " is-on" : ""}`, role: "radio", "aria-checked": String(state.values[f.id] === o.value), title: o.label, "aria-label": o.label, style: { background: o.hex || "#ccc" } });
          b.addEventListener("click", () => { set(o.value); render(); });
          control.append(b);
        }
        const chosen = f.options.find((o) => o.value === state.values[f.id]);
        return el("div", { class: "pz-field" }, el("p", { class: "pz-label" }, f.label, chosen ? el("span", { class: "pz-opt", text: `: ${chosen.label}` }) : null), help, control);
      }
      if (f.type === "radio" || f.type === "design_choice" || f.type === "image_choice") {
        control = el("div", { class: f.type === "radio" ? "pz-radios" : "pz-tiles", role: "radiogroup", "aria-label": f.label });
        for (const o of f.options) {
          const on = state.values[f.id] === o.value;
          const b = el("button", { type: "button", class: `pz-tile${on ? " is-on" : ""}`, role: "radio", "aria-checked": String(on) },
            o.imageUrl ? el("img", { src: o.imageUrl, alt: "", loading: "lazy" }) : null, el("span", { text: o.label + (o.price ? ` +${money(o.price)}` : "") }));
          b.addEventListener("click", () => { set(o.value); render(); });
          control.append(b);
        }
        return el("div", { class: "pz-field" }, el("p", { class: "pz-label" }, f.label, f.required ? " *" : ""), help, control);
      }
      if (kind === "choice") {
        control = el("select", { id, class: "pz-input" }, el("option", { value: "", text: f.required ? "Choose…" : "None" }), f.options.map((o) => el("option", { value: o.value, text: o.label + (o.price ? ` (+${money(o.price)})` : "") })));
        control.value = state.values[f.id] || "";
        control.addEventListener("change", () => set(control.value));
        return el("div", { class: "pz-field" }, label, help, control);
      }
      if (kind === "boolean") {
        control = el("input", { id, type: "checkbox", checked: state.values[f.id] === true });
        control.addEventListener("change", () => set(control.checked));
        return el("div", { class: "pz-field pz-check" }, el("label", { for: id }, control, ` ${f.label}${f.price ? ` (+${money(f.price)})` : ""}`), help);
      }
      if (kind === "upload") {
        const accept = f.allowed.map((a) => ({ png: ".png,image/png", jpg: ".jpg,.jpeg,image/jpeg", svg: ".svg,image/svg+xml", pdf: ".pdf,application/pdf" })[a]).join(",");
        control = el("input", { id, type: "file", accept, class: "pz-file" });
        const info = el("div", { class: "pz-upload-info", "aria-live": "polite" });
        const showInfo = () => {
          const file = state.files[f.id];
          put(info, ...(file ? [
            el("p", { class: "pz-ok", text: `Uploaded ${file.name}${file.width ? ` · ${file.width}×${file.height}px` : ""}${file.effectiveDpi ? ` · about ${file.effectiveDpi} DPI at full size` : ""}` }),
            ...(file.checks?.warnings || []).map((w) => el("p", { class: "pz-warn", text: w }))
          ] : []));
        };
        control.addEventListener("change", async () => {
          const file = control.files[0];
          if (!file) return;
          if (file.size > f.maxMB * 1024 * 1024) { put(info, el("p", { class: "pz-bad", text: `Files can be up to ${f.maxMB} MB.` })); return; }
          put(info, el("p", { class: "pz-muted", text: "Uploading securely…" }));
          try {
            const { file: saved } = await secureUpload(file, { base: API, storage: config.storage, prefix: "incoming", finalize: `${API}/files`, body: { role: "original", productId: config.productGid, fieldId: f.id, fileName: file.name } });
            state.files[f.id] = { ...saved, name: file.name };
            state.values[f.id] = saved.id;
            const url = URL.createObjectURL(file);
            state.images[f.id] = saved.format === "pdf" ? null : await loadImage(url, false).catch(() => null);
            showInfo();
            changed();
          } catch (error) {
            put(info, el("p", { class: "pz-bad", text: error.message }));
            delete state.files[f.id]; delete state.values[f.id];
            control.value = "";
            changed();
          }
        });
        showInfo();
        const area = t.areas.find((a) => a.id === f.area);
        const adjust = area?.allowTransform && f.allowTransform ? transformControls(area) : null;
        return el("div", { class: "pz-field" }, label, help, el("p", { class: "pz-help", text: `${f.allowed.map((a) => a.toUpperCase()).join(", ")} · up to ${f.maxMB} MB. Kept private and encrypted.` }), control, info, adjust);
      }
      return null;
    }
    function transformControls(area) {
      const l = state.layout[area.id] || (state.layout[area.id] = { x: 0, y: 0, scale: 1, rotation: 0 });
      const slider = (key, label, min, max, step) => {
        const input = el("input", { type: "range", min, max, step, value: l[key], "aria-label": label });
        input.addEventListener("input", () => { l[key] = Number(input.value); render(); });
        return el("label", { class: "pz-slider" }, el("span", { text: label }), input);
      };
      return el("details", { class: "pz-adjust" }, el("summary", { text: "Adjust position, size and rotation" }),
        slider("scale", "Size", 0.4, 1.6, 0.02), slider("rotation", "Rotate", -45, 45, 1), slider("x", "Left / right", -0.3, 0.3, 0.01), slider("y", "Up / down", -0.3, 0.3, 0.01));
    }

    function buildForm() {
      const product_ = [];
      if (colors.length > 1) {
        const sel = el("select", { class: "pz-input", id: "pz-color" }, colors.map((c) => el("option", { value: c, text: c })));
        sel.value = state.color;
        sel.addEventListener("change", () => { state.color = sel.value; changed(); });
        product_.push(el("div", { class: "pz-field" }, el("label", { for: "pz-color", class: "pz-label", text: "Color" }), sel));
      }
      if (sizes.length > 1) {
        const sel = el("select", { class: "pz-input", id: "pz-size" }, sizes.map((c) => el("option", { value: c, text: c })));
        sel.value = state.size;
        sel.addEventListener("change", () => { state.size = sel.value; changed(); });
        product_.push(el("div", { class: "pz-field" }, el("label", { for: "pz-size", class: "pz-label", text: "Size" }), sel));
      }
      const qty = el("input", { id: "pz-qty", class: "pz-input pz-qty", type: "number", min: 1, max: t.settings?.maxQuantity || 50, value: state.quantity, inputmode: "numeric" });
      qty.addEventListener("change", () => { state.quantity = Math.max(1, Math.min(t.settings?.maxQuantity || 50, Math.round(Number(qty.value) || 1))); qty.value = state.quantity; changed(); });
      product_.push(el("div", { class: "pz-field" }, el("label", { for: "pz-qty", class: "pz-label", text: "Quantity (same personalization)" }), qty));
      const groups = t.areas.map((area) => {
        const fields = t.fields.filter((f) => f.area === area.id && visible(f)).map(fieldControl).filter(Boolean);
        return fields.length ? el("fieldset", { class: "pz-group" }, el("legend", { text: area.label }), fields) : null;
      });
      const globals = t.fields.filter((f) => !f.area && visible(f)).map(fieldControl).filter(Boolean);
      const proof = t.proof === "optional" ? (() => {
        const box = el("input", { type: "checkbox", id: "pz-proof", checked: state.wantsProof });
        box.addEventListener("change", () => { state.wantsProof = box.checked; changed(); });
        return el("div", { class: "pz-field pz-check" }, el("label", { for: "pz-proof" }, box, " Email me a proof to approve before it's made"));
      })() : t.proof === "required" ? el("p", { class: "pz-help", text: "We'll send you a proof to approve before we make it." }) : null;
      put(form, 
        t.settings?.intro ? el("p", { class: "pz-intro", text: t.settings.intro }) : null,
        el("div", { class: "pz-row" }, product_), ...groups, globals.length ? el("fieldset", { class: "pz-group" }, el("legend", { text: "Style" }), globals) : null, proof,
        el("p", { class: "pz-help", text: `${config.methodLabel}. Previews are a guide: colors and placement may vary slightly on the finished piece.` }), bulkLink);
    }

    // ---- preview & price ----
    let renderTimer = null;
    let renderSeq = 0;
    function render() {
      clearTimeout(renderTimer);
      renderTimer = setTimeout(async () => {
        const seq = ++renderSeq;
        const areaCanvases = {};
        for (const area of t.areas) {
          const { texts, pictures } = areaContent(t, area, state.values, state.images);
          if (texts.length || pictures.length) areaCanvases[area.id] = await renderArea(t, area, state.values, state.images, { pxPerInch: 80, layout: state.layout[area.id] || null });
        }
        const colorHex = null;
        const { canvas, mode } = await previewCanvas({ config, view: state.view, color: state.color, colorHex, photoUrl: photoFor(), areaCanvases, maxSide: 900 });
        if (seq !== renderSeq) return;
        previewImg.width = canvas.width; previewImg.height = canvas.height;
        previewImg.getContext("2d").drawImage(canvas, 0, 0);
        previewNote.textContent = mode === "overlay" ? "Preview: shows placement and wording, not a photograph." : `Preview (${mode === "simulated" ? "simulated" : "enhanced"} effect): a close guide, not a photograph.`;
      }, 120);
    }
    let priceTimer = null;
    function refreshPrice() {
      clearTimeout(priceTimer);
      priceTimer = setTimeout(async () => {
        const variant = variantFor();
        if (!variant) { put(priceBox, el("p", { class: "pz-bad", text: "That color and size isn't available." })); return; }
        try {
          const r = await jsonFetch(`${API}/price`, { method: "POST", body: JSON.stringify({ productId: config.productGid, variantId: variant.base, values: state.values, quantity: state.quantity, wantsProof: state.wantsProof, rightsConfirmed: true }) });
          state.price = r;
          const base = product.variants.find((v) => v.id === variant.base)?.price ?? product.price;
          const each = base + (r.charges?.perItem || 0);
          put(priceBox, 
            el("p", { class: "pz-total" }, el("strong", { text: money(each * state.quantity) }), state.quantity > 1 ? el("span", { text: ` (${money(each)} each)` }) : null),
            el("ul", { class: "pz-lines" }, el("li", { text: `${product.title}: ${money(base)}` }), (r.charges?.lines || []).map((l) => el("li", { text: `${l.label}: ${l.basis === "per_order" ? `${money(l.amount)} once` : `+${money(l.amount)}`}${l.tier ? ` (${l.tier})` : ""}` }))),
            r.charges?.free ? el("p", { class: "pz-ok", text: "Personalization is free on this item." }) : null);
          showErrors(r.errors || [], r.warnings || []);
        } catch (error) { put(priceBox, el("p", { class: "pz-bad", text: error.message })); }
      }, 250);
    }
    function showErrors(errors, warnings) {
      put(errorsBox, ...errors.filter((e) => e.field !== "_rights").map((e) => el("p", { class: "pz-bad", text: e.message })), ...warnings.map((w) => el("p", { class: "pz-warn", text: w.message })));
    }
    function changed() {
      const before = form.querySelectorAll(".pz-field").length;
      const active = document.activeElement?.id;
      buildForm();
      if (active && form.querySelector(`#${CSS.escape(active)}`)) {
        const node = form.querySelector(`#${CSS.escape(active)}`);
        node.focus();
        if (typeof node.setSelectionRange === "function" && node.type !== "number" && node.type !== "date") node.setSelectionRange(node.value.length, node.value.length);
      }
      void before;
      render();
      refreshPrice();
    }
    function buildViews() {
      put(viewTabs, ...(views.length > 1 ? views.map((v) => {
        const b = el("button", { type: "button", role: "tab", class: `pz-view${state.view === v ? " is-on" : ""}`, "aria-selected": String(state.view === v), text: v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) });
        b.addEventListener("click", () => { state.view = v; buildViews(); render(); });
        return b;
      }) : []));
    }

    // ---- review & add to bag ----
    function review() {
      const r = state.price;
      if (!r?.ok) { showErrors(r?.errors?.length ? r.errors : [{ message: "Please complete the required fields." }], []); return; }
      const rows = t.fields.filter((f) => filled(state.values[f.id]) && visible(f)).map((f) => {
        const v = state.values[f.id];
        const kind = kindOf(f);
        const shown = kind === "upload" ? state.files[f.id]?.name : f.options ? f.options.find((o) => o.value === v)?.label : kind === "date" ? formatDate(v) : kind === "boolean" ? "Yes" : v;
        return el("li", {}, el("span", { text: `${f.label}: ` }), el("strong", { text: String(shown).replace(/\n/g, " / ") }));
      });
      const uploads = t.fields.some((f) => kindOf(f) === "upload" && filled(state.values[f.id]));
      const spelling = el("input", { type: "checkbox", id: "pz-spelling" });
      const rights = uploads ? el("input", { type: "checkbox", id: "pz-rights" }) : null;
      const sync = () => { addBtn.disabled = !spelling.checked || (rights && !rights.checked) || state.busy; };
      spelling.addEventListener("change", sync);
      rights?.addEventListener("change", sync);
      put(reviewBox, 
        el("h3", { text: "Review your personalization" }),
        el("ul", { class: "pz-summary" }, colors.length > 1 ? el("li", {}, el("span", { text: "Color: " }), el("strong", { text: state.color })) : null, sizes.length > 1 ? el("li", {}, el("span", { text: "Size: " }), el("strong", { text: state.size })) : null, el("li", {}, el("span", { text: "Quantity: " }), el("strong", { text: String(state.quantity) })), rows),
        el("p", { class: "pz-help", text: "Personalized items are made just for you, so please check spelling, dates and numbers carefully." }),
        el("div", { class: "pz-field pz-check" }, el("label", { for: "pz-spelling" }, spelling, " I've checked the spelling and details")),
        rights ? el("div", { class: "pz-field pz-check" }, el("label", { for: "pz-rights" }, rights, ` ${t.settings?.rightsText || "I own this artwork or have permission to use it."}`)) : null);
      form.hidden = true; bulkLink.hidden = true; reviewBox.hidden = false; nextBtn.hidden = true; backBtn.hidden = false; addBtn.hidden = false;
      state.rightsBox = rights;
      sync();
    }
    async function savePreviewFile() {
      try {
        const blob = await canvasBlob(previewImg, "image/jpeg", 0.85);
        const { file } = await secureUpload(blob, { base: API, storage: config.storage, prefix: "incoming", finalize: `${API}/files`, body: { role: "preview", fileName: "preview.jpg" } });
        return file.id;
      } catch { return null; } // e.g. a product photo that can't be exported: the order still works without it
    }
    async function addToBag() {
      state.busy = true; addBtn.disabled = true; addBtn.textContent = "Adding…";
      try {
        const variant = variantFor();
        const previewFileId = await savePreviewFile();
        const created = await jsonFetch(API, { method: "POST", body: JSON.stringify({ productId: config.productGid, variantId: variant.base, values: state.values, quantity: state.quantity, wantsProof: state.wantsProof, rightsConfirmed: Boolean(state.rightsBox?.checked) || !state.rightsBox, layout: state.layout, previewFileId }) });
        await hooks.addLines(created.cartLines);
        dialog.close();
        hooks.toast?.(`${product.title} (personalized) added to your bag`);
      } catch (error) {
        showErrors([{ message: error.message }], []);
        if (error.details?.errors) showErrors(error.details.errors, error.details.warnings || []);
      } finally { state.busy = false; addBtn.textContent = "Add to bag"; addBtn.disabled = false; }
    }

    // ---- spreadsheet (team / group) orders ----
    function bulkPanel() {
      const heads = t.fields.filter((f) => !["upload"].includes(kindOf(f))).map((f) => (/^(size|colou?r|quantity|qty)$/i.test(f.label.trim()) ? `Text ${f.label}` : f.label));
      const sample = [...heads, ...(sizes.length > 1 ? ["Size"] : []), ...(colors.length > 1 ? ["Color"] : []), "Quantity"].join(",");
      const area = el("textarea", { class: "pz-input", rows: 8, placeholder: `${sample}\n…`, "aria-label": "Spreadsheet rows (CSV)" });
      const file = el("input", { type: "file", accept: ".csv,.tsv,.txt,text/csv", "aria-label": "Upload a CSV file" });
      const out = el("div", { class: "pz-bulk-out", "aria-live": "polite" });
      const check = el("button", { class: "button button-navy", type: "button", text: "Check my list" });
      const template = el("a", { class: "pz-link", href: URL.createObjectURL(new Blob([`${sample}\n`], { type: "text/csv" })), download: "personalization-list.csv", text: "Download a blank spreadsheet (CSV)" });
      file.addEventListener("change", async () => { area.value = await file.files[0]?.text() || ""; });
      let preview = null;
      check.addEventListener("click", async () => {
        put(out, el("p", { class: "pz-muted", text: "Checking…" }));
        try {
          preview = await jsonFetch(`${API}/bulk`, { method: "POST", body: JSON.stringify({ productId: config.productGid, csv: area.value, color: state.color, size: sizes.length > 1 ? null : state.size }) });
          const s = preview.summary;
          const table = el("table", { class: "pz-table" }, el("thead", {}, el("tr", {}, ["Row", ...s.columns.map((c) => t.fields.find((f) => f.id === c)?.label || c), "Size", "Qty", ""].map((h) => el("th", { text: h })))),
            el("tbody", {}, preview.rows.map((r) => el("tr", { class: r.issues.length ? "is-bad" : "" }, el("td", { text: r.row }), s.columns.map((c) => el("td", { text: r.values[c] ?? "" })), el("td", { text: r.size || "" }), el("td", { text: r.quantity ?? "" }), el("td", { text: r.issues.join(" ") || "✓" })))));
          const add = el("button", { class: "button button-pink", type: "button", text: `Add ${s.quantity} items to bag`, disabled: s.invalid > 0 });
          add.addEventListener("click", async () => {
            add.disabled = true;
            try {
              const done = await jsonFetch(`${API}/bulk`, { method: "POST", body: JSON.stringify({ productId: config.productGid, csv: area.value, color: state.color, size: sizes.length > 1 ? null : state.size, confirm: true }) });
              await hooks.addLines(done.cartLines);
              dialog.close();
              hooks.toast?.(`${s.quantity} personalized items added to your bag`);
            } catch (error) { out.append(el("p", { class: "pz-bad", text: error.message })); add.disabled = false; }
          });
          put(out, el("p", {}, `${s.rows} rows · ${s.quantity} items`, s.tier ? ` · ${s.tier.percentOff}% off personalization for ${s.tier.minQty}+` : "", s.invalid ? el("strong", { class: "pz-bad", text: ` · ${s.invalid} row${s.invalid === 1 ? "" : "s"} need fixing` }) : ""),
            s.unmatched.length ? el("p", { class: "pz-warn", text: `Ignored columns: ${s.unmatched.join(", ")}` }) : null, el("div", { class: "pz-table-wrap" }, table), add);
        } catch (error) { put(out, el("p", { class: "pz-bad", text: error.message })); }
      });
      return el("div", { class: "pz-bulk" }, el("h3", { text: "Team & group orders" }),
        el("p", { class: "pz-help", text: `One row per item. Columns: ${sample}. Rows can have different names, numbers and sizes${colors.length > 1 ? `; color: ${state.color}` : ""}.` }),
        template, file, area, check, out);
    }
    bulkLink.addEventListener("click", () => {
      put(form, bulkPanel());
      bulkLink.hidden = true;
      nextBtn.hidden = true;
    });

    nextBtn.addEventListener("click", review);
    backBtn.addEventListener("click", () => { form.hidden = false; reviewBox.hidden = true; nextBtn.hidden = false; backBtn.hidden = true; addBtn.hidden = true; bulkLink.hidden = false; buildForm(); });
    addBtn.addEventListener("click", addToBag);
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove());
    dialog.append(close,
      el("div", { class: "pz-layout" },
        el("div", { class: "pz-stage" }, viewTabs, el("div", { class: "pz-canvas-wrap" }, previewImg), previewNote),
        el("div", { class: "pz-side" },
          el("p", { class: "eyebrow", text: "Personalize" }), el("h2", { id: "pz-title", text: product.title }),
          config.preview ? el("p", { class: "personalize-preview-note", text: "Owner preview: customers can't see this yet." }) : null,
          form, reviewBox, errorsBox, priceBox,
          el("div", { class: "pz-actions" }, backBtn, nextBtn, addBtn))));
    document.body.append(dialog);
    hooks.beforeOpen?.();
    dialog.showModal();
    buildViews();
    buildForm();
    render();
    refreshPrice();
    return dialog;
  }

  window.IconicPersonalize = { status, attach, open, renderArea, secureUpload, decrypt, pngWithDpi, pdfFromCanvas, svgForArea, ensureFont, loadScript, formatDate, areaContent, styleFor, canvasBlob, previewCanvas, kindOf, validPhotoQuad, perspectiveMatrix, fitPhotoQuad, resizePhotoQuad, linkedPrintSize, groupFontOptions, stackedMonogramLayout, MONOGRAM_STYLES, MONOGRAM_FONTS, GEOMETRIC_MONOGRAMS, ORNAMENT_STYLES, trackedMetrics, ornamentGeometry, drawArtwork };
})();
