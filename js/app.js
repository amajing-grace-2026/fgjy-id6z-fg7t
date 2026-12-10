import { beautifyFace, faceBox, PRESET, LIP_COLORS } from './beauty.js';
import { slimBodies, matchFace } from './body.js';

const MP_VER = '0.10.14';
const MP_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VER}`;
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const POSE_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
const MAX_SIDE = 3000;

const $ = (id) => document.getElementById(id);
const SLIDERS = [
  ['smooth', 'Haluskan kulit'],
  ['bright', 'Cerahkan kulit'],
  ['eyes', 'Mata berbinar'],
  ['bigEye', 'Mata lebih besar'],
  ['slim', 'Wajah tirus'],
  ['lips', 'Warna bibir'],
  ['blush', 'Blush on pipi'],
  ['teeth', 'Gigi putih'],
  ['arm', 'Lengan lebih kecil'],
  ['body', 'Tubuh ramping'],
];

const state = {
  set: { ...PRESET.sedang },
  lip: 'rose',
  orig: null,         // ImageData asli
  faces: [],          // [{lm, on}]
  poses: [],          // [{lm, face}] face = index wajah pasangannya atau -1
  name: 'foto',
};
let landmarker = null, landmarkerP = null, poser = null;

// ---------- detektor wajah ----------
function loadLandmarker() {
  if (landmarkerP) return landmarkerP;
  landmarkerP = (async () => {
    const { FaceLandmarker, PoseLandmarker, FilesetResolver } = await import(`${MP_URL}/vision_bundle.mjs`);
    const files = await FilesetResolver.forVisionTasks(`${MP_URL}/wasm`);
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: 'IMAGE', numFaces: 8,
      minFaceDetectionConfidence: 0.35, minFacePresenceConfidence: 0.35,
    });
    try { landmarker = await FaceLandmarker.createFromOptions(files, opts('GPU')); }
    catch { landmarker = await FaceLandmarker.createFromOptions(files, opts('CPU')); }
    // pendeteksi pose tubuh (untuk lengan & badan); kalau gagal, efek wajah tetap jalan
    const popts = (delegate) => ({
      baseOptions: { modelAssetPath: POSE_URL, delegate },
      runningMode: 'IMAGE', numPoses: 6, minPoseDetectionConfidence: 0.4, minPosePresenceConfidence: 0.4,
    });
    try { poser = await PoseLandmarker.createFromOptions(files, popts('GPU')); }
    catch { try { poser = await PoseLandmarker.createFromOptions(files, popts('CPU')); } catch (e) { console.warn('pose', e); } }
    return landmarker;
  })();
  landmarkerP.catch(() => { landmarkerP = null; });
  return landmarkerP;
}
loadLandmarker().catch(() => {}); // mulai unduh model sejak awal

// ---------- UI dasar ----------
function toast(t, ms = 2600) {
  const el = $('toast'); el.textContent = t; el.classList.add('on');
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), ms);
}
function busy(on, txt) { $('busy').classList.toggle('on', on); if (txt) $('busyTxt').textContent = txt; }

function buildControls() {
  $('sliders').innerHTML = SLIDERS.map(([k, t]) =>
    `<div class="sl"><label for="s_${k}">${t}<b id="v_${k}"></b></label><input type="range" id="s_${k}" min="0" max="100" step="1"></div>`).join('');
  for (const [k] of SLIDERS) {
    const el = $('s_' + k);
    el.addEventListener('input', () => { state.set[k] = +el.value; $('v_' + k).textContent = el.value; markPreset(null); schedule(); });
  }
  $('swatches').innerHTML = Object.entries(LIP_COLORS).map(([k, c]) =>
    `<button class="sw" data-c="${k}" title="${k}" style="background:rgb(${c})"></button>`).join('');
  $('swatches').addEventListener('click', (e) => {
    const b = e.target.closest('.sw'); if (!b) return;
    state.lip = b.dataset.c; syncControls();
    if (state.set.lips < 10) state.set.lips = 35, syncControls();
    schedule();
  });
  $('presets').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const p = b.dataset.p;
    state.set = p === 'off' ? Object.fromEntries(SLIDERS.map(([k]) => [k, 0])) : { ...PRESET[p] };
    markPreset(p); syncControls(); schedule(0);
  });
  syncControls();
}
function markPreset(p) { document.querySelectorAll('#presets button').forEach((b) => b.classList.toggle('on', b.dataset.p === p)); }
function syncControls() {
  for (const [k] of SLIDERS) { $('s_' + k).value = state.set[k]; $('v_' + k).textContent = state.set[k]; }
  document.querySelectorAll('.sw').forEach((b) => b.classList.toggle('on', b.dataset.c === state.lip));
}

// ---------- muat foto ----------
async function openFile(f) {
  if (!f || !f.type.startsWith('image/')) { toast('File itu bukan foto.'); return; }
  state.name = (f.name || 'foto').replace(/\.[^.]+$/, '');
  $('empty').hidden = true; $('work').hidden = false; $('btnNew').hidden = false;
  busy(true, 'Membuka foto…');
  let bmp;
  try { bmp = await createImageBitmap(f, { imageOrientation: 'from-image' }); }
  catch { bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(f); }); }
  const sc = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const W = Math.round(bmp.width * sc), H = Math.round(bmp.height * sc);
  for (const cv of [$('cvOut'), $('cvOrig')]) { cv.width = W; cv.height = H; }
  const g = $('cvOrig').getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, W, H);
  state.orig = g.getImageData(0, 0, W, H);
  $('cvOut').getContext('2d').putImageData(state.orig, 0, 0);
  layout();

  busy(true, 'Mencari wajah…');
  try {
    const lmk = await loadLandmarker();
    // deteksi pada salinan ≤1600px biar cepat; koordinat ternormalisasi tetap sama
    const ds = Math.min(1, 1600 / Math.max(W, H));
    const c = document.createElement('canvas'); c.width = Math.round(W * ds); c.height = Math.round(H * ds);
    c.getContext('2d').drawImage($('cvOrig'), 0, 0, c.width, c.height);
    const res = lmk.detect(c);
    state.faces = (res.faceLandmarks || []).map((lm) => ({ lm, on: true }));
    state.poses = [];
    if (poser) {
      busy(true, 'Mencari tubuh…');
      const pr = poser.detect(c);
      state.poses = (pr.landmarks || []).map((lm) => ({ lm, face: matchFace(lm, state.faces, W, H) }));
    }
  } catch (e) {
    console.error(e); state.faces = []; state.poses = [];
    busy(false); toast('Gagal memuat pendeteksi wajah. Cek koneksi internet lalu coba lagi.', 4500);
    renderFaces(); return;
  }
  renderFaces();
  if (!state.faces.length && !state.poses.length) { busy(false); toast('Wajah/tubuh tidak ditemukan. Coba foto yang orangnya lebih jelas.', 4500); return; }
  await render();
}

// ---------- proses ----------
let timer = 0, running = false, again = false;
function schedule(ms = 160) { clearTimeout(timer); timer = setTimeout(render, ms); }
async function render() {
  if (!state.orig) return;
  if (running) { again = true; return; }
  running = true; busy(true, 'Mempercantik…');
  await new Promise((r) => setTimeout(r, 30)); // beri waktu spinner tampil (rAF tidak jalan di tab tersembunyi)
  try {
    const img = new ImageData(new Uint8ClampedArray(state.orig.data), state.orig.width, state.orig.height);
    for (const f of state.faces) if (f.on) beautifyFace(img, f.lm, state.set, LIP_COLORS[state.lip]);
    // tubuh orang yang wajahnya dilewati juga dilewati
    const bodies = state.poses.filter((p) => p.face < 0 || state.faces[p.face].on).map((p) => p.lm);
    if (bodies.length && (state.set.arm > 0 || state.set.body > 0)) slimBodies(img, bodies, state.set);
    $('cvOut').getContext('2d').putImageData(img, 0, 0);
  } catch (e) { console.error(e); toast('Terjadi kesalahan saat memproses.'); }
  running = false; busy(false);
  if (again) { again = false; render(); }
}

// ---------- kotak wajah (ketuk untuk aktif/nonaktif) ----------
function renderFaces() {
  const W = state.orig.width, H = state.orig.height;
  $('faces').innerHTML = state.faces.map((f, i) => {
    const b = faceBox(f.lm, W, H, 0.05);
    return `<button class="face-box${f.on ? '' : ' off'}" data-i="${i}" title="Ketuk untuk ${f.on ? 'lewati' : 'percantik'} wajah ini"
      style="left:${b.x / W * 100}%;top:${b.y / H * 100}%;width:${b.w / W * 100}%;height:${b.h / H * 100}%"><i>${f.on ? '✨' : '✕'}</i></button>`;
  }).join('');
  const n = state.faces.length, on = state.faces.filter((f) => f.on).length, nb = state.poses.length;
  const tb = nb ? ` ${nb} tubuh terdeteksi (lengan & badan ikut dirampingkan).` : ' Tubuh tidak terdeteksi, jadi slider lengan & tubuh tidak berefek.';
  $('faceHint').textContent = n
    ? `${n} wajah terdeteksi, ${on} dipercantik.${tb} Ketuk kotak wajah untuk melewati orang tertentu (misalnya cowok).`
    : (nb ? `${nb} tubuh terdeteksi (wajah tidak terlihat).` : '');
  $('faces').classList.toggle('hide', n > 0 && on === n);
}
$('faces').addEventListener('click', (e) => {
  const b = e.target.closest('.face-box'); if (!b) return;
  const f = state.faces[+b.dataset.i]; f.on = !f.on;
  $('faces').classList.remove('hide');
  renderFaces(); $('faces').classList.remove('hide'); schedule(0);
});

// ---------- sebelum/sesudah ----------
function layout() {
  const cv = $('cvOut'), st = $('stage');
  const r = cv.getBoundingClientRect(), sr = st.getBoundingClientRect();
  const pct = +$('splitRange').value;
  const o = $('cvOrig');
  o.style.width = r.width + 'px'; o.style.height = r.height + 'px';
  o.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
  const fx = $('faces').style;
  fx.left = (r.left - sr.left) + 'px'; fx.top = (r.top - sr.top) + 'px'; fx.width = r.width + 'px'; fx.height = r.height + 'px'; fx.right = fx.bottom = 'auto';
  const sp = $('split');
  sp.style.left = (r.left - sr.left + r.width * pct / 100) + 'px';
  sp.style.display = pct <= 0 || pct >= 100 ? 'none' : '';
}
$('splitRange').addEventListener('input', layout);
addEventListener('resize', layout);
// geser langsung di foto
(() => {
  const st = $('stage'); let drag = false;
  const move = (e) => {
    const r = $('cvOut').getBoundingClientRect();
    $('splitRange').value = Math.max(0, Math.min(100, (e.clientX - r.left) / r.width * 100)); layout();
  };
  st.addEventListener('pointerdown', (e) => { if (e.target.closest('.face-box')) return; drag = true; st.setPointerCapture(e.pointerId); move(e); });
  st.addEventListener('pointermove', (e) => drag && move(e));
  st.addEventListener('pointerup', () => { drag = false; });
  st.addEventListener('pointercancel', () => { drag = false; });
})();

// ---------- simpan & bagikan ----------
function blobOut() { return new Promise((r) => $('cvOut').toBlob(r, 'image/jpeg', 0.93)); }
$('btnSave').addEventListener('click', async () => {
  const b = await blobOut(); const a = document.createElement('a');
  a.href = URL.createObjectURL(b); a.download = `${state.name}-cantik.jpg`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000); toast('Foto disimpan ✨');
});
if (navigator.canShare) {
  $('btnShare').hidden = false;
  $('btnShare').addEventListener('click', async () => {
    const file = new File([await blobOut()], `${state.name}-cantik.jpg`, { type: 'image/jpeg' });
    if (!navigator.canShare({ files: [file] })) { toast('Perangkat ini belum bisa berbagi foto langsung.'); return; }
    try { await navigator.share({ files: [file], title: 'Foto cantik' }); } catch {}
  });
}

// ---------- input foto ----------
$('file').addEventListener('change', (e) => openFile(e.target.files[0]));
$('cam').addEventListener('change', (e) => openFile(e.target.files[0]));
$('btnNew').addEventListener('click', () => $('file').click());
const drop = $('drop');
['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
document.addEventListener('drop', (e) => openFile(e.dataTransfer.files[0]));
document.addEventListener('paste', (e) => { const it = [...e.clipboardData.items].find((i) => i.type.startsWith('image/')); if (it) openFile(it.getAsFile()); });

// ---------- PWA ----------
let deferred = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; document.querySelectorAll('[data-inst]').forEach((x) => (x.hidden = false)); });
$('installLink').addEventListener('click', async (e) => { e.preventDefault(); if (deferred) { deferred.prompt(); deferred = null; } });
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});

buildControls();
// kait uji
window.CANTIK = { state, render, openFile };
