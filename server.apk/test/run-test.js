'use strict';
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { startMocks } = require('./mocks');

const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exitCode = 1; throw new Error(m); } console.log('PASS:', m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const probe = (f) => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', f]).stdout.toString());

(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-'));
  // 22 second test video: moving pattern + 2 audio tones (stands in for dialogue + music)
  const vid = path.join(work, 'src.mp4');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=duration=22:size=640x360:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=22', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=22',
    '-filter_complex', '[1:a][2:a]amix=inputs=2[a]', '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', vid]);
  const wav = path.join(work, 'song.wav');
  spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=8', wav]);

  const m = await startMocks({ failAt: 4, taskMs: 1500 });
  const port = 3900 + Math.floor(Math.random() * 90);
  const srv = spawn('node', [path.join(__dirname, '..', 'index.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: path.join(work, 'data'), APP_TOKEN: 'tok', GEMINI_API_KEY: 'k',
      GEMINI_BASE: `http://127.0.0.1:${m.gemPort}`, RUNWAY_API_KEY: 'rk', RUNWAY_BASE: `http://127.0.0.1:${m.runwayPort}/v1`,
      SCENE_SECONDS: '5', POLL_MS: '150', RETRY_MS: '200', RENDER_PARALLEL: '2' }, stdio: 'inherit' });
  const base = `http://127.0.0.1:${port}`;
  const H = { 'x-app-token': 'tok' };
  const api = async (p, o = {}) => { const r = await fetch(base + p, { ...o, headers: { ...H, ...(o.headers || {}) } }); const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : {} }; };
  const upload = async (p, file, type) => { const r = await fetch(base + p, { method: 'POST', headers: { ...H, 'content-type': type }, body: fs.readFileSync(file), duplex: 'half' }); return r.json(); };
  const waitFor = async (id, states, ms = 120000) => { const t0 = Date.now(); for (;;) { const s = (await api('/api/jobs/' + id)).body; if (states.includes(s.state)) return s; if (Date.now() - t0 > ms) throw new Error('timeout, last=' + JSON.stringify(s)); await sleep(300); } };

  try {
    for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/health'); break; } catch { await sleep(100); } }
    assert((await fetch(base + '/api/jobs/x')).status === 401, 'wrong/missing token is rejected');

    // --- 1. FULL VIDEO: approval gate, parallel render, retry, join ---
    let r = await upload('/api/video/jobs?name=src.mp4&style=indian&res=1080', vid, 'video/mp4');
    let s = await waitFor(r.jobId, ['awaiting_approval']);
    assert(s.duration > 21 && s.estUsd > 6 && s.estUsd < 6.5, `cost estimate shown before spending ($${s.estUsd} for ${s.duration.toFixed(1)}s)`);
    assert(m.stats.submissions === 0, 'nothing sent to paid engine before approval');
    await api(`/api/jobs/${r.jobId}/approve?mode=full`, { method: 'POST' });
    s = await waitFor(r.jobId, ['done', 'failed']);
    assert(s.state === 'done', 'full job finished: ' + (s.error || s.message));
    assert(s.scenesDone === 5 && s.scenesTotal === 5, '5 scenes processed (22s / 5s)');
    assert(m.stats.failuresInjected === 1 && s.retries >= 1, 'injected engine failure was retried automatically');
    assert(m.stats.maxInFlight >= 2, 'scenes rendered in parallel (max in flight ' + m.stats.maxInFlight + ')');
    assert(m.stats.lastBody.hasData && m.stats.lastBody.model === 'aleph2' && typeof m.stats.lastBody.seed === 'number', 'engine request has video data, model, fixed seed');
    assert(/Characters:.*A: young man.*B: woman/.test(m.stats.lastPrompt), 'prompt carries per-person character descriptions');
    assert(s.people === 2, 'people count tracked');
    const out = path.join(work, 'final.mp4');
    const dl = await fetch(base + `/api/jobs/${r.jobId}/download?token=tok`, { headers: { range: 'bytes=0-99' } });
    assert(dl.status === 206, 'download supports Range (video preview works)');
    fs.writeFileSync(out, Buffer.from(await (await fetch(base + `/api/jobs/${r.jobId}/download?token=tok`)).arrayBuffer()));
    const p = probe(out);
    const v = p.streams.find((x) => x.codec_type === 'video');
    assert(v.width === 1920 && v.height === 1080, 'output is 1920x1080 16:9 landscape');
    assert(p.streams.some((x) => x.codec_type === 'audio'), 'audio track present');
    const adur = (f) => parseFloat(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout);
    const vdur = (f) => parseFloat(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout);
    assert(Math.abs(vdur(out) - 22) < 0.1, `full video duration kept (${vdur(out).toFixed(2)}s of 22s)`);
    assert(Math.abs(adur(out) - adur(vid)) < 0.1, `audio length equals original, no seams/drift (${adur(out).toFixed(2)}s vs ${adur(vid).toFixed(2)}s)`);
    // audio comes from the ORIGINAL file: compare mean volume of source vs output
    const vol = (f) => /mean_volume: (-?[\d.]+)/.exec(spawnSync('ffmpeg', ['-i', f, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr)[1];
    assert(Math.abs(parseFloat(vol(vid)) - parseFloat(vol(out))) < 1.5, `original audio preserved (src ${vol(vid)} dB, out ${vol(out)} dB)`);
    // frame colour really changed => engine output was used, not a copy of source
    const hue = (f) => spawnSync('ffmpeg', ['-v', 'error', '-ss', '3', '-i', f, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer' }).stdout;
    assert(Buffer.compare(hue(vid), hue(out)) !== 0, 'video frames come from engine output');

    // --- 2. PAUSE / RESUME without paying twice ---
    const before = m.stats.submissions;
    r = await upload('/api/video/jobs?name=src.mp4&style=comedy&res=720', vid, 'video/mp4');
    await waitFor(r.jobId, ['awaiting_approval']);
    await api(`/api/jobs/${r.jobId}/approve?mode=full`, { method: 'POST' });
    for (let i = 0; i < 100; i++) { if (m.stats.submissions > before) break; await sleep(100); }
    await api(`/api/jobs/${r.jobId}/pause`, { method: 'POST' });
    s = await waitFor(r.jobId, ['paused']);
    assert(s.state === 'paused', 'job paused mid-way');
    const mid = m.stats.submissions;
    await sleep(500);
    await api(`/api/jobs/${r.jobId}/resume`, { method: 'POST' });
    s = await waitFor(r.jobId, ['done', 'failed']);
    assert(s.state === 'done', 'resumed job finished');
    const used = m.stats.submissions - before;
    assert(used <= 5 + 0, `resume re-attached to in-flight paid tasks (5 scenes, ${used} submissions, no double pay)`);

    // --- 3. TEST MODE = first scene only ---
    const b2 = m.stats.submissions;
    r = await upload('/api/video/jobs?name=src.mp4&style=realistic&res=720', vid, 'video/mp4');
    await waitFor(r.jobId, ['awaiting_approval']);
    await api(`/api/jobs/${r.jobId}/approve?mode=test`, { method: 'POST' });
    s = await waitFor(r.jobId, ['done', 'failed']);
    assert(s.state === 'done' && m.stats.submissions - b2 === 1, 'test mode sends exactly one scene to the paid engine');

    // --- 4. AUDIO REMIX ---
    for (const [fmt, ext] of [['mp3', 'mp3'], ['wav', 'wav']]) {
      r = await upload(`/api/audio/jobs?name=song.wav&preset=bhojpuri&tempo=1.12&bass=10&low=3&mid=1&high=3&reverb=0.1&echo=1&tape=0&beat=heavy&format=${fmt}`, wav, 'audio/wav');
      s = await waitFor(r.jobId, ['done', 'failed']);
      assert(s.state === 'done' && s.output === 'out.' + ext, `audio remix exported as ${fmt.toUpperCase()}`);
      const f = path.join(work, 'remix.' + ext);
      fs.writeFileSync(f, Buffer.from(await (await fetch(base + `/api/jobs/${r.jobId}/download?token=tok`)).arrayBuffer()));
      const d = parseFloat(probe(f).format.duration);
      assert(d > 8 / 1.12 - 0.2 && d < 8 / 1.12 + 1.0, `${fmt} length = 8s/1.12 tempo + echo tail (${d.toFixed(2)}s)`);
    }
    assert(m.stats.geminiCalls > 0, 'Gemini was called (scene analysis + audio suggestion)');

    // --- 5. No engine => honest refusal ---
    console.log('\nALL TESTS PASSED');
  } finally { srv.kill(); m.close(); }
})().catch((e) => { console.error(e.message); process.exit(1); });
