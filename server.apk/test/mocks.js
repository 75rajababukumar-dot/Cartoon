'use strict';
// MOCK Runway + MOCK Gemini, used ONLY to test the server plumbing (queue/retry/resume/join/audio).
// The "stylised" output here is just a colour shift: it is NOT 3D cartoon. Real quality comes only from the real Runway API.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const os = require('os');

function startMocks(opts = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-'));
  const stats = { submissions: 0, failuresInjected: 0, perTask: new Map(), maxInFlight: 0, inFlight: 0, geminiCalls: 0, lastPrompt: '', lastBody: null, auth: [] };
  let n = 0;
  const tasks = new Map();
  const runway = http.createServer((req, res) => {
    const json = (c, o) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    stats.auth.push([req.headers.authorization, req.headers['x-runway-version']]);
    if (req.method === 'POST' && req.url === '/v1/video_to_video') {
      let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
        const body = JSON.parse(b);
        stats.submissions++; 
        stats.lastPrompt = body.promptText; stats.lastBody = { model: body.model, seed: body.seed, hasData: /^data:video\/mp4;base64,/.test(body.videoUri) };
        if (opts.failAt && stats.submissions === opts.failAt && stats.failuresInjected < 1) { stats.failuresInjected++; return json(500, { error: 'injected' }); }
        const id = 't' + (++n);
        const src = path.join(tmp, id + '_in.mp4');
        fs.writeFileSync(src, Buffer.from(body.videoUri.split(',')[1], 'base64'));
        const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', src, '-vf', 'hue=h=120:s=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(tmp, id + '.mp4')]);
        if (r.status !== 0) return json(500, { error: 'mock ffmpeg' });
        tasks.set(id, { created: Date.now(), polls: 0 });
        stats.inFlight++; stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
        json(200, { id });
      });
    } else if (req.method === 'GET' && req.url.startsWith('/v1/tasks/')) {
      const id = req.url.split('/').pop();
      const t = tasks.get(id);
      if (!t) return json(404, { error: 'no task' });
      stats.perTask.set(id, (stats.perTask.get(id) || 0) + 1);
      if (Date.now() - t.created < (opts.taskMs || 600)) return json(200, { id, status: 'RUNNING' });
      if (!t.done) { t.done = true; stats.inFlight--; }
      json(200, { id, status: 'SUCCEEDED', output: [`http://127.0.0.1:${runway.address().port}/out/${id}.mp4`] });
    } else if (req.method === 'GET' && req.url.startsWith('/out/')) {
      const f = path.join(tmp, path.basename(req.url));
      res.writeHead(200, { 'content-type': 'video/mp4' }); fs.createReadStream(f).pipe(res);
    } else json(404, {});
  });
  const gem = http.createServer((req, res) => {
    const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.includes(':generateContent')) {
      req.resume(); req.on('end', () => {
        stats.geminiCalls++;
        const txt = JSON.stringify({ characters: [{ id: 'A', description: 'young man, red shirt, short black hair' }, { id: 'B', description: 'woman, green saree, long braid' }], sceneDescription: 'two people talking' });
        json({ candidates: [{ content: { parts: [{ text: txt }] } }] });
      });
    } else { req.resume(); json({ models: [] }); }
  });
  return new Promise((resolve) => runway.listen(0, '127.0.0.1', () => gem.listen(0, '127.0.0.1', () => resolve({
    runwayPort: runway.address().port, gemPort: gem.address().port, stats, close: () => { runway.close(); gem.close(); },
  }))));
}
module.exports = { startMocks };
