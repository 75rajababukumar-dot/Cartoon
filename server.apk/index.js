'use strict';
// RAJA AI CARTOON STUDIO backend. Zero npm dependencies (Node 20+, ffmpeg).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const PORT = parseInt(env('PORT', '3000'), 10);
const DATA = env('DATA_DIR', path.join(__dirname, 'data'));
const TOKEN = env('APP_TOKEN', '');
const GEMINI_MODEL = env('GEMINI_MODEL', 'gemini-2.5-flash');
const GEMINI_BASE = env('GEMINI_BASE', 'https://generativelanguage.googleapis.com');
const RUNWAY_BASE = env('RUNWAY_BASE', 'https://api.dev.runwayml.com/v1');
const RUNWAY_VERSION = env('RUNWAY_VERSION', '2024-11-06');
const RUNWAY_MODEL = env('RUNWAY_MODEL', 'aleph2');
const USD_PER_SEC = parseFloat(env('RUNWAY_USD_PER_SEC', '0.28'));
const SCENE_SECONDS = parseInt(env('SCENE_SECONDS', '10'), 10);
const RENDER_PARALLEL = parseInt(env('RENDER_PARALLEL', '2'), 10);
const JOB_CONCURRENCY = parseInt(env('JOB_CONCURRENCY', '1'), 10);
const RETRIES = parseInt(env('SCENE_RETRIES', '3'), 10);
const RETRY_MS = parseInt(env('RETRY_MS', '8000'), 10);
const POLL_MS = parseInt(env('POLL_MS', '5000'), 10);
const TASK_TIMEOUT_MS = parseInt(env('TASK_TIMEOUT_MS', String(20 * 60 * 1000)), 10);
const MAX_JOB_USD = parseFloat(env('MAX_JOB_USD', '0')); // 0 = no cap
const MAX_DATA_URI_BYTES = 11 * 1024 * 1024;

const JOBS = path.join(DATA, 'jobs');
const SETF = path.join(DATA, 'settings.json');
fs.mkdirSync(JOBS, { recursive: true });

const jobs = new Map();
const procs = new Map(); // jobId -> Set<ChildProcess>
const active = new Set();
const queue = [];
let runningVideoJobs = 0;
const jdir = (id) => path.join(JOBS, id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class ConfigError extends Error {}

// ---------- helpers ----------
function getKey() {
  try { const k = JSON.parse(fs.readFileSync(SETF, 'utf8')).geminiKey; if (k) return k; } catch {}
  return env('GEMINI_API_KEY', '');
}
function engineName() {
  if (process.env.RUNWAY_API_KEY) return 'runway-' + RUNWAY_MODEL;
  if (process.env.RENDER_ENGINE_URL) return 'external';
  return 'none';
}
function save(j) { fs.writeFileSync(path.join(jdir(j.id), 'job.json'), JSON.stringify(j)); }
function upd(j, patch) { Object.assign(j, patch); try { save(j); } catch {} }
async function sleepJ(job, ms) { for (let t = 0; t < ms; t += 200) { if (job.control) throw new Error('stopped'); await sleep(Math.min(200, ms - t)); } }
function killProcs(id) { for (const p of procs.get(id) || []) p.kill('SIGKILL'); }

function run(job, cmd, args, onLine) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    if (job) { if (!procs.has(job.id)) procs.set(job.id, new Set()); procs.get(job.id).add(p); }
    let err = '', buf = '';
    p.stdout.on('data', (d) => {
      if (!onLine) return;
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    p.stderr.on('data', (d) => { err = (err + d).slice(-3000); });
    p.on('error', reject);
    p.on('close', (code, sig) => {
      if (job) procs.get(job.id)?.delete(p);
      if (sig) return reject(new Error('stopped'));
      code === 0 ? resolve() : reject(new Error(cmd + ' failed: ' + err.slice(-400)));
    });
  });
}
function capture(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let o = '', e = '';
    p.stdout.on('data', (d) => (o += d));
    p.stderr.on('data', (d) => (e += d));
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve(o) : reject(new Error(e.slice(-300)))));
  });
}
async function probe(file) {
  const o = await capture('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,sample_rate', '-of', 'json', file]);
  return JSON.parse(o);
}
async function gemini(parts, json) {
  const key = getKey();
  if (!key) throw new ConfigError('Gemini API key सेव नहीं है (Settings में सेव करें)');
  const body = { contents: [{ parts }] };
  if (json) body.generationConfig = { responseMimeType: 'application/json' };
  const r = await fetch(`${GEMINI_BASE}/v1beta/models/${GEMINI_MODEL}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error('Gemini HTTP ' + r.status);
  const j = await r.json();
  return (((j.candidates || [])[0] || {}).content || {}).parts?.[0]?.text || '';
}

// ---------- rendering engines ----------
const STYLE_TEXT = {
  realistic: 'realistic Pixar-quality 3D animated cartoon',
  indian: 'Indian-themed 3D animated cartoon with vibrant colours',
  family: 'family-friendly 3D animated movie',
  comedy: 'comedic, expressive 3D cartoon',
  village: 'Indian village-style 3D cartoon',
  cinematic: 'cinematic 3D animated film look',
};
function buildPrompt(job, instr) {
  let s = `Restyle this video as a ${STYLE_TEXT[job.params.style] || STYLE_TEXT.realistic}. Keep every person's exact motion, lip movement, camera, timing and background layout. Each person is ONE consistent 3D cartoon character with the same face, hairstyle and clothes in every scene.`;
  const ids = instr.present || [];
  if (ids.length) s += ' Characters:';
  for (const id of ids) {
    const c = job.characters.find((x) => x.id === id);
    if (c) s += ` ${id}: ${c.description.slice(0, 60)};`;
  }
  return s.slice(0, 1000);
}

async function runwayRender(job, scene, out, instr, name) {
  const dir = jdir(job.id);
  const hdr = { authorization: 'Bearer ' + process.env.RUNWAY_API_KEY, 'x-runway-version': RUNWAY_VERSION, 'content-type': 'application/json' };
  let taskId = job.tasks[name];
  if (!taskId) {
    const proxy = path.join(dir, 'p_' + name);
    await run(job, 'ffmpeg', ['-y', '-i', scene, '-an', '-vf', 'scale=-2:720', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', proxy]);
    const buf = fs.readFileSync(proxy);
    fs.rmSync(proxy, { force: true });
    if (buf.length > MAX_DATA_URI_BYTES) throw new ConfigError('Scene file बहुत बड़ी है; SCENE_SECONDS घटाएँ');
    const body = { model: RUNWAY_MODEL, videoUri: 'data:video/mp4;base64,' + buf.toString('base64'), promptText: buildPrompt(job, instr), seed: job.seed };
    const r = await fetch(RUNWAY_BASE + '/video_to_video', { method: 'POST', headers: hdr, body: JSON.stringify(body) });
    const txt = await r.text();
    if (!r.ok) throw new Error('Runway HTTP ' + r.status + ': ' + txt.slice(0, 200));
    taskId = JSON.parse(txt).id;
    job.tasks[name] = taskId; // saved before polling so Resume never pays twice for the same scene
    upd(job, {});
  }
  const t0 = Date.now();
  for (;;) {
    await sleepJ(job, POLL_MS);
    if (Date.now() - t0 > TASK_TIMEOUT_MS) { delete job.tasks[name]; upd(job, {}); throw new Error('Runway task timeout'); }
    const r = await fetch(RUNWAY_BASE + '/tasks/' + taskId, { headers: hdr });
    const txt = await r.text();
    if (r.status === 404) { delete job.tasks[name]; upd(job, {}); throw new Error('Runway task नहीं मिला'); }
    if (!r.ok) { if (r.status >= 500 || r.status === 429) continue; throw new Error('Runway HTTP ' + r.status + ': ' + txt.slice(0, 200)); }
    const j = JSON.parse(txt);
    if (j.status === 'SUCCEEDED') {
      const url = (j.output || [])[0];
      if (!url) throw new Error('Runway ने output नहीं दिया');
      const d = await fetch(url);
      if (!d.ok) throw new Error('Output download HTTP ' + d.status);
      fs.writeFileSync(out, Buffer.from(await d.arrayBuffer()));
      return;
    }
    if (j.status === 'FAILED' || j.status === 'CANCELLED') {
      delete job.tasks[name]; upd(job, {});
      throw new Error('Runway task ' + j.status + ': ' + String(j.failure || j.failureCode || '').slice(0, 200));
    }
  }
}

async function externalRender(job, scene, out, instr) {
  const fd = new FormData();
  fd.append('instructions', JSON.stringify({ ...instr, prompt: buildPrompt(job, instr), seed: job.seed }));
  fd.append('video', new Blob([fs.readFileSync(scene)]), 'scene.mp4');
  const headers = process.env.RENDER_ENGINE_KEY ? { authorization: 'Bearer ' + process.env.RENDER_ENGINE_KEY } : {};
  const r = await fetch(process.env.RENDER_ENGINE_URL, { method: 'POST', body: fd, headers });
  if (!r.ok) throw new Error('3D render engine HTTP ' + r.status);
  fs.writeFileSync(out, Buffer.from(await r.arrayBuffer()));
}

async function renderScene(job, scene, out, instr, name) {
  if (process.env.RUNWAY_API_KEY) return runwayRender(job, scene, out, instr, name);
  if (process.env.RENDER_ENGINE_URL) return externalRender(job, scene, out, instr);
  throw new ConfigError('कोई असली 3D rendering engine set नहीं है. Server env में RUNWAY_API_KEY डालें.');
}

// ---------- video pipeline ----------
async function analyse(job, scene, dir) {
  const jpg = path.join(dir, 'frame.jpg');
  await run(job, 'ffmpeg', ['-y', '-ss', '0.5', '-i', scene, '-frames:v', '1', '-vf', 'scale=768:-2', jpg]);
  const prompt =
    'You prepare one scene of a video for conversion into a 3D cartoon. Known characters so far (reuse the SAME id when the same person appears): ' +
    JSON.stringify(job.characters) +
    '. List every person visible in this frame. Return JSON: {"characters":[{"id":string,"description":string (max 15 words: face, hair, clothing, age, skin tone)}],"sceneDescription":string}.';
  const txt = await gemini([{ text: prompt }, { inline_data: { mime_type: 'image/jpeg', data: fs.readFileSync(jpg).toString('base64') } }], true);
  let j = { characters: [] };
  try { j = JSON.parse(txt); } catch {}
  const present = [];
  for (const c of j.characters || []) {
    if (!c || !c.id) continue;
    const id = String(c.id);
    present.push(id);
    if (!job.characters.find((x) => x.id === id)) job.characters.push({ id, description: String(c.description || '') });
  }
  upd(job, { people: Math.max(job.people, job.characters.length) });
  return { present, sceneDescription: String(j.sceneDescription || '') };
}

async function processVideo(job) {
  const dir = jdir(job.id);
  const input = path.join(dir, 'input.bin');
  const sdir = path.join(dir, 'scenes'), odir = path.join(dir, 'out'), idir = path.join(dir, 'instr');
  const [W, H] = job.params.res === '720' ? [1280, 720] : [1920, 1080];
  for (const d of [sdir, odir, idir]) fs.mkdirSync(d, { recursive: true });
  const stop = () => { if (job.control) throw new Error('stopped'); };
  const list = () => fs.readdirSync(sdir).filter((f) => /^s\d+\.mp4$/.test(f)).sort();
  if (engineName() === 'none') throw new ConfigError('कोई असली 3D rendering engine set नहीं है. Server env में RUNWAY_API_KEY डालें.');
  if (!job.tasks) job.tasks = {};

  if (!job.split) {
    upd(job, { message: 'Video को scenes में बाँट रहे हैं', percent: 1 });
    await run(job, 'ffmpeg', ['-y', '-i', input, '-map', '0:v:0', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-force_key_frames', `expr:gte(t,n_forced*${SCENE_SECONDS})`, '-f', 'segment', '-segment_time', String(SCENE_SECONDS), '-reset_timestamps', '1', path.join(sdir, 's%04d.mp4')]);
    upd(job, { split: true });
  }
  let scenes = list();
  if (job.params.mode === 'test') scenes = scenes.slice(0, 1);
  upd(job, { scenesTotal: scenes.length });
  const doneCount = () => scenes.filter((n) => fs.existsSync(path.join(odir, n))).length;
  upd(job, { scenesDone: doneCount() });

  // Phase 1: Gemini analysis of every scene (cached on disk, so Resume skips it)
  const instrs = {};
  for (let i = 0; i < scenes.length; i++) {
    stop();
    const name = scenes[i];
    const f = path.join(idir, name + '.json');
    if (fs.existsSync(f)) { instrs[name] = JSON.parse(fs.readFileSync(f, 'utf8')); continue; }
    upd(job, { message: `Gemini analysis ${i + 1}/${scenes.length}`, percent: Math.round(3 + (7 * i) / scenes.length) });
    instrs[name] = await analyse(job, path.join(sdir, name), dir);
    fs.writeFileSync(f, JSON.stringify(instrs[name]));
  }

  // Phase 2: render scenes in parallel with retry. Task ids are persisted -> Resume re-attaches, never double-pays.
  let next = 0, fatal = null;
  const renderOne = async (name, i) => {
    const scene = path.join(sdir, name), out = path.join(odir, name), rendered = path.join(dir, 'r_' + name);
    let lastErr;
    for (let a = 1; a <= RETRIES; a++) {
      try { await renderScene(job, scene, rendered, instrs[name], name); lastErr = null; break; }
      catch (e) {
        if (e.message === 'stopped' || job.control) throw new Error('stopped');
        if (e instanceof ConfigError) throw e;
        lastErr = e;
        upd(job, { retries: (job.retries || 0) + 1, message: `Scene ${i + 1}: retry ${a}/${RETRIES} — ${e.message.slice(0, 90)}` });
        await sleepJ(job, RETRY_MS * a);
      }
    }
    if (lastErr) throw new Error(`Scene ${i + 1} ${RETRIES} बार fail हुआ: ${lastErr.message}`);
    stop();
    // exact frame count = original scene length, so scenes never drift; audio is NOT cut per scene (see Phase 3)
    const sceneDur = parseFloat((await probe(scene)).format.duration) || SCENE_SECONDS;
    const frames = Math.max(1, Math.round(sceneDur * 30));
    await run(job, 'ffmpeg', ['-y', '-i', rendered,
      '-vf', `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,tpad=stop_mode=clone:stop_duration=3`,
      '-frames:v', String(frames), '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', out + '.tmp.mp4']);
    fs.renameSync(out + '.tmp.mp4', out);
    fs.rmSync(rendered, { force: true });
    const d = doneCount();
    upd(job, { scenesDone: d, percent: Math.round(10 + (85 * d) / scenes.length), message: `Scene ${d}/${scenes.length} तैयार` });
  };
  const worker = async () => {
    while (!fatal && !job.control) {
      const i = next++;
      if (i >= scenes.length) return;
      if (fs.existsSync(path.join(odir, scenes[i]))) continue;
      try { await renderOne(scenes[i], i); }
      catch (e) { if (e.message !== 'stopped') fatal = fatal || e; return; }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(RENDER_PARALLEL, scenes.length)) }, worker));
  stop();
  if (fatal) throw fatal;

  // Phase 3: join into ONE file
  upd(job, { message: 'Scenes जोड़ रहे हैं', percent: 96 });
  const listFile = path.join(dir, 'list.txt');
  fs.writeFileSync(listFile, scenes.map((n) => `file '${path.join(odir, n)}'`).join('\n'));
  const vOnly = path.join(dir, 'video_only.mp4');
  await run(job, 'ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', vOnly]);
  const vDur = parseFloat((await probe(vOnly)).format.duration) || 0;
  // original audio (dialogue + background music) is taken from the ORIGINAL file in one piece: no seams, no drift
  await run(job, 'ffmpeg', ['-y', '-i', vOnly, '-i', input, '-map', '0:v:0', '-map', '1:a?', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', String(vDur), '-movflags', '+faststart', path.join(dir, 'final.mp4')]);
  fs.rmSync(vOnly, { force: true });
  if (job.params.mode !== 'test') for (const p of [input, sdir, odir]) fs.rmSync(p, { recursive: true, force: true });
  upd(job, { state: 'done', percent: 100, message: job.params.mode === 'test' ? 'टेस्ट क्लिप तैयार (सिर्फ़ पहला सीन)' : 'तैयार', output: 'final.mp4' });
}

// ---------- audio pipeline ----------
async function processAudio(job) {
  const dir = jdir(job.id);
  const input = path.join(dir, 'input.bin');
  const p = job.params;
  const num = (v, d, lo, hi) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  const info = await probe(input);
  const a = (info.streams || []).find((s) => s.codec_type === 'audio');
  if (!a) throw new Error('यह audio file नहीं है');
  const sr = parseInt(a.sample_rate || '44100', 10);
  const dur = parseFloat(info.format.duration) || 1;
  const stop = () => { if (job.control) throw new Error('stopped'); };

  if (getKey() && !job.suggestion) {
    try {
      const clip = path.join(dir, 'clip.mp3');
      await run(job, 'ffmpeg', ['-y', '-i', input, '-t', '60', '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', clip]);
      const s = await gemini([
        { text: 'Analyse this music clip (genre, approx tempo, bass, mood). In 3 short lines suggest remix settings (tempo multiplier, bass dB, reverb). Reply in simple Hindi-English.' },
        { inline_data: { mime_type: 'audio/mp3', data: fs.readFileSync(clip).toString('base64') } },
      ], false);
      upd(job, { suggestion: s.slice(0, 600) });
    } catch (e) { if (e.message === 'stopped') throw e; }
  }
  stop();

  const tempo = num(p.tempo, 1, 0.5, 2);
  const beatBoost = { soft: 0, normal: 2, heavy: 5 }[p.beat] ?? 2;
  const bass = num(p.bass, 0, 0, 20) + beatBoost;
  const low = num(p.low, 0, -12, 12), mid = num(p.mid, 0, -12, 12), high = num(p.high, 0, -12, 12);
  const rev = num(p.reverb, 0, 0, 1);
  const f = [];
  if (tempo !== 1) f.push(p.tape === '1' ? `asetrate=${Math.round(sr * tempo)},aresample=${sr}` : `atempo=${tempo}`);
  if (p.preset === 'lofi') f.push('highpass=f=80', 'lowpass=f=3800', 'acrusher=bits=12:mix=0.3');
  if (bass > 0) f.push(`bass=g=${bass}:f=90`);
  if (low) f.push(`equalizer=f=120:t=q:w=1:g=${low}`);
  if (mid) f.push(`equalizer=f=1000:t=q:w=1:g=${mid}`);
  if (high) f.push(`equalizer=f=8000:t=q:w=1:g=${high}`);
  if (rev > 0) f.push(`aecho=0.8:0.88:${Math.round(40 + rev * 60)}|${Math.round(80 + rev * 120)}:${(0.2 + rev * 0.3).toFixed(2)}|${(0.15 + rev * 0.25).toFixed(2)}`);
  if (p.echo === '1') f.push('aecho=0.8:0.9:500:0.3');
  f.push('alimiter=limit=0.95');

  const wav = p.format === 'wav';
  const outName = wav ? 'out.wav' : 'out.mp3';
  const codec = wav ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libmp3lame', '-q:a', '2'];
  const total = dur / tempo;
  upd(job, { message: 'Remix बन रहा है', percent: 3 });
  await run(job, 'ffmpeg', ['-y', '-i', input, '-vn', '-af', f.join(','), ...codec, '-progress', 'pipe:1', '-nostats', path.join(dir, outName)], (line) => {
    if (line.startsWith('out_time_ms=')) {
      const sec = parseInt(line.slice(12), 10) / 1e6;
      if (Number.isFinite(sec)) upd(job, { percent: Math.min(98, Math.round(3 + (95 * sec) / total)) });
    }
  });
  fs.rmSync(input, { force: true });
  upd(job, { state: 'done', percent: 100, message: 'तैयार', output: outName });
}

// ---------- queue / control ----------
function runJob(job, counted) {
  active.add(job.id);
  if (counted) runningVideoJobs++;
  upd(job, { state: 'running', control: null, error: '' });
  (job.kind === 'video' ? processVideo(job) : processAudio(job))
    .catch((e) => {
      if (job.control === 'cancel') upd(job, { state: 'canceled', message: 'रद्द' });
      else if (job.control === 'pause') upd(job, { state: 'paused', message: 'रुका हुआ' });
      else upd(job, { state: 'failed', error: e.message, message: 'Failed' });
    })
    .finally(() => { active.delete(job.id); if (counted) runningVideoJobs--; pump(); });
}
function pump() {
  while (runningVideoJobs < JOB_CONCURRENCY && queue.length) runJob(queue.shift(), true);
  queue.forEach((j, i) => { if (j.message !== 'कतार में #' + (i + 1)) upd(j, { message: 'कतार में #' + (i + 1) }); });
}
function enqueue(job) {
  if (active.has(job.id) || queue.includes(job)) return;
  job.control = null;
  if (job.kind === 'audio') return runJob(job, false);
  upd(job, { state: 'queued', error: '', message: 'कतार में' });
  queue.push(job);
  pump();
}
const dequeue = (job) => { const i = queue.indexOf(job); if (i >= 0) queue.splice(i, 1); };

// ---------- http ----------
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:[a-z]+/g, '([^/]+)') + '$'), fn });
const send = (res, code, obj) => { if (res.headersSent) return; const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(b) }); res.end(b); };
const readJson = (req) => new Promise((resolve) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 1e6) req.destroy(); }); req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } }); });

function sendFile(req, res, file) {
  const st = fs.statSync(file);
  const type = { '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' }[path.extname(file)] || 'application/octet-stream';
  let start = 0, end = st.size - 1, code = 200;
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    if (m[1] === '') { start = Math.max(0, st.size - parseInt(m[2], 10)); }
    else { start = parseInt(m[1], 10); if (m[2]) end = Math.min(end, parseInt(m[2], 10)); }
    if (start > end || start >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
    code = 206;
  }
  const h = { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': end - start + 1 };
  if (code === 206) h['content-range'] = `bytes ${start}-${end}/${st.size}`;
  res.writeHead(code, h);
  fs.createReadStream(file, { start, end }).pipe(res);
}

function receive(req, res, kind) {
  const id = crypto.randomBytes(8).toString('hex');
  fs.mkdirSync(jdir(id), { recursive: true });
  const input = path.join(jdir(id), 'input.bin');
  const ws = fs.createWriteStream(input);
  let failed = false;
  const fail = (code, m) => {
    if (failed) return;
    failed = true;
    ws.destroy();
    fs.rmSync(jdir(id), { recursive: true, force: true });
    send(res, code, { error: m });
  };
  req.on('close', () => { if (!req.complete) fail(400, 'upload aborted'); });
  req.on('error', () => fail(400, 'upload error'));
  ws.on('error', () => fail(500, 'disk error'));
  ws.on('finish', async () => {
    if (failed) return;
    try {
      const info = await probe(input);
      const streams = info.streams || [];
      if (kind === 'video' && !streams.some((s) => s.codec_type === 'video')) return fail(400, 'यह video file नहीं है');
      if (kind === 'audio' && !streams.some((s) => s.codec_type === 'audio')) return fail(400, 'यह audio file नहीं है');
      const duration = parseFloat(info.format.duration) || 0;
      const job = {
        id, kind, state: 'queued', percent: 0, message: '', created: Date.now(),
        name: String(req.query.name || 'file').slice(0, 120), params: req.query, duration,
        people: 0, scenesDone: 0, scenesTotal: 0, control: null, characters: [], tasks: {}, retries: 0,
        seed: Math.floor(Math.random() * 4294967295),
      };
      if (kind === 'video') {
        const sceneCount = Math.ceil(duration / SCENE_SECONDS);
        Object.assign(job, {
          state: 'awaiting_approval', message: 'खर्च का अनुमान देखकर मंज़ूर करें', sceneCount,
          estUsd: Math.round(duration * USD_PER_SEC * 100) / 100,
          estTestUsd: Math.round(Math.max(2, Math.min(SCENE_SECONDS, duration)) * USD_PER_SEC * 100) / 100,
        });
      }
      jobs.set(id, job);
      save(job);
      if (kind === 'audio') enqueue(job);
      send(res, 200, { jobId: id });
    } catch (e) { fail(400, 'File पढ़ी नहीं जा सकी: ' + e.message); }
  });
  req.pipe(ws);
}

route('GET', '/api/health', async (req, res) => send(res, 200, {
  ok: true, gemini: !!getKey(), engine: engineName(), usdPerSec: USD_PER_SEC, sceneSeconds: SCENE_SECONDS,
}));
route('POST', '/api/settings/key', async (req, res) => {
  const k = String((await readJson(req)).key || '').trim();
  if (!k) return send(res, 400, { error: 'Key खाली है' });
  fs.writeFileSync(SETF, JSON.stringify({ geminiKey: k }), { mode: 0o600 });
  send(res, 200, { ok: true });
});
route('POST', '/api/settings/test', async (req, res) => {
  const key = getKey();
  if (!key) return send(res, 400, { error: 'Gemini key सेव नहीं है' });
  try {
    const r = await fetch(`${GEMINI_BASE}/v1beta/models?pageSize=1`, { headers: { 'x-goog-api-key': key } });
    if (!r.ok) return send(res, 400, { error: 'Gemini ने key reject की (HTTP ' + r.status + ')' });
    send(res, 200, { ok: true, model: GEMINI_MODEL });
  } catch (e) { send(res, 500, { error: e.message }); }
});
route('POST', '/api/video/jobs', async (req, res) => receive(req, res, 'video'));
route('POST', '/api/audio/jobs', async (req, res) => receive(req, res, 'audio'));

const pub = (j) => ({
  id: j.id, kind: j.kind, state: j.state, percent: j.percent, message: j.message, error: j.error,
  people: j.people, scenesDone: j.scenesDone, scenesTotal: j.scenesTotal || j.sceneCount || 0, suggestion: j.suggestion,
  output: j.output, name: j.name, duration: j.duration, estUsd: j.estUsd, estTestUsd: j.estTestUsd, retries: j.retries, engine: engineName(),
});
route('GET', '/api/jobs/:id', async (req, res) => {
  const j = jobs.get(req.params[0]);
  if (!j) return send(res, 404, { error: 'Job नहीं मिला (server reset हुआ होगा)' });
  send(res, 200, pub(j));
});
route('GET', '/api/jobs/:id/download', async (req, res) => {
  const j = jobs.get(req.params[0]);
  if (!j || j.state !== 'done' || !j.output) return send(res, 404, { error: 'Output तैयार नहीं' });
  sendFile(req, res, path.resolve(jdir(j.id), j.output));
});
route('POST', '/api/jobs/:id/:act', async (req, res) => {
  const j = jobs.get(req.params[0]);
  if (!j) return send(res, 404, { error: 'Job नहीं मिला' });
  const act = req.params[1];
  if (act === 'approve' && j.state === 'awaiting_approval') {
    if (engineName() === 'none') return send(res, 400, { error: 'Server पर कोई असली 3D engine set नहीं है (RUNWAY_API_KEY)' });
    if (!getKey()) return send(res, 400, { error: 'पहले Settings में Gemini key सेव करें' });
    const mode = req.query.mode === 'test' ? 'test' : 'full';
    if (mode === 'full' && MAX_JOB_USD > 0 && j.estUsd > MAX_JOB_USD) return send(res, 400, { error: `अनुमानित खर्च $${j.estUsd} सर्वर की सीमा $${MAX_JOB_USD} से ज़्यादा है` });
    j.params = { ...j.params, mode };
    enqueue(j);
  } else if (act === 'pause' && (j.state === 'running' || j.state === 'queued')) {
    if (j.state === 'queued') { dequeue(j); upd(j, { state: 'paused', message: 'रुका हुआ' }); }
    else { j.control = 'pause'; killProcs(j.id); }
  } else if (act === 'cancel' && !['done', 'failed', 'canceled'].includes(j.state)) {
    if (active.has(j.id)) { j.control = 'cancel'; killProcs(j.id); }
    else { dequeue(j); upd(j, { state: 'canceled', message: 'रद्द' }); }
  } else if (act === 'resume' && (j.state === 'paused' || j.state === 'failed')) {
    enqueue(j);
  } else return send(res, 400, { error: 'अभी यह action नहीं हो सकता' });
  send(res, 200, { ok: true });
});

for (const id of fs.readdirSync(JOBS)) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(JOBS, id, 'job.json'), 'utf8'));
    if (j.state === 'running' || j.state === 'queued') { j.state = 'paused'; j.control = null; j.message = 'Server restart हुआ — Resume दबाएँ'; }
    jobs.set(j.id, j);
  } catch {}
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  req.path = u.pathname;
  req.query = Object.fromEntries(u.searchParams);
  try {
    if (req.path !== '/api/health' && TOKEN && (req.headers['x-app-token'] || req.query.token) !== TOKEN) return send(res, 401, { error: 'App Token गलत है' });
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(req.path);
      if (m) { req.params = m.slice(1); return await r.fn(req, res); }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) { send(res, 500, { error: e.message }); }
});
server.requestTimeout = 0; // very large uploads
server.headersTimeout = 60000;
server.listen(PORT, () => console.log('RAJA AI CARTOON STUDIO server on ' + PORT));
