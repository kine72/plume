// PlumePDF — éditeur PDF 100 % navigateur (pdf.js pour l'affichage, pdf-lib pour l'export)
import * as pdfjsLib from './lib/pdf.min.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./lib/pdf.worker.min.mjs', import.meta.url).href;
const STD_FONTS_URL = new URL('./lib/standard_fonts/', import.meta.url).href;

const { PDFDocument, StandardFonts, rgb, degrees, pushGraphicsState, popGraphicsState,
        concatTransformationMatrix, BlendMode, LineCapStyle, PDFName, PDFDict, PDFRef, PDFArray,
        PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFObjectCopier } = window.PDFLib;

/* ------------------------------------------------------------------ état */
const S = {
  sources: [],          // {name, bytes, pdf}
  pages: [],            // {id, src, idx, view, baseRot, rot, objects:[]}
  zoom: 1.25,
  tool: 'select',
  sel: null,            // id objet sélectionné
  editing: null,        // id zone de texte en cours d'édition
  current: 0,           // index page courante
  fileName: '', fileHandle: null, dirty: false,
  forms: {},            // src -> {nomDuChamp: valeur} (seulement les champs modifiés)
  flatten: false,       // aplatir le formulaire à l'enregistrement
};
const IMAGES = {};      // imgId -> {dataUrl, bytes, mime, w, h}
let hist = [], hi = -1, clipboard = null;
const DPR = Math.min(window.devicePixelRatio || 1, 2);
const uid = () => Math.random().toString(36).slice(2, 10);
const $ = (s) => document.querySelector(s);
const clone = (o) => JSON.parse(JSON.stringify(o));

const DEF = {
  text: { font: 'helv', size: 12, bold: false, italic: false, color: '#000000', align: 'left', bg: null, border: null, borderW: 1, lh: 1.2, pad: 2 },
  highlight: { color: '#fde047', opacity: 0.45 },
  underline: { stroke: '#dc2626', strokeW: 1.2 },
  strike: { stroke: '#dc2626', strokeW: 1.2 },
  rect: { stroke: '#dc2626', strokeW: 2, fill: null, opacity: 1 },
  ellipse: { stroke: '#dc2626', strokeW: 2, fill: null, opacity: 1 },
  line: { stroke: '#dc2626', strokeW: 2 },
  arrow: { stroke: '#dc2626', strokeW: 2 },
  ink: { stroke: '#1d4ed8', strokeW: 2, opacity: 1 },
  cover: { color: '#ffffff' },
};
const TOOL_NAMES = { select: 'Sélection', edittext: 'Modifier texte', text: 'Zone de texte', highlight: 'Surligneur', underline: 'Soulignement', strike: 'Texte barré', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Ligne', arrow: 'Flèche', ink: 'Crayon', cover: 'Cache' };
const DRAW_TOOLS = ['highlight', 'underline', 'strike', 'rect', 'ellipse', 'line', 'arrow', 'ink', 'cover'];

/* ------------------------------------------------------------------ polices */
const fontkit = window.fontkit;
const FONT_CSS = {
  helv: 'Arial, Helvetica, "Liberation Sans", sans-serif',
  times: '"Times New Roman", Times, "Liberation Serif", serif',
  cour: '"Courier New", Courier, "Liberation Mono", monospace',
};
const FONT_LABEL = { helv: 'Helvetica / Arial (standard)', times: 'Times (standard)', cour: 'Courier (standard)' };
const FONT_METRICS = { helv: [0.905, 0.212], times: [0.891, 0.216], cour: [0.833, 0.300] };
function stdFontName(o) {
  const b = o.bold, i = o.italic;
  if (o.font === 'times') return b && i ? 'TimesRomanBoldItalic' : b ? 'TimesRomanBold' : i ? 'TimesRomanItalic' : 'TimesRoman';
  if (o.font === 'cour') return b && i ? 'CourierBoldOblique' : b ? 'CourierBold' : i ? 'CourierOblique' : 'Courier';
  return b && i ? 'HelveticaBoldOblique' : b ? 'HelveticaBold' : i ? 'HelveticaOblique' : 'Helvetica';
}
const METRIC_FONTS = {}, CHARSETS = {};
let metricDoc = null;
async function initFonts() {
  metricDoc = await PDFDocument.create(); metricDoc.registerFontkit(fontkit);
  for (const k of Object.keys(StandardFonts)) {
    const f = await metricDoc.embedFont(StandardFonts[k]);
    METRIC_FONTS[k] = f; CHARSETS[k] = new Set(f.getCharacterSet());
  }
}
// Familles de polices « réelles » (PC ou fichier chargé) : id -> {name, faces:{r,b,i,bi:{local|bytes}}, loaded:{}}
const FAMILIES = {};
let LOCAL_STATE = 'none'; // none | ok | denied | unsupported
const whichOf = (o) => (o.bold ? 'b' : '') + (o.italic ? 'i' : '') || 'r';
function faceOf(o) {
  if (FAMILIES[o.font]) {
    const fam = FAMILIES[o.font]; const w = whichOf(o);
    if (fam.pdf && !fam.faces[w]) return faceOf({ ...o, font: fam.fallback && fam.fallback !== o.font ? fam.fallback : 'helv' }); // style absent du PDF
    const rec = fam.loaded[w] || (!fam.faces[w] && fam.loaded.r);
    if (rec) return rec;
    return faceOf({ ...o, font: fam.fallback || 'helv' }); // pas encore chargée
  }
  const fam = FONT_CSS[o.font] ? o.font : 'helv'; const key = stdFontName({ ...o, font: fam });
  return { key, std: key, pdf: METRIC_FONTS[key], charset: CHARSETS[key], css: FONT_CSS[fam], weight: o.bold ? 700 : 400, style: o.italic ? 'italic' : 'normal', asc: FONT_METRICS[fam][0], desc: FONT_METRICS[fam][1] };
}
async function loadLocalFonts() {
  if (LOCAL_STATE === 'ok') return true;
  if (!window.queryLocalFonts) { LOCAL_STATE = 'unsupported'; return false; }
  try {
    const list = await window.queryLocalFonts();
    if (!list.length) { LOCAL_STATE = 'denied'; return false; }
    for (const f of list) addFace(f.family, f.style + ' ' + f.postscriptName, { local: f, ps: f.postscriptName, style: f.style });
    LOCAL_STATE = 'ok'; return true;
  } catch (e) { console.warn(e); LOCAL_STATE = 'denied'; return false; }
}
function addFace(family, styleText, data, prefix = 'sys:') {
  const id = prefix + family; const s = styleText.toLowerCase();
  const bold = /bold|gras|black|heavy/.test(s) && !/semi|demi|light/.test(s);
  const italic = /italic|oblique|italique|kursiv/.test(s);
  if (!bold && !italic && /condensed|narrow|light|thin|medium|semi|demi|black/.test(s)) return; // variantes exotiques ignorées
  const w = (bold ? 'b' : '') + (italic ? 'i' : '') || 'r';
  const fam = FAMILIES[id] || (FAMILIES[id] = { id, name: family, faces: {}, loaded: {} });
  const cur = fam.faces[w];
  if (!cur || (w === 'r' && /^(regular|normal|standard|roman|book)$/i.test(data.style || ''))) fam.faces[w] = data;
}
async function loadFace(famId, w) {
  const fam = FAMILIES[famId]; if (!fam) return null;
  if (!fam.faces[w]) w = 'r';
  if (fam.loaded[w]) return fam.loaded[w];
  const data = fam.faces[w]; if (!data) return null;
  const bytes = data.bytes || new Uint8Array(await (await data.local.blob()).arrayBuffer());
  const tag = String.fromCharCode(...bytes.slice(0, 4));
  if (tag === 'ttcf') throw new Error(`« ${fam.name} » est une collection de polices (.ttc), non intégrable`);
  const pdf = await metricDoc.embedFont(bytes, { subset: false });
  const cssName = 'PF_' + uid();
  const ff = new FontFace(cssName, bytes); await ff.load(); document.fonts.add(ff);
  const ctx = document.createElement('canvas').getContext('2d'); ctx.font = `100px "${cssName}"`;
  const m = ctx.measureText('Hg');
  const rec = { key: famId + ':' + w, pdf, charset: new Set(pdf.getCharacterSet()), css: `"${cssName}", ${FONT_CSS.helv}`, weight: 400, style: 'normal', asc: (m.fontBoundingBoxAscent || 90) / 100, desc: (m.fontBoundingBoxDescent || 21) / 100, bytes, subset: tag !== 'OTTO' && !fam.pdf };
  fam.loaded[w] = rec; return rec;
}
async function ensureFont(o) {
  if (!FAMILIES[o.font]) return true;
  try {
    await loadFace(o.font, whichOf(o));
    const fb = FAMILIES[o.font].fallback; if (FAMILIES[fb]) { try { await loadFace(fb, whichOf(o)); } catch (e) { } }
    return true;
  }
  catch (e) { console.warn(e); toast('⚠ ' + e.message + ' : police standard utilisée à la place.', 5000); o.font = FAMILIES[o.font].fallback || 'helv'; return false; }
}
async function loadFontFiles(files) {
  let last = null;
  for (const file of files) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const fk = fontkit.create(bytes);
      if (!fk.familyName) throw new Error('fichier non reconnu');
      addFace(fk.familyName, (fk.subfamilyName || '') + ' ' + (fk.postscriptName || ''), { bytes, style: fk.subfamilyName }, 'file:');
      last = 'file:' + fk.familyName;
    } catch (e) { toast(`Police « ${file.name} » illisible : ${e.message}`, 5000); }
  }
  return last;
}
const normName = (n) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
function matchFamily(pdfFontName) {
  let base = (pdfFontName || '').replace(/^[A-Z]{6}\+/, '').split(/[-,]/)[0];
  base = base.replace(/(PSMT|PS|MT|Bold|Italic|Oblique|Regular|Roman)+$/g, '');
  const n = normName(base); if (n.length < 3) return null;
  const fams = Object.values(FAMILIES).filter(f => !f.pdf);
  let f = fams.find(f => normName(f.name) === n);
  if (!f) f = fams.find(f => { const fn = normName(f.name); return fn.length >= 4 && (n.startsWith(fn) || fn.startsWith(n)); });
  return f ? f.id : null;
}
const CHAR_MAP = { '\t': '    ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', '​': '', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬀ': 'ff', 'ﬃ': 'ffi', 'ﬄ': 'ffl', '→': '->', '←': '<-', '⇒': '=>', '≥': '>=', '≤': '<=', '≠': '!=', '✓': 'v', '✔': 'v', '−': '-', '‐': '-', '‑': '-', ' ': ' ', ' ': ' ' };
function sanitize(text, face) {
  const cs = face.charset; let out = '';
  for (const ch of text) {
    if (ch === '\n') { out += ch; continue; }
    if (cs.has(ch.codePointAt(0))) { out += ch; continue; }
    if (CHAR_MAP[ch] !== undefined) { const m = [...CHAR_MAP[ch]].every(c => cs.has(c.codePointAt(0))) ? CHAR_MAP[ch] : ''; out += m || (CHAR_MAP[ch] === '' ? '' : '?'); continue; }
    const n = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
    out += (n && [...n].every(c => cs.has(c.codePointAt(0)))) ? n : '?';
  }
  return out;
}
// Police de secours pour les lettres absentes d'une police (ex. police du PDF incomplète)
function fallbackFace(o) { const fam = FAMILIES[o.font]; if (!fam) return null; const fb = fam.fallback && fam.fallback !== o.font ? fam.fallback : 'helv'; const f = faceOf({ ...o, font: fb }); return f.key === faceOf(o).key ? null : f; }
function runs(text, o) {
  const prim = faceOf(o), fb = fallbackFace(o);
  if (!fb) return [{ t: text, face: prim }];
  const out = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    const face = prim.charset.has(cp) || (!fb.charset.has(cp) && CHAR_MAP[ch] === undefined) ? prim : fb;
    const last = out[out.length - 1];
    if (last && last.face === face) last.t += ch; else out.push({ t: ch, face });
  }
  return out;
}
function missingChars(o) { const prim = faceOf(o); if (!FAMILIES[o.font]) return ''; return [...new Set([...(o.text || '')].filter(ch => ch.trim() && !prim.charset.has(ch.codePointAt(0))))].join(''); }
const textW = (s, o) => runs(s, o).reduce((w, r) => w + r.face.pdf.widthOfTextAtSize(sanitize(r.t, r.face), o.size), 0);

// Découpe en lignes avec les métriques exactes de la police PDF (= rendu exporté)
function layoutText(o) {
  const avail = Math.max(1, o.w - 2 * o.pad);
  const out = [];
  for (const para of (o.text || '').split('\n')) {
    if (para === '') { out.push(''); continue; }
    const toks = para.split(/(\s+)/).filter(t => t !== '');
    let line = '';
    for (const t of toks) {
      const test = line + t;
      if (textW(test, o) <= avail + 0.01 || line === '') {
        if (line === '' && textW(t, o) > avail && t.trim()) {
          let chunk = '';
          for (const ch of t) {
            if (textW(chunk + ch, o) > avail && chunk) { out.push(chunk); chunk = ch; } else chunk += ch;
          }
          line = chunk;
        } else line = test;
      } else {
        out.push(line.replace(/\s+$/, ''));
        line = t.trim() ? t : '';
      }
    }
    out.push(line.replace(/\s+$/, ''));
  }
  return out;
}
const baseOff = (o) => { const f = faceOf(o); const L = o.lh * o.size; return (L - (f.asc + f.desc) * o.size) / 2 + f.asc * o.size; };
function textAutoH(o) { return layoutText(o).length * o.lh * o.size + 2 * o.pad; }
function fontLabel(id) { return FONT_LABEL[id] || FAMILIES[id]?.name || id; }

/* ------------------------------------------------------------------ géométrie */
function vpTransform(view, rotation, scale = 1) {
  const [x1, y1, x2, y2] = view; const cx = (x2 + x1) / 2, cy = (y2 + y1) / 2;
  rotation = ((rotation % 360) + 360) % 360;
  let a, b, c, d;
  switch (rotation) {
    case 180: a = -1; b = 0; c = 0; d = 1; break;
    case 90: a = 0; b = 1; c = 1; d = 0; break;
    case 270: a = 0; b = -1; c = -1; d = 0; break;
    default: a = 1; b = 0; c = 0; d = -1;
  }
  let ox, oy, w, h;
  if (a === 0) { ox = Math.abs(cy - y1) * scale; oy = Math.abs(cx - x1) * scale; w = (y2 - y1) * scale; h = (x2 - x1) * scale; }
  else { ox = Math.abs(cx - x1) * scale; oy = Math.abs(cy - y1) * scale; w = (x2 - x1) * scale; h = (y2 - y1) * scale; }
  return { t: [a * scale, b * scale, c * scale, d * scale, ox - a * scale * cx - c * scale * cy, oy - b * scale * cx - d * scale * cy], w, h };
}
const mul = (m1, m2) => [m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1], m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3], m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5]];
const inv = (m) => { const det = m[0] * m[3] - m[1] * m[2]; return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det]; };
const totalRot = (pg) => (pg.baseRot + pg.rot) % 360;
const pageSize = (pg) => { const v = vpTransform(pg.view, totalRot(pg)); return { w: v.w, h: v.h }; };

function bbox(o) {
  if (o.type === 'line') return { x: Math.min(o.x1, o.x2), y: Math.min(o.y1, o.y2), w: Math.abs(o.x2 - o.x1), h: Math.abs(o.y2 - o.y1) };
  if (o.type === 'ink') {
    const xs = o.points.map(p => p[0]), ys = o.points.map(p => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }
  if (o.type === 'text') return { x: o.x, y: o.y, w: o.w, h: Math.max(o.h || 0, textAutoH(o)) };
  return { x: o.x, y: o.y, w: o.w, h: o.h };
}
function moveObj(o, dx, dy) {
  if (o.type === 'line') { o.x1 += dx; o.x2 += dx; o.y1 += dy; o.y2 += dy; }
  else if (o.type === 'ink') o.points = o.points.map(p => [p[0] + dx, p[1] + dy]);
  else { o.x += dx; o.y += dy; }
}

/* ------------------------------------------------------------------ utilitaires */
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms); }
const hex2rgb = (h) => { const n = parseInt(h.slice(1), 16); return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
const toHex = (r, g, b) => '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
function findObj(id) { for (let i = 0; i < S.pages.length; i++) { const o = S.pages[i].objects.find(o => o.id === id); if (o) return { o, pi: i, pg: S.pages[i] }; } return null; }
function setDirty(v = true) { S.dirty = v; updateTitle(); }
function updateTitle() { $('#fileLabel').textContent = S.fileName ? (S.dirty ? '● ' : '') + S.fileName : ''; document.title = (S.dirty ? '● ' : '') + (S.fileName || 'PlumePDF') + ' — PlumePDF'; }

/* ------------------------------------------------------------------ historique */
function snapshot() { return JSON.stringify({ pages: S.pages.map(p => ({ ...p })), forms: S.forms }); }
function commit() {
  hist = hist.slice(0, hi + 1); hist.push(snapshot());
  if (hist.length > 120) hist.shift(); hi = hist.length - 1;
  setDirty(); updateUndoBtns();
}
function resetHistory() { hist = [snapshot()]; hi = 0; updateUndoBtns(); }
function restore(i) {
  hi = i; const st = JSON.parse(hist[i]); S.pages = st.pages; S.forms = st.forms || {};
  S.sel = null; S.editing = null; textCache.clear(); buildView(true); setDirty(); updateUndoBtns(); renderProps();
}
const undo = () => { if (S.editing) finishEdit(); if (hi > 0) restore(hi - 1); };
const redo = () => { if (hi < hist.length - 1) restore(hi + 1); };
function updateUndoBtns() { $('#btnUndo').disabled = hi <= 0; $('#btnRedo').disabled = hi >= hist.length - 1; }

/* ------------------------------------------------------------------ chargement */
async function loadPdf(bytes, name) {
  const task = pdfjsLib.getDocument({ data: bytes.slice(), standardFontDataUrl: STD_FONTS_URL, isEvalSupported: false, fontExtraProperties: true });
  task.onPassword = (cb, reason) => { const p = prompt(reason === 2 ? 'Mot de passe incorrect, réessaie :' : `« ${name} » est protégé. Mot de passe :`); if (p === null) task.destroy(); else cb(p); };
  const pdf = await task.promise;
  const src = S.sources.length;
  S.sources.push({ name, bytes, pdf, encrypted: false });
  try { await PDFDocument.load(bytes, { updateMetadata: false }); } catch (e) { if (/encrypt/i.test(e.message)) S.sources[src].encrypted = true; }
  const pages = [];
  for (let i = 0; i < pdf.numPages; i++) {
    const p = await pdf.getPage(i + 1);
    pages.push({ id: uid(), src, idx: i, view: [...p.view], baseRot: p.rotate || 0, rot: 0, objects: [] });
  }
  if (S.sources[src].encrypted) toast('⚠ Ce PDF est chiffré : l’affichage marche, mais l’enregistrement risque d’échouer.', 6000);
  return pages;
}
async function openBytes(bytes, name, handle = null) {
  try {
    S.sources = []; S.pages = []; S.forms = {}; S.flatten = false; textCache.clear(); canvasCache.clear(); thumbCache.clear(); annCache.clear(); for (const k of Object.keys(FAMILIES)) if (k.startsWith('pdf:')) delete FAMILIES[k]; for (const k of Object.keys(PDF_FONT_FAM)) delete PDF_FONT_FAM[k];
    S.pages = await loadPdf(bytes, name);
    S.fileName = name; S.fileHandle = handle; S.sel = null; S.editing = null; S.current = 0; S.hasForms = false;
    $('#welcome').classList.add('hidden');
    ['#btnSave', '#btnSaveAs', '#btnBlank', '#btnInsertPdf', '#btnShare'].forEach(s => $(s).disabled = false);
    fitWidth(true); resetHistory(); setDirty(false); renderProps();
    $('#viewer').scrollTop = 0;
  } catch (e) { console.error(e); toast('Impossible d’ouvrir ce fichier : ' + e.message, 5000); }
}
async function openDialog() {
  if (S.dirty && !confirm('Des modifications ne sont pas enregistrées. Ouvrir quand même un autre fichier ?')) return;
  if (window.showOpenFilePicker) {
    try {
      const [h] = await showOpenFilePicker({ types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }] });
      const f = await h.getFile(); await openBytes(new Uint8Array(await f.arrayBuffer()), f.name, h);
    } catch (e) { if (e.name !== 'AbortError') console.error(e); }
  } else $('#fileInput').click();
}
async function insertPdf(bytes, name, at) {
  const pages = await loadPdf(bytes, name);
  S.pages.splice(at, 0, ...pages); buildView(); commit();
  toast(`${pages.length} page(s) insérée(s) depuis « ${name} »`);
}

/* ------------------------------------------------------------------ texte existant (pdf.js) */
const textCache = new Map();
async function getRaw(pg) {
  const key = `${pg.src}:${pg.idx}:${totalRot(pg)}`;
  if (textCache.has(key)) return textCache.get(key);
  const page = await S.sources[pg.src].pdf.getPage(pg.idx + 1);
  const tc = await page.getTextContent();
  const V = vpTransform(pg.view, totalRot(pg)).t;
  const items = [];
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    const m = mul(V, it.transform);
    if (Math.abs(m[1]) > 0.01 * Math.abs(m[0]) || m[0] <= 0) continue; // texte non horizontal : ignoré
    const fs = Math.hypot(m[2], m[3]); if (fs < 1) continue;
    const scaleX = Math.hypot(V[0], V[1]);
    items.push({ str: it.str, x1: m[4], x2: m[4] + it.width * scaleX, y: m[5], fs, fontName: it.fontName, family: tc.styles[it.fontName]?.fontFamily || 'sans-serif' });
  }
  const raw = { items, page, layouts: {} };
  textCache.set(key, raw); return raw;
}
// Un texte est « caché » s'il n'apparaît pas sur le rendu (recouvert par un cache d'une édition précédente, blanc sur blanc…)
function canvasReady(pg) { const e = canvasCache.get(pg.id); return e && !e.task && e.done ? e : null; }
function isVisible(entry, pg, it) {
  const c = entry.canvas, sc = c.width / pageSize(pg).w;
  const x = Math.max(0, Math.floor(it.x1 * sc)), y = Math.max(0, Math.floor((it.y - it.fs * 0.7) * sc));
  const w = Math.min(c.width - x, Math.ceil((it.x2 - it.x1) * sc)), h = Math.min(c.height - y, Math.ceil(it.fs * 0.75 * sc));
  if (w < 2 || h < 2) return true;
  let d; try { d = c.getContext('2d', { willReadFrequently: true }).getImageData(x, y, w, h).data; } catch (e) { return true; }
  const counts = new Map();
  for (let k = 0; k < d.length; k += 4) { const key = (d[k] >> 4) << 8 | (d[k + 1] >> 4) << 4 | (d[k + 2] >> 4); counts.set(key, (counts.get(key) || 0) + 1); }
  const top = [...counts.entries()].sort((p, q) => q[1] - p[1])[0][0];
  const bq = [(top >> 8 & 15) * 16 + 8, (top >> 4 & 15) * 16 + 8, (top & 15) * 16 + 8];
  let ink = 0;
  for (let k = 0; k < d.length; k += 4) if (Math.abs(d[k] - bq[0]) + Math.abs(d[k + 1] - bq[1]) + Math.abs(d[k + 2] - bq[2]) > 90) ink++;
  return ink / (w * h) > 0.02;
}
async function getText(pg) {
  if (pg.src == null) return { lines: [], blocks: [] };
  const raw = await getRaw(pg);
  const entry = canvasReady(pg);
  const lk = entry ? 'vis:' + entry.key : 'all';
  if (raw.layouts[lk]) return raw.layouts[lk];
  let items = (entry ? raw.items.filter(it => isVisible(entry, pg, it)) : raw.items).slice();
  // texte recouvert par un texte dessiné APRÈS lui (ancienne version sous une modification) : ignoré
  const box = (it) => [it.x1, it.y - it.fs * 0.8, it.x2, it.y + it.fs * 0.2];
  items = items.filter((it, i) => {
    const a = box(it);
    return !items.some((o, j) => {
      if (j <= i) return false; const b = box(o);
      const ih = Math.min(a[3], b[3]) - Math.max(a[1], b[1]); const iw = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
      return ih > 0.5 * Math.min(a[3] - a[1], b[3] - b[1]) && iw > 0.3 * Math.min(a[2] - a[0], b[2] - b[0]);
    });
  });
  items.sort((a, b) => (Math.abs(a.y - b.y) < Math.min(a.fs, b.fs) * 0.4 ? a.x1 - b.x1 : a.y - b.y));
  // lignes / segments
  const lines = [];
  for (const it of items) {
    const ln = lines.find(l => Math.abs(l.y - it.y) < Math.min(l.fs, it.fs) * 0.4 && it.x1 - l.x2 < l.fs * 2.2 && it.x1 > l.x1 - 1);
    if (ln) {
      const gap = it.x1 - ln.x2;
      ln.text += (gap > ln.fs * 0.18 && !ln.text.endsWith(' ') && !it.str.startsWith(' ') ? ' ' : '') + it.str;
      ln.x2 = Math.max(ln.x2, it.x2); ln.items.push(it);
    } else lines.push({ text: it.str, x1: it.x1, x2: it.x2, y: it.y, fs: it.fs, fontName: it.fontName, family: it.family, items: [it] });
  }
  lines.forEach(l => { l.text = l.text.replace(/\s+$/, ''); l.top = l.y - l.fs * 0.9; l.bottom = l.y + l.fs * 0.25; });
  lines.sort((a, b) => a.y - b.y || a.x1 - b.x1);
  // blocs (paragraphes)
  const blocks = [];
  for (const l of lines) {
    const b = blocks.find(b => {
      const last = b.lines[b.lines.length - 1];
      const dy = l.y - last.y;
      return dy > l.fs * 0.5 && dy < l.fs * 1.9 && Math.abs(l.fs - b.fs) < b.fs * 0.2 &&
        l.x1 < b.x2 && l.x2 > b.x1 && Math.abs(l.x1 - b.x1) < b.fs * 3;
    });
    if (b) { b.lines.push(l); b.x1 = Math.min(b.x1, l.x1); b.x2 = Math.max(b.x2, l.x2); b.bottom = l.bottom; }
    else blocks.push({ lines: [l], x1: l.x1, x2: l.x2, top: l.top, bottom: l.bottom, fs: l.fs, fontName: l.fontName, family: l.family });
  }
  const res = { lines, blocks, page: raw.page };
  raw.layouts[lk] = res;
  return res;
}
function fontInfo(page, fontName, family) {
  let name = '', bold = false, italic = false, serif = family === 'serif', mono = family === 'monospace';
  try {
    if (page.commonObjs.has(fontName)) {
      const f = page.commonObjs.get(fontName);
      name = f.name || f.fallbackName || '';
      bold = !!(f.bold || f.black); italic = !!f.italic; serif = serif || !!f.isSerifFont; mono = mono || !!f.isMonospace;
    }
  } catch (e) { /* police pas encore chargée */ }
  const clean = name.replace(/^[A-Z]{6}\+/, '');
  if (/bold|black|heavy/i.test(clean) && !/semibold|demibold/i.test(clean)) bold = true;
  if (/italic|oblique/i.test(clean)) italic = true;
  if (/times|garamond|georgia|cambria|serif|book|minion|palatino|baskerville/i.test(clean) && !/sans/i.test(clean)) serif = true;
  if (/courier|mono|consol/i.test(clean)) mono = true;
  let font = mono ? 'cour' : serif ? 'times' : 'helv';
  if (/^(helvetica|arial)/i.test(clean)) font = 'helv';
  else if (/^times/i.test(clean)) font = 'times';
  else if (/^courier/i.test(clean)) font = 'cour';
  return { font, bold, italic, pdfName: clean };
}
// Polices intégrées au PDF (récupérées via pdf.js) : une famille par nom, avec ses variantes gras/italique
const PDF_FONT_FAM = {}; // "src:fontName" -> id famille
async function registerPdfFonts(pg) {
  if (pg.src == null) return;
  const raw = await getRaw(pg); const page = raw.page;
  for (const n of new Set(raw.items.map(i => i.fontName))) {
    const key = pg.src + ':' + n; if (PDF_FONT_FAM[key] !== undefined) continue;
    PDF_FONT_FAM[key] = null;
    let f; try { if (!page.commonObjs.has(n)) continue; f = page.commonObjs.get(n); } catch (e) { continue; }
    if (!f?.data || f.isType3Font) continue;
    let fk; try { fk = fontkit.create(f.data); if (!fk.characterSet?.length) continue; } catch (e) { continue; }
    const fi = fontInfo(page, n, 'sans-serif');
    const famName = fk.familyName || fi.pdfName.split(/[-,]/)[0] || 'Police du PDF';
    const id = 'pdf:' + pg.src + ':' + normName(famName);
    const fam = FAMILIES[id] || (FAMILIES[id] = { id, name: famName, pdf: true, faces: {}, loaded: {} });
    const w = whichOf(fi); if (!fam.faces[w]) fam.faces[w] = { bytes: new Uint8Array(f.data), style: w };
    PDF_FONT_FAM[key] = id;
  }
}
// Cherche la police du PDF parmi celles du PC (ou chargées) ; renvoie l'id de famille ou la police standard la plus proche
async function resolveFont(fi) {
  if (/^(helvetica|times|courier)/i.test(fi.pdfName)) return fi.font;
  if (LOCAL_STATE === 'none') await loadLocalFonts();
  const id = fi.pdfName ? matchFamily(fi.pdfName) : null;
  if (!id) return fi.font;
  FAMILIES[id].fallback = fi.font;
  try { await loadFace(id, whichOf(fi)); return id; } catch (e) { console.warn(e); return fi.font; }
}
function sampleColors(pg, r) {
  const res = { bg: '#ffffff', fg: '#000000' };
  const entry = canvasCache.get(pg.id); if (!entry) return res;
  const c = entry.canvas, sc = c.width / pageSize(pg).w;
  const x = Math.max(0, Math.floor(r.x * sc)), y = Math.max(0, Math.floor(r.y * sc));
  const w = Math.min(c.width - x, Math.ceil(r.w * sc)), h = Math.min(c.height - y, Math.ceil(r.h * sc));
  if (w < 2 || h < 2) return res;
  let data; try { data = c.getContext('2d', { willReadFrequently: true }).getImageData(x, y, w, h).data; } catch (e) { return res; }
  // fond = couleur dominante dans la zone (le texte n'occupe qu'une minorité de pixels)
  const counts = new Map();
  for (let k = 0; k < data.length; k += 4) { const key = (data[k] >> 3) << 10 | (data[k + 1] >> 3) << 5 | (data[k + 2] >> 3); counts.set(key, (counts.get(key) || 0) + 1); }
  const top = [...counts.entries()].sort((p, q) => q[1] - p[1])[0][0];
  const bq = [(top >> 10 & 31) * 8 + 4, (top >> 5 & 31) * 8 + 4, (top & 31) * 8 + 4];
  let sum = [0, 0, 0], n = 0, best = null, bd = -1;
  for (let k = 0; k < data.length; k += 4) {
    const d = Math.abs(data[k] - bq[0]) + Math.abs(data[k + 1] - bq[1]) + Math.abs(data[k + 2] - bq[2]);
    if (d < 24) { sum[0] += data[k]; sum[1] += data[k + 1]; sum[2] += data[k + 2]; n++; }
    if (d > bd) { bd = d; best = [data[k], data[k + 1], data[k + 2]]; }
  }
  if (n) res.bg = toHex(sum[0] / n, sum[1] / n, sum[2] / n);
  if (best && bd > 60) res.fg = toHex(...best);
  if (/^#f[a-f]f[a-f]f[a-f]$/i.test(res.bg)) res.bg = '#ffffff';
  return res;
}
function coverRectOf(lines) {
  const x1 = Math.min(...lines.map(l => l.x1)), x2 = Math.max(...lines.map(l => l.x2));
  const y1 = Math.min(...lines.map(l => l.top)), y2 = Math.max(...lines.map(l => l.bottom));
  return { x: x1 - 1, y: y1 - 1, w: x2 - x1 + 2, h: y2 - y1 + 2 };
}
async function convertBlock(pi, block, lines, startEditing = true) {
  const pg = S.pages[pi];
  const { page } = await getText(pg);
  const first = lines[0];
  const fi = fontInfo(page, first.fontName, first.family);
  const local = await resolveFont(fi);
  await registerPdfFonts(pg);
  const pdfFam = PDF_FONT_FAM[pg.src + ':' + first.fontName];
  let resolved = local;
  if (pdfFam && S.fontPref !== 'local') {
    FAMILIES[pdfFam].fallback = local;
    try { await loadFace(pdfFam, whichOf(fi)); if (FAMILIES[local]) await loadFace(local, whichOf(fi)).catch(() => { }); resolved = pdfFam; } catch (e) { console.warn(e); }
  }
  const fontMsg = FAMILIES[resolved]?.pdf ? `Police d’origine conservée : ${FAMILIES[resolved].name}` + (FAMILIES[local] ? '' : ` (lettres absentes du PDF → ${fontLabel(local)})`)
    : !fi.pdfName ? '' : FAMILIES[resolved] ? `Police reconnue sur l’appareil : ${FAMILIES[resolved].name}`
    : LOCAL_STATE === 'denied' ? `Police « ${fi.pdfName} » : accès aux polices de l’appareil refusé → ${fontLabel(resolved)}`
    : /^(helvetica|arial|times|courier)/i.test(fi.pdfName) ? '' : `Police « ${fi.pdfName} » non disponible → ${fontLabel(resolved)}`;
  if (fontMsg) toast(fontMsg, 4500);
  const cr = coverRectOf(lines);
  const col = sampleColors(pg, cr);
  const cover = { id: uid(), type: 'cover', x: cr.x, y: cr.y, w: cr.w, h: cr.h, color: col.bg };
  let lh = 1.2;
  if (lines.length > 1) lh = Math.min(3, Math.max(0.9, (lines[lines.length - 1].y - first.y) / (lines.length - 1) / first.fs));
  const t = { id: uid(), type: 'text', ...clone(DEF.text), bold: fi.bold, italic: fi.italic, font: resolved, size: Math.round(first.fs * 10) / 10, color: col.fg, lh, pad: 1, text: lines.map(l => l.text).join('\n'), x: 0, y: 0, w: 10, h: 0 };
  const maxW = Math.max(...lines.map(l => textW(l.text, t)));
  t.x = Math.min(...lines.map(l => l.x1)) - t.pad;
  t.w = Math.max(cr.w, maxW) + 2 * t.pad + 1;
  t.y = first.y - t.pad - baseOff(t);
  t.coverId = cover.id;
  pg.objects.push(cover, t);
  S.sel = t.id; commit();
  renderOverlay(pi);
  if (startEditing) startEdit(t.id);
  renderProps();
}
async function deleteBlock(pi, lines) {
  const pg = S.pages[pi]; const cr = coverRectOf(lines); const col = sampleColors(pg, cr);
  pg.objects.push({ id: uid(), type: 'cover', x: cr.x, y: cr.y, w: cr.w, h: cr.h, color: col.bg });
  commit(); renderOverlay(pi);
}

/* ------------------------------------------------------------------ rendu des pages */
const canvasCache = new Map(); // pageId -> {key, canvas}
const thumbCache = new Map();  // key -> canvas
let pageIO = null, thumbIO = null;
const MAX_CANVASES = 14;

function buildView(keepScroll = false) {
  const viewer = $('#viewer');
  const ratio = keepScroll && viewer.scrollHeight ? viewer.scrollTop / viewer.scrollHeight : 0;
  const pagesEl = $('#pages'); pagesEl.innerHTML = '';
  pageIO?.disconnect();
  pageIO = new IntersectionObserver((ents) => ents.forEach(e => { if (e.isIntersecting) renderPageCanvas(+e.target.dataset.pi); }), { root: viewer, rootMargin: '600px 0px' });
  S.pages.forEach((pg, pi) => {
    const { w, h } = pageSize(pg);
    const el = document.createElement('div'); el.className = 'page'; el.dataset.pi = pi; el.dataset.id = pg.id;
    el.style.width = w * S.zoom + 'px'; el.style.height = h * S.zoom + 'px';
    const ov = document.createElement('div'); ov.className = 'overlay'; ov.dataset.pi = pi;
    ov.addEventListener('pointerdown', (e) => onPointerDown(e, pi));
    ov.addEventListener('dblclick', (e) => onDblClick(e, pi));
    el.appendChild(ov); pagesEl.appendChild(el); pageIO.observe(el);
    renderOverlay(pi); buildFormLayer(pi, el);
  });
  buildThumbs();
  if (keepScroll) viewer.scrollTop = ratio * viewer.scrollHeight;
  updatePageLabel();
}
const pageEl = (pi) => document.querySelector(`.page[data-pi="${pi}"]`);
async function renderPageCanvas(pi) {
  const pg = S.pages[pi]; const el = pageEl(pi); if (!pg || !el) return;
  if (pg.src == null) return; // page blanche
  const key = `${pg.src}:${pg.idx}:${totalRot(pg)}:${S.zoom}`;
  let entry = canvasCache.get(pg.id);
  if (entry && entry.key === key) { if (entry.canvas.parentNode !== el) el.insertBefore(entry.canvas, el.firstChild); return; }
  if (entry?.task) entry.task.cancel();
  const canvas = document.createElement('canvas');
  entry = { key, canvas, task: null }; canvasCache.set(pg.id, entry);
  // éviction LRU
  if (canvasCache.size > MAX_CANVASES) {
    const vis = visiblePageIds();
    for (const [id, en] of canvasCache) { if (canvasCache.size <= MAX_CANVASES) break; if (!vis.has(id) && id !== pg.id) { en.task?.cancel(); en.canvas.remove(); canvasCache.delete(id); } }
  }
  const page = await S.sources[pg.src].pdf.getPage(pg.idx + 1);
  const vp = page.getViewport({ scale: S.zoom * DPR, rotation: totalRot(pg) });
  canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
  el.querySelector('canvas')?.remove(); el.insertBefore(canvas, el.firstChild);
  entry.task = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS });
  let ok = true;
  try { await entry.task.promise; } catch (e) { ok = false; if (e.name !== 'RenderingCancelledException') console.error(e); }
  entry.task = null; entry.done = ok;
  if (ok && S.tool === 'edittext') renderOverlay(pi);
}
function visiblePageIds() {
  const vr = $('#viewer').getBoundingClientRect(); const ids = new Set();
  document.querySelectorAll('.page').forEach(el => { const r = el.getBoundingClientRect(); if (r.bottom > vr.top - 800 && r.top < vr.bottom + 800) ids.add(el.dataset.id); });
  return ids;
}

/* ------------------------------------------------------------------ miniatures */
function buildThumbs() {
  const box = $('#thumbs'); box.innerHTML = '';
  thumbIO?.disconnect();
  thumbIO = new IntersectionObserver((ents) => ents.forEach(e => { if (e.isIntersecting) renderThumb(+e.target.dataset.pi); }), { root: box, rootMargin: '300px 0px' });
  S.pages.forEach((pg, pi) => {
    const { w, h } = pageSize(pg); const sc = Math.min(146 / w, 190 / h);
    const t = document.createElement('div'); t.className = 'thumb' + (pi === S.current ? ' current' : ''); t.dataset.pi = pi; t.draggable = true;
    t.innerHTML = `<div class="tcanvas" style="width:${w * sc + 4}px;height:${h * sc + 4}px"></div><div class="tnum">${pi + 1}</div>
      <div class="tact"><button data-a="rl" title="Pivoter à gauche">⟲</button><button data-a="rr" title="Pivoter à droite">⟳</button><button data-a="del" title="Supprimer la page">🗑</button></div>`;
    t.querySelector('.tcanvas').addEventListener('click', () => { scrollToPage(pi); document.body.classList.remove('show-pages'); });
    t.querySelector('[data-a=rl]').onclick = () => rotatePage(pi, -90);
    t.querySelector('[data-a=rr]').onclick = () => rotatePage(pi, 90);
    t.querySelector('[data-a=del]').onclick = () => deletePage(pi);
    t.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-page', String(pi)); e.dataTransfer.effectAllowed = 'move'; t.classList.add('dragging'); });
    t.addEventListener('dragend', () => t.classList.remove('dragging'));
    t.addEventListener('dragover', (e) => {
      if (![...e.dataTransfer.types].includes('text/x-page')) return;
      e.preventDefault(); e.stopPropagation();
      const r = t.getBoundingClientRect(); const after = e.clientY > r.top + r.height / 2;
      document.querySelectorAll('.thumb').forEach(x => x.classList.remove('drop-before', 'drop-after'));
      t.classList.add(after ? 'drop-after' : 'drop-before');
    });
    t.addEventListener('drop', (e) => {
      const from = e.dataTransfer.getData('text/x-page'); if (from === '') return;
      e.preventDefault(); e.stopPropagation();
      const r = t.getBoundingClientRect(); let to = pi + (e.clientY > r.top + r.height / 2 ? 1 : 0);
      movePage(+from, to);
    });
    box.appendChild(t); thumbIO.observe(t);
  });
}
async function renderThumb(pi) {
  const pg = S.pages[pi]; const t = document.querySelector(`.thumb[data-pi="${pi}"] .tcanvas`); if (!pg || !t || t.firstChild) return;
  if (pg.src == null) return;
  const key = `${pg.src}:${pg.idx}:${totalRot(pg)}`;
  let c = thumbCache.get(key);
  if (!c) {
    const page = await S.sources[pg.src].pdf.getPage(pg.idx + 1);
    const { w, h } = pageSize(pg); const sc = Math.min(146 / w, 190 / h);
    const vp = page.getViewport({ scale: sc * DPR, rotation: totalRot(pg) });
    c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
    c.style.width = vp.width / DPR + 'px'; c.style.height = vp.height / DPR + 'px';
    thumbCache.set(key, c);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.catch(() => { });
  }
  if (!t.firstChild) t.appendChild(c);
}
function scrollToPage(pi) { const el = pageEl(pi); if (el) $('#viewer').scrollTo({ top: el.offsetTop - 16, behavior: 'smooth' }); }
function updateCurrentFromScroll() {
  const vr = $('#viewer').getBoundingClientRect(); const mid = vr.top + vr.height / 3; let best = 0, bd = Infinity;
  document.querySelectorAll('.page').forEach(el => { const r = el.getBoundingClientRect(); const d = r.top <= mid && r.bottom >= mid ? 0 : Math.min(Math.abs(r.top - mid), Math.abs(r.bottom - mid)); if (d < bd) { bd = d; best = +el.dataset.pi; } });
  if (best !== S.current) {
    S.current = best;
    document.querySelectorAll('.thumb').forEach(t => t.classList.toggle('current', +t.dataset.pi === best));
    document.querySelector(`.thumb[data-pi="${best}"]`)?.scrollIntoView({ block: 'nearest' });
  }
  updatePageLabel();
}
function updatePageLabel() { $('#pageLabel').textContent = S.pages.length ? `Page ${S.current + 1} / ${S.pages.length}` : '–'; }

/* ------------------------------------------------------------------ opérations sur les pages */
function rotatePage(pi, dir) {
  const pg = S.pages[pi]; const { w: W, h: H } = pageSize(pg);
  const P = dir > 0 ? (x, y) => [H - y, x] : (x, y) => [y, W - x];
  for (const o of pg.objects) {
    if (o.type === 'line') { [o.x1, o.y1] = P(o.x1, o.y1); [o.x2, o.y2] = P(o.x2, o.y2); }
    else if (o.type === 'ink') o.points = o.points.map(p => P(p[0], p[1]));
    else if (o.type === 'text' || o.type === 'image') {
      const b = bbox(o); const [cx, cy] = P(b.x + b.w / 2, b.y + b.h / 2); o.x = cx - b.w / 2; o.y = cy - b.h / 2;
    } else {
      const [ax, ay] = P(o.x, o.y), [bx, by] = P(o.x + o.w, o.y + o.h);
      o.x = Math.min(ax, bx); o.y = Math.min(ay, by); o.w = Math.abs(bx - ax); o.h = Math.abs(by - ay);
    }
  }
  pg.rot = (pg.rot + dir + 360) % 360;
  buildView(true); commit();
}
function deletePage(pi) {
  if (S.pages.length <= 1) return toast('Impossible de supprimer la dernière page.');
  S.pages.splice(pi, 1); S.sel = null; if (S.current >= S.pages.length) S.current = S.pages.length - 1;
  buildView(true); commit(); renderProps();
}
function movePage(from, to) {
  if (to > from) to--; if (from === to) return buildThumbs();
  const [pg] = S.pages.splice(from, 1); S.pages.splice(to, 0, pg); S.current = to;
  buildView(true); commit();
}
function insertBlank() {
  const ref = S.pages[S.current]; const { w, h } = ref ? pageSize(ref) : { w: 595.28, h: 841.89 };
  S.pages.splice(S.current + 1, 0, { id: uid(), src: null, idx: 0, view: [0, 0, w, h], baseRot: 0, rot: 0, objects: [] });
  buildView(true); commit(); setTimeout(() => scrollToPage(S.current + 1), 50);
}

/* ------------------------------------------------------------------ calque d'objets */
function renderOverlay(pi) {
  const ov = document.querySelector(`.overlay[data-pi="${pi}"]`); const pg = S.pages[pi]; if (!ov || !pg) return;
  ov.innerHTML = '';
  if (S.tool === 'edittext') drawBlocks(pi, ov);
  for (const o of pg.objects) ov.appendChild(objEl(o));
  const s = pg.objects.find(o => o.id === S.sel);
  if (s && S.editing !== s.id && !DRAW_TOOLS.includes(S.tool)) ov.appendChild(selEl(s));
  if (S.editing) { const ed = ov.querySelector('.editor'); if (ed && document.activeElement !== ed) focusEnd(ed); }
}
function renderAllOverlays() { S.pages.forEach((_, i) => renderOverlay(i)); }
async function drawBlocks(pi, ov) {
  const pg = S.pages[pi]; const { blocks } = await getText(pg);
  if (S.tool !== 'edittext' || !ov.isConnected) return;
  const z = S.zoom; const covers = pg.objects.filter(o => o.type === 'cover');
  const frag = document.createDocumentFragment();
  blocks.forEach((b, bi) => {
    const r = coverRectOf(b.lines);
    const covered = covers.some(c => { const ix = Math.max(0, Math.min(c.x + c.w, r.x + r.w) - Math.max(c.x, r.x)); const iy = Math.max(0, Math.min(c.y + c.h, r.y + r.h) - Math.max(c.y, r.y)); return ix * iy > 0.7 * r.w * r.h; });
    if (covered) return;
    const d = document.createElement('div'); d.className = 'block'; d.dataset.b = bi;
    Object.assign(d.style, { left: r.x * z + 'px', top: r.y * z + 'px', width: r.w * z + 'px', height: r.h * z + 'px' });
    d.title = 'Clic : modifier ce bloc · Alt+clic : une seule ligne · clic droit : supprimer';
    d.addEventListener('pointerdown', (e) => {
      if (e.button === 2) return;
      e.stopPropagation(); e.preventDefault();
      let lines = b.lines;
      if (e.altKey) { const y = (e.clientY - ov.getBoundingClientRect().top) / z; lines = [b.lines.reduce((a, l) => Math.abs((l.top + l.bottom) / 2 - y) < Math.abs((a.top + a.bottom) / 2 - y) ? l : a)]; }
      convertBlock(pi, b, lines);
    });
    d.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); deleteBlock(pi, b.lines); toast('Bloc supprimé (Ctrl+Z pour annuler)'); });
    d.addEventListener('mousemove', (e) => d.classList.toggle('line-mode', e.altKey));
    frag.appendChild(d);
  });
  ov.insertBefore(frag, ov.firstChild);
}
function place(el, x, y, w, h) { const z = S.zoom; Object.assign(el.style, { left: x * z + 'px', top: y * z + 'px', width: w * z + 'px', height: h * z + 'px' }); }
function objEl(o) {
  const z = S.zoom; const el = document.createElement('div'); el.className = 'obj obj-' + o.type; el.dataset.id = o.id;
  const b = bbox(o);
  if (o.type === 'text') {
    place(el, b.x, b.y, b.w, b.h);
    const fc = faceOf(o); const fbf = fallbackFace(o);
    Object.assign(el.style, { fontFamily: fbf ? fc.css.split(',')[0] + ', ' + fbf.css : fc.css, fontSize: o.size * z + 'px', lineHeight: o.lh * o.size * z + 'px', color: o.color, fontWeight: fc.weight, fontStyle: fc.style, fontSynthesis: 'none', textAlign: o.align, padding: o.pad * z + 'px', background: o.bg || 'transparent', boxShadow: o.border ? `inset 0 0 0 ${o.borderW * z}px ${o.border}` : 'none' });
    if (S.editing === o.id) {
      el.classList.add('editing'); el.style.height = 'auto'; el.style.minHeight = b.h * z + 'px';
      const ed = document.createElement('div'); ed.className = 'editor';
      try { ed.contentEditable = 'plaintext-only'; } catch (e) { ed.contentEditable = 'true'; }
      if (ed.contentEditable !== 'plaintext-only') ed.contentEditable = 'true';
      ed.textContent = o.text;
      ed.addEventListener('input', () => { o.text = readEditor(ed); });
      ed.addEventListener('blur', () => setTimeout(() => { if (S.editing === o.id && document.activeElement !== ed) finishEdit(); }, 0));
      ed.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); ed.blur(); } e.stopPropagation(); });
      ed.addEventListener('paste', (e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); });
      ed.addEventListener('pointerdown', (e) => e.stopPropagation());
      el.appendChild(ed);
    } else {
      for (const line of layoutText(o)) { const d = document.createElement('div'); d.className = 'ln'; d.textContent = line || '​'; el.appendChild(d); }
    }
  } else if (o.type === 'cover') {
    place(el, o.x, o.y, o.w, o.h); el.style.background = o.color;
  } else if (o.type === 'highlight') {
    place(el, o.x, o.y, o.w, o.h); Object.assign(el.style, { background: o.color, opacity: o.opacity, mixBlendMode: 'multiply' });
  } else if (o.type === 'image') {
    place(el, o.x, o.y, o.w, o.h); const im = document.createElement('img'); im.src = IMAGES[o.imgId]?.dataUrl || ''; im.draggable = false; el.appendChild(im);
    if (o.opacity != null) el.style.opacity = o.opacity;
  } else {
    el.classList.add('shape');
    const sw = o.strokeW || 1; const padd = sw * 2 + (o.kind === 'arrow' ? sw * 5 + 6 : 0) + 4;
    const vx = b.x - padd, vy = b.y - padd, vw = b.w + 2 * padd, vh = b.h + 2 * padd;
    place(el, vx, vy, vw, vh);
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', `${vx} ${vy} ${vw} ${vh}`);
    const d = shapePath(o);
    const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d);
    p.setAttribute('fill', o.type !== 'line' && o.type !== 'ink' && o.fill ? o.fill : 'none');
    p.setAttribute('stroke', o.stroke); p.setAttribute('stroke-width', sw);
    p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
    if (o.opacity != null) p.setAttribute('opacity', o.opacity);
    svg.appendChild(p);
    if (o.kind === 'arrow') { const ah = document.createElementNS(NS, 'path'); ah.setAttribute('d', arrowHead(o)); ah.setAttribute('fill', o.stroke); svg.appendChild(ah); }
    const hit = document.createElementNS(NS, 'path'); hit.setAttribute('d', d); hit.setAttribute('class', 'hit' + (o.fill ? ' filled' : ''));
    hit.setAttribute('stroke-width', Math.max(10 / z, sw + 6)); svg.appendChild(hit);
    el.appendChild(svg);
  }
  return el;
}
function shapePath(o) {
  if (o.type === 'rect') return `M${o.x} ${o.y}H${o.x + o.w}V${o.y + o.h}H${o.x}Z`;
  if (o.type === 'ellipse') { const rx = o.w / 2, ry = o.h / 2, cx = o.x + rx, cy = o.y + ry; return `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`; }
  if (o.type === 'line') return `M${o.x1} ${o.y1}L${o.x2} ${o.y2}`;
  if (o.type === 'ink') return o.points.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join('');
  return '';
}
function arrowHead(o) {
  const L = Math.max(8, o.strokeW * 4.5), W = L * 0.45, a = Math.atan2(o.y2 - o.y1, o.x2 - o.x1);
  const bx = o.x2 - L * Math.cos(a), by = o.y2 - L * Math.sin(a);
  const p1 = [bx + W * Math.sin(a), by - W * Math.cos(a)], p2 = [bx - W * Math.sin(a), by + W * Math.cos(a)];
  return `M${o.x2} ${o.y2}L${p1[0]} ${p1[1]}L${p2[0]} ${p2[1]}Z`;
}
function selEl(o) {
  const z = S.zoom; const wrap = document.createDocumentFragment();
  const handle = (h, x, y) => { const d = document.createElement('div'); d.className = 'handle'; d.dataset.h = h; d.style.left = x * z + 'px'; d.style.top = y * z + 'px'; return d; };
  if (o.type === 'line') { wrap.appendChild(handle('p1', o.x1, o.y1)); wrap.appendChild(handle('p2', o.x2, o.y2)); return wrap; }
  const b = bbox(o);
  const box = document.createElement('div'); box.className = 'sel' + (o.type === 'cover' ? ' cover-sel' : '');
  Object.assign(box.style, { left: (b.x * z - 2) + 'px', top: (b.y * z - 2) + 'px', width: (b.w * z + 4) + 'px', height: (b.h * z + 4) + 'px' });
  wrap.appendChild(box);
  const H = o.type === 'text' ? ['nw', 'ne', 'se', 'sw', 'e', 'w', 's'] : ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  const pos = { nw: [b.x, b.y], n: [b.x + b.w / 2, b.y], ne: [b.x + b.w, b.y], e: [b.x + b.w, b.y + b.h / 2], se: [b.x + b.w, b.y + b.h], s: [b.x + b.w / 2, b.y + b.h], sw: [b.x, b.y + b.h], w: [b.x, b.y + b.h / 2] };
  for (const h of H) wrap.appendChild(handle(h, ...pos[h]));
  return wrap;
}

/* ------------------------------------------------------------------ édition de texte */
function readEditor(ed) { let t = ed.innerText; if (t.endsWith('\n') && !ed.textContent.endsWith('\n')) t = t.slice(0, -1); return t.replace(/ /g, ' ').replace(/\r/g, ''); }
function focusEnd(ed) { ed.focus(); const r = document.createRange(); r.selectNodeContents(ed); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
function startEdit(id) {
  const f = findObj(id); if (!f || f.o.type !== 'text') return;
  if (S.editing && S.editing !== id) finishEdit();
  S.sel = id; S.editing = id; renderOverlay(f.pi);
  const ed = document.querySelector(`.obj[data-id="${id}"] .editor`); if (ed) focusEnd(ed);
  renderProps();
}
function finishEdit() {
  const id = S.editing; if (!id) return; S.editing = null;
  const f = findObj(id); if (!f) return;
  const ed = document.querySelector(`.obj[data-id="${id}"] .editor`); if (ed) f.o.text = readEditor(ed);
  if (!f.o.text.trim() && !f.o.coverId) { f.pg.objects = f.pg.objects.filter(o => o.id !== id); S.sel = null; }
  const before = hist[hi]; const now = snapshot();
  if (before !== now) commit();
  renderOverlay(f.pi);
  if (!$('#props').contains(document.activeElement)) renderProps();
}

/* ------------------------------------------------------------------ souris */
let drag = null, lastClick = { id: null, t: 0 };
function ptIn(e, pi) { const r = document.querySelector(`.overlay[data-pi="${pi}"]`).getBoundingClientRect(); return { x: (e.clientX - r.left) / S.zoom, y: (e.clientY - r.top) / S.zoom }; }
function onPointerDown(e, pi) {
  if (e.button !== 0) return;
  const pt = ptIn(e, pi); const pg = S.pages[pi];
  const handleEl = e.target.closest('.handle'); const objNode = e.target.closest('.obj');
  if (S.editing) { const edObj = e.target.closest('.obj.editing'); if (!edObj) finishEdit(); else return; }
  if (pi !== S.current) { S.current = pi; updatePageLabel(); }
  if (handleEl && !DRAW_TOOLS.includes(S.tool)) {
    e.preventDefault();
    const o = pg.objects.find(o => o.id === S.sel); if (!o) return;
    drag = { mode: 'resize', pi, h: handleEl.dataset.h, start: pt, orig: clone(o), o, ob: bbox(o) };
  } else if (objNode && !DRAW_TOOLS.includes(S.tool)) {
    const o = pg.objects.find(o => o.id === objNode.dataset.id); if (!o) return;
    if (S.tool === 'text' && o.type === 'text') { startEdit(o.id); return; }
    e.preventDefault();
    const now = Date.now(); const quick = lastClick.id === o.id && now - lastClick.t < 450; lastClick = { id: o.id, t: now };
    drag = { mode: 'move', pi, start: pt, orig: clone(o), o, moved: false, wasSel: S.sel === o.id, quick };
    S.sel = o.id;
    renderAllOverlays(); renderProps();
  } else if (S.tool === 'select' || S.tool === 'edittext') {
    if (S.sel) { S.sel = null; renderAllOverlays(); renderProps(); }
    return;
  } else {
    e.preventDefault();
    S.sel = null;
    drag = { mode: 'create', pi, start: pt, cur: pt, tool: S.tool, points: [[pt.x, pt.y]] };
    if (S.tool !== 'text') renderAllOverlays();
  }
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp, { once: true });
}
function onPointerMove(e) {
  if (!drag) return; const pt = ptIn(e, drag.pi); const pg = S.pages[drag.pi];
  const { w: PW, h: PH } = pageSize(pg);
  pt.x = Math.max(0, Math.min(PW, pt.x)); pt.y = Math.max(0, Math.min(PH, pt.y));
  if (drag.mode === 'move') {
    const dx = pt.x - drag.start.x, dy = pt.y - drag.start.y;
    if (Math.abs(dx) + Math.abs(dy) > 0.5) drag.moved = true;
    Object.assign(drag.o, clone(drag.orig)); moveObj(drag.o, dx, dy); renderOverlay(drag.pi);
  } else if (drag.mode === 'resize') resizeObj(drag, pt, e.shiftKey);
  else if (drag.mode === 'create') {
    drag.cur = pt;
    if (drag.tool === 'ink') drag.points.push([pt.x, pt.y]);
    drawRubber(drag);
  }
}
async function onPointerUp(e) {
  window.removeEventListener('pointermove', onPointerMove);
  const d = drag; drag = null; if (!d) return;
  if (d.mode === 'move') {
    if (d.moved) { commit(); return; }
    // clic sans déplacement sur une zone de texte : on (re)passe en édition
    if (d.o.type === 'text' && (d.wasSel || d.quick || S.tool === 'edittext')) startEdit(d.o.id);
    return;
  }
  if (d.mode === 'resize') { commit(); renderProps(); return; }
  document.querySelectorAll('.rubber,.rubber-svg').forEach(x => x.remove());
  const pg = S.pages[d.pi]; const a = d.start, b = d.cur;
  const r = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
  const small = r.w < 3 && r.h < 3;
  let o = null;
  switch (d.tool) {
    case 'text': {
      const t = { id: uid(), type: 'text', ...clone(DEF.text), text: '', x: a.x, y: a.y - DEF.text.size * 0.7, w: r.w > 20 ? r.w : 220, h: 0 };
      pg.objects.push(t); S.sel = t.id; setTool('select', true); startEdit(t.id); return;
    }
    case 'rect': case 'ellipse': case 'cover':
      if (small) break;
      o = { id: uid(), type: d.tool, ...clone(DEF[d.tool]), ...r }; break;
    case 'line': case 'arrow':
      if (small) break;
      o = { id: uid(), type: 'line', kind: d.tool, ...clone(DEF[d.tool]), x1: a.x, y1: a.y, x2: b.x, y2: b.y }; break;
    case 'ink':
      if (d.points.length < 2) break;
      o = { id: uid(), type: 'ink', ...clone(DEF.ink), points: simplify(d.points, 0.35) }; break;
    case 'highlight': case 'underline': case 'strike': {
      const made = await markText(d.pi, a, b, d.tool);
      if (made.length) { pg.objects.push(...made); S.sel = made[made.length - 1].id; commit(); renderOverlay(d.pi); renderProps(); }
      return;
    }
  }
  if (o) {
    pg.objects.push(o); S.sel = o.id;
    if (['rect', 'ellipse', 'line', 'arrow', 'cover'].includes(d.tool)) setTool('select', true);
    commit();
  }
  renderOverlay(d.pi); renderProps();
}
function drawRubber(d) {
  const ov = document.querySelector(`.overlay[data-pi="${d.pi}"]`); const z = S.zoom;
  if (d.tool === 'ink' || d.tool === 'line' || d.tool === 'arrow') {
    let s = ov.querySelector('.rubber-svg');
    if (!s) { s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'rubber-svg'); Object.assign(s.style, { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }); s.innerHTML = '<path fill="none" stroke-linecap="round" stroke-linejoin="round"/>'; ov.appendChild(s); }
    const def = DEF[d.tool]; const p = s.firstChild;
    p.setAttribute('stroke', def.stroke); p.setAttribute('stroke-width', def.strokeW * z);
    p.setAttribute('d', d.tool === 'ink' ? d.points.map((q, i) => (i ? 'L' : 'M') + q[0] * z + ' ' + q[1] * z).join('') : `M${d.start.x * z} ${d.start.y * z}L${d.cur.x * z} ${d.cur.y * z}`);
    return;
  }
  let r = ov.querySelector('.rubber'); if (!r) { r = document.createElement('div'); r.className = 'rubber'; ov.appendChild(r); }
  const x = Math.min(d.start.x, d.cur.x), y = Math.min(d.start.y, d.cur.y);
  place(r, x, y, Math.abs(d.cur.x - d.start.x), Math.abs(d.cur.y - d.start.y));
  if (d.tool === 'highlight') r.style.background = 'rgba(253,224,71,.35)';
  if (d.tool === 'cover') r.style.background = 'rgba(255,255,255,.85)';
}
function resizeObj(d, pt, keepRatio) {
  const o = d.o, ob = d.ob, h = d.h;
  if (o.type === 'line') { if (h === 'p1') { o.x1 = pt.x; o.y1 = pt.y; } else { o.x2 = pt.x; o.y2 = pt.y; } renderOverlay(d.pi); return; }
  let x1 = ob.x, y1 = ob.y, x2 = ob.x + ob.w, y2 = ob.y + ob.h;
  if (h.includes('w')) x1 = Math.min(pt.x, x2 - 4); if (h.includes('e')) x2 = Math.max(pt.x, x1 + 4);
  if (h.includes('n')) y1 = Math.min(pt.y, y2 - 4); if (h.includes('s')) y2 = Math.max(pt.y, y1 + 4);
  if ((o.type === 'image' && !keepRatio || o.type !== 'image' && keepRatio) && h.length === 2 && o.type !== 'text') {
    const ratio = ob.w / ob.h; const w = x2 - x1, hh = y2 - y1;
    if (w / hh > ratio) { const nw = hh * ratio; if (h.includes('w')) x1 = x2 - nw; else x2 = x1 + nw; }
    else { const nh = w / ratio; if (h.includes('n')) y1 = y2 - nh; else y2 = y1 + nh; }
  }
  if (o.type === 'ink') {
    const sx = (x2 - x1) / (ob.w || 1), sy = (y2 - y1) / (ob.h || 1);
    o.points = d.orig.points.map(p => [x1 + (p[0] - ob.x) * sx, y1 + (p[1] - ob.y) * sy]);
  } else if (o.type === 'text') {
    o.x = x1; o.w = x2 - x1; o.y = y1;
    o.h = h.includes('s') || h.includes('n') ? y2 - y1 : d.orig.h;
    if (o.h < textAutoH(o)) o.h = 0;
  } else { o.x = x1; o.y = y1; o.w = x2 - x1; o.h = y2 - y1; }
  renderOverlay(d.pi);
}
function onDblClick(e, pi) {
  const n = e.target.closest('.obj-text'); if (n) startEdit(n.dataset.id);
}
function simplify(pts, tol) { // Ramer–Douglas–Peucker
  if (pts.length < 3) return pts;
  const sq = (p, a, b) => { let x = a[0], y = a[1], dx = b[0] - x, dy = b[1] - y; if (dx || dy) { const t = Math.max(0, Math.min(1, ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy))); x += dx * t; y += dy * t; } dx = p[0] - x; dy = p[1] - y; return dx * dx + dy * dy; };
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1; const st = [[0, pts.length - 1]];
  while (st.length) { const [f, l] = st.pop(); let md = 0, mi = 0; for (let i = f + 1; i < l; i++) { const d = sq(pts[i], pts[f], pts[l]); if (d > md) { md = d; mi = i; } } if (md > tol * tol) { keep[mi] = 1; st.push([f, mi], [mi, l]); } }
  return pts.filter((_, i) => keep[i]);
}
async function markText(pi, a, b, kind) {
  const pg = S.pages[pi]; const { lines } = await getText(pg);
  let top = a, bot = b; if (b.y < a.y || (Math.abs(b.y - a.y) < 2 && b.x < a.x)) { top = b; bot = a; }
  const y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y);
  let hit = lines.filter(l => l.bottom > y1 && l.top < y2 || (y2 - y1 < 2 && l.top <= y1 && l.bottom >= y1));
  const xmin = Math.min(a.x, b.x) - 30, xmax = Math.max(a.x, b.x) + 30;
  if (hit.length > 1) hit = hit.filter(l => l.x2 > xmin && l.x1 < xmax); else hit = hit.filter(l => l.x2 > Math.min(a.x, b.x) && l.x1 < Math.max(a.x, b.x));
  hit.sort((p, q) => p.y - q.y || p.x1 - q.x1);
  const segs = [];
  if (hit.length === 1) { const l = hit[0]; segs.push([l, Math.max(Math.min(a.x, b.x), l.x1), Math.min(Math.max(a.x, b.x), l.x2)]); }
  else if (hit.length > 1) {
    const firstY = hit[0].y, lastY = hit[hit.length - 1].y;
    for (const l of hit) {
      let s = l.x1, e = l.x2;
      if (Math.abs(l.y - firstY) < 1 && l.x2 > top.x) s = Math.max(s, top.x);
      if (Math.abs(l.y - lastY) < 1 && l.x1 < bot.x) e = Math.min(e, bot.x);
      if (e - s > 1) segs.push([l, s, e]);
    }
  }
  const out = [];
  if (!segs.length) {
    const r = { x: Math.min(a.x, b.x), y: y1, w: Math.abs(b.x - a.x), h: y2 - y1 };
    if (r.w < 3) return out;
    if (kind === 'highlight') { if (r.h < 3) return out; out.push({ id: uid(), type: 'highlight', ...clone(DEF.highlight), ...r }); }
    else { const yy = kind === 'underline' ? y2 : (y1 + y2) / 2; out.push({ id: uid(), type: 'line', kind, ...clone(DEF[kind]), x1: r.x, y1: yy, x2: r.x + r.w, y2: yy }); }
    return out;
  }
  for (const [l, s, e] of segs) {
    if (kind === 'highlight') out.push({ id: uid(), type: 'highlight', ...clone(DEF.highlight), x: s, y: l.y - l.fs * 0.82, w: e - s, h: l.fs * 1.02 });
    else { const yy = kind === 'underline' ? l.y + l.fs * 0.13 : l.y - l.fs * 0.3; out.push({ id: uid(), type: 'line', kind, ...clone(DEF[kind]), strokeW: Math.max(0.6, +(l.fs * 0.07).toFixed(2)), x1: s, y1: yy, x2: e, y2: yy }); }
  }
  return out;
}

/* ------------------------------------------------------------------ outils */
function setTool(t, silent = false) {
  if (S.editing) finishEdit();
  S.tool = t;
  document.querySelectorAll('#toolbar [data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === t));
  const pe = $('#pages'); pe.className = 't-' + (DRAW_TOOLS.includes(t) ? 'draw' : t) + (t === 'select' ? ' t-select' : '');
  renderAllOverlays(); renderProps();
  if (!silent && t === 'edittext' && S.pages.length) toast('Clic sur un bloc pour le modifier · Alt+clic : une ligne · clic droit : supprimer', 4000);
}

/* ------------------------------------------------------------------ panneau propriétés */
function renderProps() {
  const box = $('#propsInner'); box.innerHTML = '';
  const f = S.sel ? findObj(S.sel) : null;
  let target, type, title;
  if (f) { target = f.o; type = f.o.type === 'line' ? f.o.kind : f.o.type; title = { text: 'Zone de texte', cover: 'Cache', highlight: 'Surlignage', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Ligne', arrow: 'Flèche', underline: 'Soulignement', strike: 'Texte barré', ink: 'Crayon', image: 'Image' }[type]; }
  else if (DEF[S.tool]) { target = DEF[S.tool]; type = S.tool; title = TOOL_NAMES[S.tool] + ' — réglages'; }
  else {
    box.innerHTML = `<h4>${TOOL_NAMES[S.tool] || ''}</h4><div class="tip">${S.tool === 'edittext'
      ? 'Les blocs de texte du PDF sont entourés de pointillés.<br><br><b>Clic</b> : modifier le bloc<br><b>Alt+clic</b> : une seule ligne<br><b>Clic droit</b> : supprimer le bloc<br><br>Le bloc devient une zone de texte libre : tu peux la déplacer, l’élargir, changer la police, ou la supprimer avec Suppr.'
      : S.pages.length ? 'Clique sur un objet pour le sélectionner et voir ses réglages ici.<br><br>Glisse pour déplacer, tire les poignées pour redimensionner.' : 'Ouvre un PDF pour commencer.'}</div>`;
    if (S.hasForms && S.pages.length) {
      const d = document.createElement('div'); d.innerHTML = `<h4 style="margin-top:18px">Formulaire</h4><div class="tip">Ce PDF contient des champs à remplir (en bleu). <b>Tab</b> passe au champ suivant.</div>
        <label class="prow" style="margin-top:10px"><input type="checkbox" id="flattenCb" ${S.flatten ? 'checked' : ''}> Aplatir à l’enregistrement</label>
        <div class="tip">Coché : les réponses deviennent du texte figé (plus modifiables, s’affichent partout). Décoché : le PDF reste remplissable.</div>`;
      box.appendChild(d); d.querySelector('#flattenCb').onchange = (e) => { S.flatten = e.target.checked; };
    }
    return;
  }
  const h = document.createElement('h4'); h.textContent = title; box.appendChild(h);
  const apply = (fn) => { fn(target); if (f) { if (DEF[type]) Object.assign(DEF[type], pickStyle(target, type)); renderOverlay(f.pi); commit(); } };
  const row = (label, ...els) => { const r = document.createElement('div'); r.className = 'prow'; const l = document.createElement('label'); l.textContent = label; r.append(l, ...els); box.appendChild(r); return r; };
  const color = (key, nullable = false) => {
    const i = document.createElement('input'); i.type = 'color'; i.value = target[key] || '#ffffff';
    i.oninput = () => { target[key] = i.value; if (cb) cb.checked = true; if (f) renderOverlay(f.pi); };
    i.onchange = () => apply(o => o[key] = i.value);
    let cb = null;
    if (nullable) { cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!target[key]; cb.onchange = () => apply(o => o[key] = cb.checked ? i.value : null); return [cb, i]; }
    return [i];
  };
  const num = (key, min, max, step) => { const i = document.createElement('input'); i.type = 'number'; i.min = min; i.max = max; i.step = step; i.value = +(+target[key]).toFixed(2); i.onchange = () => { const v = parseFloat(i.value); if (!isNaN(v)) apply(o => o[key] = Math.max(min, Math.min(max, v))); }; return i; };
  const range = (key) => { const i = document.createElement('input'); i.type = 'range'; i.min = 0.05; i.max = 1; i.step = 0.05; i.value = target[key] ?? 1; i.oninput = () => { target[key] = +i.value; if (f) renderOverlay(f.pi); }; i.onchange = () => apply(o => o[key] = +i.value); return i; };
  const seg = (key, opts) => { const s = document.createElement('div'); s.className = 'seg'; for (const [v, lab, tt] of opts) { const b = document.createElement('button'); b.innerHTML = lab; b.title = tt || ''; if (target[key] === v) b.classList.add('on'); b.onclick = () => { apply(o => o[key] = v); renderProps(); }; s.appendChild(b); } return s; };
  const toggle = (key, lab, tt) => { const b = document.createElement('button'); b.innerHTML = lab; b.title = tt; if (target[key]) b.classList.add('on'); b.onclick = async () => { await ensureFont({ ...target, [key]: !target[key] }); apply(o => o[key] = !o[key]); renderProps(); }; return b; };

  if (type === 'text') {
    const sel = document.createElement('select');
    for (const k of Object.keys(FONT_CSS)) sel.add(new Option(FONT_LABEL[k], k));
    const all = Object.values(FAMILIES).sort((a, b) => a.name.localeCompare(b.name));
    const pdfF = all.filter(f => f.pdf), devF = all.filter(f => !f.pdf);
    if (pdfF.length) { const g = document.createElement('optgroup'); g.label = '★ Police d’origine (intégrée au PDF)'; pdfF.forEach(f => g.appendChild(new Option('★ ' + f.name + ' (d’origine)', f.id))); sel.insertBefore(g, sel.firstChild); }
    if (devF.length) { const g = document.createElement('optgroup'); g.label = 'Polices de l’appareil / chargées'; devF.forEach(f => g.appendChild(new Option(f.name, f.id))); sel.appendChild(g); }
    sel.value = target.font;
    sel.onchange = async () => { const v = sel.value; const tmp = { ...target, font: v }; if (FAMILIES[v]?.pdf && !FAMILIES[v].fallback) FAMILIES[v].fallback = matchFamily(FAMILIES[v].name) || 'helv'; if (await ensureFont(tmp)) apply(o => o.font = tmp.font); renderProps(); };
    row('Police', sel);
    const fb = document.createElement('div'); fb.className = 'seg';
    if (LOCAL_STATE !== 'ok' && window.queryLocalFonts) { const b = document.createElement('button'); b.textContent = '🖥 Polices du PC'; b.title = 'Autoriser l’appli à lire les polices installées (Chrome/Edge)'; b.onclick = async () => { const ok = await loadLocalFonts(); toast(ok ? `${Object.keys(FAMILIES).length} polices disponibles` : LOCAL_STATE === 'unsupported' ? 'Ce navigateur ne permet pas de lire les polices du PC : utilise Chrome ou Edge.' : 'Accès refusé. Autorise « Polices » dans les paramètres du site (cadenas à gauche de l’adresse).', 5000); renderProps(); }; fb.appendChild(b); }
    const ub = document.createElement('button'); ub.textContent = '📂 Fichier .ttf'; ub.title = 'Charger un fichier de police (.ttf ou .otf)'; ub.onclick = () => { $('#fontInput').onchange = async (e) => { const id = await loadFontFiles([...e.target.files]); e.target.value = ''; if (id) { const tmp = { ...target, font: id }; if (await ensureFont(tmp)) apply(o => o.font = tmp.font); toast('Police chargée : ' + FAMILIES[id].name); } renderProps(); }; $('#fontInput').click(); }; fb.appendChild(ub);
    row('', fb);
    if (f) { const miss = missingChars(target); if (miss) { const w = document.createElement('div'); w.className = 'tip'; const fbId = FAMILIES[target.font]?.fallback || 'helv'; const same = FAMILIES[fbId] && normName(FAMILIES[fbId].name) === normName(FAMILIES[target.font].name);
        w.innerHTML = same ? `Lettres absentes du PDF (<b>${miss.replace(/[<&]/g, '')}</b>) complétées avec ${FAMILIES[fbId].name} installée sur l’appareil : rendu identique.`
          : `Caractères absents de la police d’origine : <b>${miss.replace(/[<&]/g, '')}</b><br>→ affichés en ${fontLabel(fbId)}. Pour un rendu 100 % homogène, choisis une police de l’appareil ou charge son fichier .ttf.`; box.appendChild(w); } }
    const st = document.createElement('div'); st.className = 'seg'; st.append(toggle('bold', '<b>G</b>', 'Gras'), toggle('italic', '<i>I</i>', 'Italique'));
    row('Taille', num('size', 4, 200, 0.5), st);
    row('Couleur', ...color('color'));
    row('Alignement', seg('align', [['left', '⯇', 'Gauche'], ['center', '≡', 'Centré'], ['right', '⯈', 'Droite']]));
    row('Interligne', num('lh', 0.8, 4, 0.05));
    row('Fond', ...color('bg', true));
    row('Bordure', ...color('border', true), num('borderW', 0.25, 10, 0.25));
    if (f) { const tip = document.createElement('div'); tip.className = 'tip'; tip.innerHTML = 'Double-clic pour modifier le texte. Tire les poignées gauche/droite pour changer la largeur.' + (target.coverId ? '<br><br>Texte issu du PDF : l’original est masqué par un cache (en dessous). Supprimer cette zone = supprimer le texte.' : '') + '<br><br>La police du PDF est cherchée sur ton PC et intégrée au fichier. Si elle manque, charge son fichier .ttf.'; box.appendChild(tip); }
  } else if (type === 'cover') {
    row('Couleur', ...color('color'));
    if (f) { const b = document.createElement('button'); b.textContent = '🎯 Couleur du fond auto'; b.onclick = () => { const c = sampleColors(f.pg, { x: target.x, y: target.y, w: target.w, h: target.h }); apply(o => o.color = c.bg); renderProps(); }; row('', b); }
  } else if (type === 'highlight') {
    row('Couleur', ...color('color')); row('Opacité', range('opacity'));
    const pal = document.createElement('div'); pal.className = 'seg';
    for (const c of ['#fde047', '#86efac', '#93c5fd', '#f9a8d4', '#fdba74']) { const b = document.createElement('button'); b.style.background = c; b.innerHTML = '&nbsp;&nbsp;'; b.onclick = () => { apply(o => o.color = c); renderProps(); }; pal.appendChild(b); }
    row('', pal);
  } else if (['rect', 'ellipse'].includes(type)) {
    row('Contour', ...color('stroke')); row('Épaisseur', num('strokeW', 0.25, 30, 0.5)); row('Remplissage', ...color('fill', true)); row('Opacité', range('opacity'));
  } else if (['line', 'arrow', 'underline', 'strike'].includes(type)) {
    row('Couleur', ...color('stroke')); row('Épaisseur', num('strokeW', 0.25, 30, 0.25));
    if (f) row('Type', seg('kind', [['line', '╱', 'Ligne'], ['arrow', '➚', 'Flèche']]));
  } else if (type === 'ink') {
    row('Couleur', ...color('stroke')); row('Épaisseur', num('strokeW', 0.25, 30, 0.5)); row('Opacité', range('opacity'));
  } else if (type === 'image') {
    row('Opacité', range('opacity'));
    const tip = document.createElement('div'); tip.className = 'tip'; tip.textContent = 'Les poignées d’angle gardent les proportions (Maj pour déformer).'; box.appendChild(tip);
  }
  if (f) {
    const bt = document.createElement('div'); bt.className = 'pbtns';
    const mk = (lab, fn, cls) => { const b = document.createElement('button'); b.textContent = lab; if (cls) b.className = cls; b.onclick = fn; bt.appendChild(b); };
    if (type === 'text') mk('✎ Modifier', () => startEdit(target.id));
    mk('⧉ Dupliquer', duplicateSel);
    mk('⬆ Devant', () => zorder(1)); mk('⬇ Derrière', () => zorder(-1));
    mk('🗑 Supprimer', deleteSel, 'danger');
    box.appendChild(bt);
  }
}
function pickStyle(o, type) { const out = {}; for (const k of Object.keys(DEF[type] || {})) if (k in o) out[k] = o[k]; return out; }
function deleteSel() { const f = S.sel && findObj(S.sel); if (!f) return; f.pg.objects = f.pg.objects.filter(o => o.id !== S.sel); S.sel = null; S.editing = null; commit(); renderOverlay(f.pi); renderProps(); }
function duplicateSel() { const f = S.sel && findObj(S.sel); if (!f) return; const c = clone(f.o); c.id = uid(); delete c.coverId; moveObj(c, 10, 10); f.pg.objects.push(c); S.sel = c.id; commit(); renderOverlay(f.pi); renderProps(); }
function zorder(dir) { const f = S.sel && findObj(S.sel); if (!f) return; const a = f.pg.objects; const i = a.indexOf(f.o); a.splice(i, 1); if (dir > 0) a.push(f.o); else a.unshift(f.o); commit(); renderOverlay(f.pi); }

/* ------------------------------------------------------------------ images & signature */
async function addImageFile(file, pi = S.current, at = null) {
  const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
  return addImageDataUrl(dataUrl, pi, at, file.type);
}
async function addImageDataUrl(dataUrl, pi = S.current, at = null, mime = '', maxW = 260) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = dataUrl; });
  let bytes, type;
  if (/jpe?g/.test(mime) || dataUrl.startsWith('data:image/jpeg')) { type = 'jpg'; }
  else if (dataUrl.startsWith('data:image/png')) { type = 'png'; }
  else { const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0); dataUrl = c.toDataURL('image/png'); type = 'png'; }
  bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), c => c.charCodeAt(0));
  const id = uid(); IMAGES[id] = { dataUrl, bytes, type, w: img.naturalWidth, h: img.naturalHeight };
  const pg = S.pages[pi]; const { w: PW, h: PH } = pageSize(pg);
  let w = Math.min(maxW, PW * 0.6, img.naturalWidth * 0.75); let h = w * img.naturalHeight / img.naturalWidth;
  if (h > PH * 0.6) { h = PH * 0.6; w = h * img.naturalWidth / img.naturalHeight; }
  let x, y;
  if (at) { x = at.x - w / 2; y = at.y - h / 2; }
  else { const el = pageEl(pi), vr = $('#viewer').getBoundingClientRect(), r = el.getBoundingClientRect(); x = PW / 2 - w / 2; y = Math.max(10, Math.min(PH - h - 10, ((vr.top + vr.height / 2) - r.top) / S.zoom - h / 2)); }
  const o = { id: uid(), type: 'image', imgId: id, x, y, w, h, opacity: 1 };
  pg.objects.push(o); S.sel = o.id; setTool('select', true); commit(); renderOverlay(pi); renderProps();
}
const SIG_KEY = 'plumepdf.signatures';
const loadSigs = () => { try { return JSON.parse(localStorage.getItem(SIG_KEY) || '[]'); } catch (e) { return []; } };
const saveSigs = (a) => { try { localStorage.setItem(SIG_KEY, JSON.stringify(a.slice(0, 6))); } catch (e) { } };
function openSignature() {
  if (!S.pages.length) return toast('Ouvre d’abord un PDF.');
  const dlg = $('#sigDialog'), pad = $('#sigPad'), ctx = pad.getContext('2d');
  pad.width = 560 * DPR; pad.height = 200 * DPR; ctx.scale(DPR, DPR); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  let drawing = false, last = null, has = false;
  const P = (e) => { const r = pad.getBoundingClientRect(); return [(e.clientX - r.left) * 560 / r.width, (e.clientY - r.top) * 200 / r.height]; };
  pad.onpointerdown = (e) => { drawing = true; last = P(e); pad.setPointerCapture(e.pointerId); };
  pad.onpointermove = (e) => { if (!drawing) return; const p = P(e); ctx.strokeStyle = $('#sigColor').value; ctx.lineWidth = 2.6; ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(...p); ctx.stroke(); last = p; has = true; };
  pad.onpointerup = () => drawing = false;
  $('#sigClear').onclick = () => { ctx.clearRect(0, 0, 560, 200); has = false; };
  const saved = $('#sigSaved'); saved.innerHTML = '';
  const sigs = loadSigs();
  sigs.forEach((s, i) => { const d = document.createElement('div'); d.className = 'sig'; d.innerHTML = `<img src="${s}"><button class="x" title="Oublier">×</button>`; d.querySelector('img').onclick = () => { dlg.close(); addImageDataUrl(s, S.current, null, 'image/png', 160); }; d.querySelector('.x').onclick = (e) => { e.stopPropagation(); sigs.splice(i, 1); saveSigs(sigs); d.remove(); }; saved.appendChild(d); });
  $('#sigCancel').onclick = () => dlg.close();
  $('#sigOk').onclick = () => {
    if (!has) return toast('Dessine d’abord ta signature.');
    const url = trimCanvas(pad); if ($('#sigRemember').checked) saveSigs([url, ...sigs]);
    dlg.close(); addImageDataUrl(url, S.current, null, 'image/png', 160);
  };
  ctx.clearRect(0, 0, 560, 200); dlg.showModal();
}
function trimCanvas(c) {
  const ctx = c.getContext('2d'); const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
  let x1 = width, y1 = height, x2 = 0, y2 = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 10) { if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
  const m = 6, w = x2 - x1 + 2 * m, h = y2 - y1 + 2 * m; const o = document.createElement('canvas'); o.width = w; o.height = h;
  o.getContext('2d').drawImage(c, x1 - m, y1 - m, w, h, 0, 0, w, h); return o.toDataURL('image/png');
}


/* ------------------------------------------------------------------ formulaires (CERFA…) */
const annCache = new Map();
async function getWidgets(pg) {
  if (pg.src == null) return [];
  const key = `${pg.src}:${pg.idx}`;
  if (!annCache.has(key)) {
    annCache.set(key, (async () => {
      const page = await S.sources[pg.src].pdf.getPage(pg.idx + 1);
      const anns = await page.getAnnotations({ intent: 'display' });
      return anns.filter(a => a.annotationType === 20 && a.fieldType && !a.hidden && !a.pushButton && a.fieldName);
    })());
  }
  return annCache.get(key);
}
function initialValue(a) {
  if (a.fieldType === 'Btn') return a.fieldValue && a.fieldValue !== 'Off' ? String(a.fieldValue) : 'Off';
  if (a.fieldType === 'Ch') return Array.isArray(a.fieldValue) ? (a.fieldValue[0] ?? '') : (a.fieldValue ?? '');
  return a.fieldValue ?? '';
}
function formVal(src, a) { const v = S.forms[src]?.[a.fieldName]; return v !== undefined ? v : initialValue(a); }
const onValue = (a) => a.checkBox ? a.exportValue : a.buttonValue;
let formCommitT = 0;
function setFormVal(src, name, v, from) {
  (S.forms[src] || (S.forms[src] = {}))[name] = v;
  document.querySelectorAll(`.fw[data-src="${src}"]`).forEach(el => { if (el.dataset.name === name && el !== from) el._sync?.(); });
  setDirty(); clearTimeout(formCommitT); formCommitT = setTimeout(commit, 500);
}
function widgetRect(pg, a) {
  const V = vpTransform(pg.view, totalRot(pg)).t; const r = a.rect;
  const p1 = [V[0] * r[0] + V[2] * r[1] + V[4], V[1] * r[0] + V[3] * r[1] + V[5]];
  const p2 = [V[0] * r[2] + V[2] * r[3] + V[4], V[1] * r[2] + V[3] * r[3] + V[5]];
  return { x: Math.min(p1[0], p2[0]), y: Math.min(p1[1], p2[1]), w: Math.abs(p2[0] - p1[0]), h: Math.abs(p2[1] - p1[1]) };
}
function autoSize(a, r) { const fs = a.defaultAppearanceData?.fontSize; if (a.multiLine) return fs > 0 && fs <= 16 ? fs : 10; if (fs > 0 && fs <= r.h) return fs; return Math.max(6, Math.min(r.h * 0.68, 13)); }
async function buildFormLayer(pi, el) {
  const pg = S.pages[pi]; if (pg.src == null) return;
  const ws = await getWidgets(pg); if (!ws.length || !el.isConnected) return;
  const layer = document.createElement('div'); layer.className = 'formlayer'; el.appendChild(layer);
  const z = S.zoom, src = pg.src;
  for (const a of ws) {
    const r = widgetRect(pg, a); let node;
    const col = a.defaultAppearanceData?.fontColor; const color = col ? `rgb(${col[0]},${col[1]},${col[2]})` : '#000';
    if (a.fieldType === 'Tx') {
      node = document.createElement(a.multiLine ? 'textarea' : 'input');
      const fs = autoSize(a, r);
      node.style.fontSize = fs * z + 'px'; node.style.color = color;
      node.style.textAlign = ['left', 'center', 'right'][a.textAlignment || 0];
      if (a.maxLen > 0) node.maxLength = a.maxLen;
      if (a.comb && a.maxLen > 0) {
        const cell = r.w / a.maxLen; const cw = 0.6 * fs;
        Object.assign(node.style, { fontFamily: FONT_CSS.cour, letterSpacing: (cell - cw) * z + 'px', paddingLeft: (cell - cw) / 2 * z + 'px', textAlign: 'left' });
      }
      node._sync = () => { node.value = formVal(src, a); };
      node.addEventListener('input', () => setFormVal(src, a.fieldName, node.value, node));
    } else if (a.fieldType === 'Btn') {
      node = document.createElement('button'); node.type = 'button'; node.className = 'fw-check' + (a.radioButton ? ' radio' : '');
      node.style.fontSize = Math.min(r.w, r.h) * 0.8 * z + 'px'; node.style.color = color;
      node._sync = () => { const on = formVal(src, a) === onValue(a); node.textContent = on ? (a.radioButton ? '●' : '✔') : ''; node.setAttribute('aria-pressed', on); };
      node.addEventListener('click', () => {
        const on = formVal(src, a) === onValue(a);
        setFormVal(src, a.fieldName, on ? 'Off' : onValue(a), node); node._sync();
      });
    } else if (a.fieldType === 'Ch') {
      node = document.createElement('select');
      node.style.fontSize = autoSize(a, r) * z + 'px';
      if (a.combo) node.add(new Option('', ''));
      for (const o of a.options || []) node.add(new Option(o.displayValue ?? o.exportValue, o.exportValue ?? o.displayValue));
      if (!a.combo) node.size = Math.max(2, Math.round(r.h / 14));
      node._sync = () => { node.value = formVal(src, a); };
      node.addEventListener('change', () => setFormVal(src, a.fieldName, node.value, node));
    } else continue;
    node.classList.add('fw'); node.dataset.src = src; node.dataset.name = a.fieldName;
    node.title = a.alternativeText || a.fieldName;
    if (a.readOnly) node.disabled = true;
    place(node, r.x, r.y, r.w, r.h);
    node._sync(); layer.appendChild(node);
  }
  if (!S.hasForms) { S.hasForms = true; renderProps(); toast('📝 Formulaire remplissable détecté : clique dans les champs bleus pour les remplir.', 4500); }
}
// Remplit les champs dans le document pdf-lib source ; renvoie les noms qui n'ont pas pu l'être
function applyForms(libDoc, src) {
  const vals = S.forms[src]; const failed = new Set();
  if (!vals || !Object.keys(vals).length) return failed;
  let form; try { form = libDoc.getForm(); } catch (e) { Object.keys(vals).forEach(n => failed.add(n)); return failed; }
  try { form.deleteXFA(); } catch (e) { }
  const helv = faceOf({ font: 'helv' });
  for (const [name, v] of Object.entries(vals)) {
    try {
      const f = form.getField(name);
      if (f instanceof PDFTextField) {
        let t = sanitize(String(v ?? ''), helv); const ml = f.getMaxLength(); if (ml) t = t.slice(0, ml);
        if (f.isMultiline()) { const da = f.acroField.getDefaultAppearance?.() || ''; const m = da.match(/([\d.]+)\s+Tf/); if (!m || +m[1] === 0 || +m[1] > 16) f.setFontSize(10); }
        f.setText(t || undefined);
      }
      else if (f instanceof PDFCheckBox) { v && v !== 'Off' ? f.check() : f.uncheck(); }
      else if (f instanceof PDFRadioGroup) {
        if (!v || v === 'Off') f.clear();
        else {
          const opts = f.getOptions(); const ws = f.acroField.getWidgets();
          const idx = ws.findIndex(w => { const on = w.getOnValue(); return on && (on.decodeText?.() === v || String(on) === '/' + v); });
          f.select(idx >= 0 && opts[idx] !== undefined ? opts[idx] : opts.includes(v) ? v : (() => { throw new Error('option ' + v); })());
        }
      }
      else if (f instanceof PDFDropdown || f instanceof PDFOptionList) { if (!v) f.clear(); else { try { f.select(v); } catch (e) { const a = findAnnOpt(src, name, v); if (a) f.select(a); else throw e; } } }
      else failed.add(name);
    } catch (e) { console.warn('Champ', name, e); failed.add(name); }
  }
  try { form.updateFieldAppearances(); } catch (e) { console.warn(e); }
  return failed;
}
function findAnnOpt(src, name, v) {
  for (const [k, p] of annCache) { if (!k.startsWith(src + ':') || !p.value) continue; for (const a of p.value) if (a.fieldName === name) { const o = (a.options || []).find(o => o.exportValue === v); if (o) return o.displayValue; } }
  return null;
}
function registerFields(out, page, seen) {
  const annots = page.node.Annots(); if (!annots) return;
  const acro = out.getForm().acroForm;
  for (let i = 0; i < annots.size(); i++) {
    let ref = annots.get(i); let d = out.context.lookup(ref);
    if (!(d instanceof PDFDict) || String(d.get(PDFName.of('Subtype'))) !== '/Widget') continue;
    let guard = 0; while (d.get(PDFName.of('Parent')) && guard++ < 30) { ref = d.get(PDFName.of('Parent')); d = out.context.lookup(ref); }
    if (!(ref instanceof PDFRef) || seen.has(ref.toString())) continue;
    seen.add(ref.toString()); acro.addField(ref);
  }
}
// Secours : valeurs dessinées directement sur la page si un champ résiste à pdf-lib
async function drawFailedFields(page, pg, failed, H, font) {
  if (!failed?.size) return;
  for (const a of await getWidgets(pg)) {
    if (!failed.has(a.fieldName)) continue;
    const r = widgetRect(pg, a); const v = formVal(pg.src, a);
    if (a.fieldType === 'Btn') { if (v === onValue(a)) page.drawText(a.radioButton ? 'o' : 'X', { x: r.x + r.w * 0.2, y: H - r.y - r.h * 0.8, size: r.h * 0.8, font }); continue; }
    const t = sanitize(String(v || ''), faceOf({ font: 'helv' })); if (!t) continue;
    const fs = autoSize(a, r);
    t.split('\n').forEach((ln, i) => page.drawText(ln, { x: r.x + 2, y: H - r.y - (a.multiLine ? fs * (i + 1) : (r.h + fs * 0.7) / 2), size: fs, font }));
  }
}

/* ------------------------------------------------------------------ export PDF */
async function buildPdf() {
  if (S.editing) finishEdit();
  const out = await PDFDocument.create();
  const libDocs = {}, fonts = {}, imgs = {}, failedBySrc = {}, seenFields = new Set();
  let formCopied = false;
  out.registerFontkit(fontkit);
  const font = async (face) => fonts[face.key] || (fonts[face.key] = face.std ? await out.embedFont(StandardFonts[face.std]) : await out.embedFont(face.bytes, { subset: face.subset }));
  for (const pg of S.pages) {
    let page;
    if (pg.src == null) page = out.addPage([pg.view[2] - pg.view[0], pg.view[3] - pg.view[1]]);
    else {
      if (!libDocs[pg.src]) {
        const ld = libDocs[pg.src] = await PDFDocument.load(S.sources[pg.src].bytes, { ignoreEncryption: true, updateMetadata: false });
        failedBySrc[pg.src] = applyForms(ld, pg.src);
        if (S.flatten) { try { ld.getForm().flatten(); } catch (e) { console.warn('Aplatissement', e); } }
      }
      const ld = libDocs[pg.src];
      const [cp] = await out.copyPages(ld, [pg.idx]); page = out.addPage(cp);
      if (!S.flatten) {
        try {
          registerFields(out, page, seenFields);
          if (seenFields.size && !formCopied) {
            const sd = ld.catalog.lookup(PDFName.of('AcroForm'));
            if (sd instanceof PDFDict) {
              const cop = PDFObjectCopier.for(ld.context, out.context); const od = out.getForm().acroForm.dict;
              for (const k of ['DR', 'DA', 'Q']) { const v = sd.get(PDFName.of(k)); if (v) od.set(PDFName.of(k), cop.copy(v)); }
            }
            formCopied = true;
          }
        } catch (e) { console.warn('Champs', e); }
      }
    }
    const tr = totalRot(pg); page.setRotation(degrees(tr));
    const failed = pg.src != null ? failedBySrc[pg.src] : null;
    if (!pg.objects.length && !failed?.size) continue;
    const vp = vpTransform(pg.view, tr); const H = vp.h;
    const M = mul(inv(vp.t), [1, 0, 0, -1, 0, H]); // espace « affichage » (origine en bas à gauche) -> espace PDF
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...M));
    for (const o of pg.objects) {
      if (o.type === 'cover') page.drawRectangle({ x: o.x, y: H - o.y - o.h, width: o.w, height: o.h, color: hex2rgb(o.color) });
      else if (o.type === 'highlight') page.drawRectangle({ x: o.x, y: H - o.y - o.h, width: o.w, height: o.h, color: hex2rgb(o.color), opacity: Math.min(1, o.opacity + 0.15), blendMode: BlendMode.Multiply });
      else if (o.type === 'rect' || o.type === 'ellipse') {
        const opt = { borderColor: hex2rgb(o.stroke), borderWidth: o.strokeW, opacity: o.opacity, borderOpacity: o.opacity };
        if (o.fill) opt.color = hex2rgb(o.fill);
        if (o.type === 'rect') page.drawRectangle({ x: o.x, y: H - o.y - o.h, width: o.w, height: o.h, ...opt });
        else page.drawEllipse({ x: o.x + o.w / 2, y: H - o.y - o.h / 2, xScale: o.w / 2, yScale: o.h / 2, ...opt });
      } else if (o.type === 'line') {
        page.drawLine({ start: { x: o.x1, y: H - o.y1 }, end: { x: o.x2, y: H - o.y2 }, thickness: o.strokeW, color: hex2rgb(o.stroke), lineCap: LineCapStyle.Round });
        if (o.kind === 'arrow') page.drawSvgPath(arrowHead(o), { x: 0, y: H, color: hex2rgb(o.stroke) });
      } else if (o.type === 'ink') {
        page.drawSvgPath(shapePath(o), { x: 0, y: H, borderColor: hex2rgb(o.stroke), borderWidth: o.strokeW, borderLineCap: LineCapStyle.Round, borderOpacity: o.opacity ?? 1 });
      } else if (o.type === 'image') {
        const im = IMAGES[o.imgId]; if (!im) continue;
        if (!imgs[o.imgId]) imgs[o.imgId] = im.type === 'jpg' ? await out.embedJpg(im.bytes) : await out.embedPng(im.bytes);
        page.drawImage(imgs[o.imgId], { x: o.x, y: H - o.y - o.h, width: o.w, height: o.h, opacity: o.opacity ?? 1 });
      } else if (o.type === 'text') {
        const b = bbox(o);
        if (o.bg) page.drawRectangle({ x: b.x, y: H - b.y - b.h, width: b.w, height: b.h, color: hex2rgb(o.bg) });
        if (o.border) page.drawRectangle({ x: b.x + o.borderW / 2, y: H - b.y - b.h + o.borderW / 2, width: b.w - o.borderW, height: b.h - o.borderW, borderColor: hex2rgb(o.border), borderWidth: o.borderW });
        const L = o.lh * o.size, off = baseOff(o), avail = o.w - 2 * o.pad;
        const lines = layoutText(o);
        for (let i = 0; i < lines.length; i++) {
          const ln = lines[i]; if (!ln) continue; const w = textW(ln, o);
          let x = o.x + o.pad + (o.align === 'center' ? (avail - w) / 2 : o.align === 'right' ? avail - w : 0);
          for (const r of runs(ln, o)) {
            const t = sanitize(r.t, r.face); if (!t) continue; const f = await font(r.face);
            page.drawText(t, { x, y: H - (o.y + o.pad + i * L + off), size: o.size, font: f, color: hex2rgb(o.color) });
            x += r.face.pdf.widthOfTextAtSize(t, o.size);
          }
        }
      }
    }
    if (failed?.size) await drawFailedFields(page, pg, failed, H, await font(faceOf({ font: 'helv' })));
    page.pushOperators(popGraphicsState());
  }
  out.setProducer('PlumePDF'); out.setModificationDate(new Date());
  return out.save();
}
function outName() { return (S.fileName || 'document.pdf').replace(/(_modifié)?\.pdf$/i, '') + '_modifié.pdf'; }
async function save(asNew = false) {
  if (!S.pages.length) return;
  try {
    toast('Enregistrement…', 10000);
    const bytes = await buildPdf();
    if (!asNew && S.fileHandle?.createWritable) {
      const w = await S.fileHandle.createWritable(); await w.write(bytes); await w.close();
      setDirty(false); return toast('✔ Enregistré dans « ' + S.fileName + ' »');
    }
    if (window.showSaveFilePicker) {
      try {
        const h = await showSaveFilePicker({ suggestedName: outName(), types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }] });
        const w = await h.createWritable(); await w.write(bytes); await w.close();
        S.fileHandle = h; S.fileName = h.name; setDirty(false); return toast('✔ Enregistré sous « ' + h.name + ' »');
      } catch (e) { if (e.name === 'AbortError') return toast('Enregistrement annulé', 1200); throw e; }
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const a = document.createElement('a'); a.href = url; a.download = outName(); document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    setDirty(false); toast('✔ Téléchargé : ' + outName());
  } catch (e) { console.error(e); toast('Échec de l’enregistrement : ' + e.message, 6000); }
}
window.__plume = { S, buildPdf, canvasReady, IMAGES, setTool, getText, convertBlock, openBytes, renderAllOverlays, commit, rotatePage, insertBlank, movePage, deletePage, findObj };

/* ------------------------------------------------------------------ zoom */
function setZoom(z, anchor) {
  z = Math.max(0.25, Math.min(5, Math.round(z * 100) / 100)); if (z === S.zoom) return;
  const v = $('#viewer'); const ay = anchor ?? v.clientHeight / 2; const ratio = (v.scrollTop + ay) / v.scrollHeight;
  S.zoom = z; $('#zoomLabel').textContent = Math.round(z * 100) + ' %';
  buildView(); v.scrollTop = ratio * v.scrollHeight - ay;
}
function fitWidth(force) {
  if (!S.pages.length) return; const maxW = Math.max(...S.pages.map(p => pageSize(p).w));
  const z = Math.max(0.25, Math.min(3, ($('#viewer').clientWidth - 48) / maxW));
  if (force) { S.zoom = Math.round(z * 100) / 100; $('#zoomLabel').textContent = Math.round(S.zoom * 100) + ' %'; buildView(); } else setZoom(z);
}

/* ------------------------------------------------------------------ branchements UI */
function bind() {
  $('#btnOpen').onclick = openDialog; $('#btnOpen2').onclick = openDialog;
  $('#fileInput').onchange = async (e) => { const f = e.target.files[0]; if (f) await openBytes(new Uint8Array(await f.arrayBuffer()), f.name); e.target.value = ''; };
  $('#btnSave').onclick = () => save(false); $('#btnSaveAs').onclick = () => save(true);
  $('#btnUndo').onclick = undo; $('#btnRedo').onclick = redo;
  $('#btnZoomIn').onclick = () => setZoom(S.zoom * 1.2); $('#btnZoomOut').onclick = () => setZoom(S.zoom / 1.2); $('#btnFit').onclick = () => fitWidth();
  $('#btnBlank').onclick = insertBlank;
  $('#btnInsertPdf').onclick = () => $('#insertInput').click();
  $('#insertInput').onchange = async (e) => { const f = e.target.files[0]; if (f) await insertPdf(new Uint8Array(await f.arrayBuffer()), f.name, S.current + 1); e.target.value = ''; };
  $('#imageInput').onchange = async (e) => { const f = e.target.files[0]; if (f) await addImageFile(f); e.target.value = ''; };
  $('#btnHelp').onclick = () => $('#helpDialog').showModal(); $('#helpClose').onclick = () => $('#helpDialog').close();
  document.querySelectorAll('#toolbar [data-tool]').forEach(b => b.onclick = () => { if (!S.pages.length) return toast('Ouvre d’abord un PDF.'); setTool(b.dataset.tool); });
  document.querySelector('[data-action=image]').onclick = () => S.pages.length ? $('#imageInput').click() : toast('Ouvre d’abord un PDF.');
  document.querySelector('[data-action=signature]').onclick = openSignature;

  const viewer = $('#viewer');
  let raf = 0; viewer.addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(updateCurrentFromScroll); });
  viewer.addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); setZoom(S.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientY - viewer.getBoundingClientRect().top); } }, { passive: false });

  // glisser-déposer
  const isFiles = (e) => [...e.dataTransfer.types].includes('Files');
  viewer.addEventListener('dragover', (e) => { if (isFiles(e)) { e.preventDefault(); viewer.classList.add('drop'); } });
  viewer.addEventListener('dragleave', () => viewer.classList.remove('drop'));
  viewer.addEventListener('drop', async (e) => {
    if (!isFiles(e)) return; e.preventDefault(); viewer.classList.remove('drop');
    const f = e.dataTransfer.files[0]; if (!f) return;
    if (f.type.startsWith('image/') && S.pages.length) {
      const pEl = e.target.closest('.page'); const pi = pEl ? +pEl.dataset.pi : S.current;
      return addImageFile(f, pi, pEl ? ptIn(e, pi) : null);
    }
    if (/pdf$/i.test(f.type) || /\.pdf$/i.test(f.name)) {
      if (S.dirty && !confirm('Des modifications ne sont pas enregistrées. Ouvrir quand même ce fichier ?')) return;
      openBytes(new Uint8Array(await f.arrayBuffer()), f.name);
    }
  });
  const th = $('#thumbs');
  th.addEventListener('dragover', (e) => { if (isFiles(e) && S.pages.length) { e.preventDefault(); th.classList.add('drop'); } else if ([...e.dataTransfer.types].includes('text/x-page')) e.preventDefault(); });
  th.addEventListener('dragleave', () => th.classList.remove('drop'));
  th.addEventListener('drop', async (e) => {
    th.classList.remove('drop'); document.querySelectorAll('.thumb').forEach(x => x.classList.remove('drop-before', 'drop-after'));
    if (isFiles(e) && S.pages.length) { e.preventDefault(); for (const f of e.dataTransfer.files) if (/\.pdf$/i.test(f.name)) await insertPdf(new Uint8Array(await f.arrayBuffer()), f.name, S.current + 1); }
    else { const from = e.dataTransfer.getData('text/x-page'); if (from !== '') { e.preventDefault(); movePage(+from, S.pages.length); } }
  });

  // clavier
  document.addEventListener('keydown', (e) => {
    const inField = e.target.closest('input,select,textarea,[contenteditable]:not([contenteditable=false])') || document.querySelector('dialog[open]');
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (mod && k === 's') { e.preventDefault(); save(e.shiftKey); return; }
    if (mod && k === 'o') { e.preventDefault(); openDialog(); return; }
    if (inField) return;
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); redo(); return; }
    if (mod && k === 'd') { e.preventDefault(); duplicateSel(); return; }
    if (mod && k === 'c' && S.sel) { const f = findObj(S.sel); if (f) clipboard = clone(f.o); return; }
    if (mod && k === '0') { e.preventDefault(); fitWidth(); return; }
    if (mod && (k === '+' || k === '=')) { e.preventDefault(); setZoom(S.zoom * 1.2); return; }
    if (mod && k === '-') { e.preventDefault(); setZoom(S.zoom / 1.2); return; }
    if ((k === 'delete' || k === 'backspace') && S.sel) { e.preventDefault(); deleteSel(); return; }
    if (k === 'escape') { if (S.sel) { S.sel = null; renderAllOverlays(); renderProps(); } setTool('select', true); return; }
    if (k === 'enter' && S.sel) { const f = findObj(S.sel); if (f?.o.type === 'text') { e.preventDefault(); startEdit(S.sel); } return; }
    if (k.startsWith('arrow') && S.sel) {
      e.preventDefault(); const f = findObj(S.sel); const s = e.shiftKey ? 10 : 1;
      moveObj(f.o, k === 'arrowleft' ? -s : k === 'arrowright' ? s : 0, k === 'arrowup' ? -s : k === 'arrowdown' ? s : 0);
      renderOverlay(f.pi); clearTimeout(bind._n); bind._n = setTimeout(commit, 400); return;
    }
    if (mod || e.altKey || !S.pages.length) return;
    const map = { v: 'select', e: 'edittext', t: 'text', h: 'highlight', u: 'underline', k: 'strike', r: 'rect', o: 'ellipse', l: 'line', a: 'arrow', p: 'ink', w: 'cover' };
    if (map[k]) setTool(map[k]);
  });
  document.addEventListener('paste', async (e) => {
    if (!S.pages.length || e.target.closest('input,textarea,[contenteditable]:not([contenteditable=false])')) return;
    const file = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/'));
    if (file) { e.preventDefault(); return addImageFile(file); }
    if (clipboard) {
      e.preventDefault(); const c = clone(clipboard); c.id = uid(); delete c.coverId;
      const f = findObj(clipboard.id); if (f && f.pi === S.current) moveObj(c, 12, 12);
      S.pages[S.current].objects.push(c); S.sel = c.id; clipboard = clone(c); commit(); renderOverlay(S.current); renderProps(); return;
    }
    const txt = e.clipboardData?.getData('text/plain');
    if (txt) {
      e.preventDefault(); const pg = S.pages[S.current]; const { w: PW } = pageSize(pg);
      const t = { id: uid(), type: 'text', ...clone(DEF.text), text: txt, x: 40, y: 60, w: Math.min(400, PW - 80), h: 0 };
      pg.objects.push(t); S.sel = t.id; commit(); renderOverlay(S.current); renderProps();
    }
  });
  window.addEventListener('beforeunload', (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('resize', () => { clearTimeout(bind._r); bind._r = setTimeout(updateCurrentFromScroll, 150); });
}


/* ------------------------------------------------------------------ téléphone, installation, partage */
const isMobile = () => window.matchMedia('(max-width: 860px)').matches;
function bindMobile() {
  const body = document.body;
  $('#btnPages').onclick = () => { body.classList.toggle('show-pages'); body.classList.remove('show-props'); };
  $('#btnProps').onclick = () => { body.classList.toggle('show-props'); body.classList.remove('show-pages'); };
  $('#propsClose').onclick = () => body.classList.remove('show-props');
  $('#scrim').onclick = () => body.classList.remove('show-pages', 'show-props');
  // installation (Android / Chrome / Edge)
  let deferred = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; $('#btnInstall').hidden = false; });
  window.addEventListener('appinstalled', () => { $('#btnInstall').hidden = true; toast('✔ PlumePDF est installée'); });
  $('#btnInstall').onclick = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $('#btnInstall').hidden = true; };
  // partage (mail, WhatsApp, Drive… sur téléphone)
  try {
    if (navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(1)], 'a.pdf', { type: 'application/pdf' })] })) {
      $('#btnShare').hidden = false;
      $('#btnShare').onclick = async () => {
        try {
          toast('Préparation…', 8000);
          const bytes = await buildPdf(); const file = new File([bytes], outName(), { type: 'application/pdf' });
          await navigator.share({ files: [file], title: outName() }); toast('✔ Partagé', 1500); setDirty(false);
        } catch (e) { if (e.name !== 'AbortError') toast('Partage impossible : ' + e.message, 5000); else toast('Partage annulé', 1200); }
      };
    }
  } catch (e) { }
  // PDF ouvert depuis l'explorateur avec l'appli installée (ordinateur)
  if ('launchQueue' in window) window.launchQueue.setConsumer(async (p) => { const h = p.files?.[0]; if (!h) return; const f = await h.getFile(); openBytes(new Uint8Array(await f.arrayBuffer()), f.name, h); });
  // rotation de l'écran : réajuster la largeur
  let lastW = window.innerWidth;
  window.addEventListener('resize', () => { if (Math.abs(window.innerWidth - lastW) > 60 && isMobile() && S.pages.length) { lastW = window.innerWidth; fitWidth(); } });
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW', e));
  if (/iphone|ipad/i.test(navigator.userAgent) && !navigator.standalone) setTimeout(() => toast('Pour installer : bouton Partager de Safari → « Sur l’écran d’accueil »', 6000), 1500);
}

await initFonts();
bind(); bindMobile(); renderProps(); updateTitle();
// ouverture via ?file=URL (pratique pour tester)
const qf = new URLSearchParams(location.search).get('file');
if (qf) { try { const r = await fetch(qf); await openBytes(new Uint8Array(await r.arrayBuffer()), qf.split('/').pop()); } catch (e) { toast('Impossible de charger ' + qf); } }
