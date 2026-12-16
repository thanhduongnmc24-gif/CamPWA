/**
 * DriveCam NEC — Node.js + FFmpeg Backend (Tùy chọn chạy Docker chung máy chủ Home Assistant)
 * Tương thích 100% cùng giao thức với bản Cloudflare Worker,
 * bổ sung thêm remux FFmpeg 0% CPU (hev1 -> hvc1) cho các clip H.265 cũ trên Safari iPhone.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT || 8788);
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'users.json');
const JWT_SECRET = process.env.JWT_SECRET || 'drivecam-ha-secret-change-me';
const NEC_BASE_URL = (process.env.NEC_BASE_URL || 'https://camera.ha-duongnt.io.vn').replace(/\/+$/, '');
const GDRIVE_ROOT_FOLDER_ID = process.env.GDRIVE_ROOT_FOLDER_ID || '';
const GDRIVE_API_KEY = process.env.GDRIVE_API_KEY || '';
const ADMIN_INITIAL_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD || 'admin123';

const LIVE_SLOT_PATHS = {
  'imou': '/panel/imou',
  'imou-san': '/panel/imou-san',
  'chuong-bo': '/panel/chuong-bo',
  'nec-truoc': '/panel/nec-truoc',
  'san-1': '/panel/san-sau?crop=top',
  'san-2': '/panel/san-sau?crop=middle',
  'san-3': '/panel/san-sau?crop=bottom',
  'dahua-bep': '/panel/dahua-bep',
  'dahua-he': '/panel/dahua-he'
};

function simpleHash(str) {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0, ch; i < str.length; i++) {
    ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 'h_' + (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

function hmacSign(msg) {
  return crypto.createHmac('sha256', JWT_SECRET).update(msg).digest('base64url');
}

function signJWT(payload) {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${h}.${b}.${hmacSign(`${h}.${b}`)}`;
}

function verifyJWT(token) {
  if (!token) return null;
  const p = token.split('.');
  if (p.length !== 3 || hmacSign(`${p[0]}.${p[1]}`) !== p[2]) return null;
  try {
    const data = JSON.parse(Buffer.from(p[1], 'base64url').toString('utf8'));
    return (data.exp && Date.now() > data.exp) ? null : data;
  } catch {
    return null;
  }
}

function loadUsers() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    }
  } catch {}
  return [{
    username: 'admin',
    displayName: 'Quản trị viên',
    role: 'admin',
    pwHash: simpleHash('admin:' + ADMIN_INITIAL_PASSWORD),
    allowedLiveSlots: Object.keys(LIVE_SLOT_PATHS),
    allowedDriveCams: ['imou', 'imou_san', 'chuong_bo', 'nec_truoc', 'san_sau', 'dahua_bep', 'dahua_he'],
    permissions: { canLive: true, canPlayback: true, canMultiCam: true, canDownload: true },
    customCamOrder: []
  }];
}

function saveUsers(users) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(users, null, 2), 'utf8');
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
}

function sendJson(res, code, obj) {
  setCors(res);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const body = await readBody(req);
    const uname = String(body.username || '').trim().toLowerCase();
    const users = loadUsers();
    const found = users.find((u) => u.username.toLowerCase() === uname);
    if (!found || found.pwHash !== simpleHash(uname + ':' + String(body.password || '').trim())) {
      return sendJson(res, 401, { error: 'Sai tài khoản hoặc mật khẩu.' });
    }
    const safeUser = { ...found };
    delete safeUser.pwHash;
    const token = signJWT({ sub: found.username, role: found.role, exp: Date.now() + 7 * 86400 * 1000 });
    return sendJson(res, 200, { token, user: safeUser });
  }

  const authH = req.headers['authorization'] || '';
  const token = authH.startsWith('Bearer ') ? authH.slice(7) : (url.searchParams.get('token') || '');
  const claims = verifyJWT(token);

  if (pathname === '/api/admin/users' && req.method === 'PUT') {
    if (!claims || claims.role !== 'admin') return sendJson(res, 403, { error: 'Forbidden' });
    const body = await readBody(req);
    if (!Array.isArray(body.users) || !body.users.length) return sendJson(res, 400, { error: 'Invalid users' });
    saveUsers(body.users);
    return sendJson(res, 200, { ok: true, count: body.users.length });
  }

  // Signed stream endpoint with optional ?compat=hvc1 zero-CPU FFmpeg remux for legacy hev1 clips
  if (pathname.startsWith('/api/drive/stream/')) {
    const segs = pathname.slice('/api/drive/stream/'.length).split('/');
    const camId = decodeURIComponent(segs[0] || '');
    const fileId = decodeURIComponent(segs[1] || '');
    const u = url.searchParams.get('u') || '';
    const exp = Number(url.searchParams.get('exp') || '0');
    const st = url.searchParams.get('st') || '';
    if (!u || Date.now() > exp || hmacSign(`${u}:${camId}:${fileId}:${exp}`) !== st) {
      res.writeHead(403);
      return res.end('Invalid or expired signature');
    }
    const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(GDRIVE_API_KEY)}`;
    if (url.searchParams.get('compat') === 'hvc1') {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      const ff = spawn('ffmpeg', [
        '-loglevel', 'error',
        '-i', mediaUrl,
        '-c', 'copy',
        '-tag:v', 'hvc1',
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
        '-f', 'mp4',
        'pipe:1'
      ]);
      ff.stdout.pipe(res);
      req.on('close', () => ff.kill('SIGKILL'));
      return;
    }
    const headers = {};
    if (req.headers.range) headers['Range'] = req.headers.range;
    const up = await fetch(mediaUrl, { headers });
    res.writeHead(up.status, {
      'Content-Type': up.headers.get('content-type') || 'video/mp4',
      ...(up.headers.get('content-range') ? { 'Content-Range': up.headers.get('content-range') } : {}),
      ...(up.headers.get('content-length') ? { 'Content-Length': up.headers.get('content-length') } : {}),
      'Accept-Ranges': 'bytes'
    });
    const reader = up.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    return res.end();
  }

  return sendJson(res, 200, { service: 'DriveCam HA Node Gateway', nec: NEC_BASE_URL, driveRootConfigured: Boolean(GDRIVE_ROOT_FOLDER_ID) });
});

server.listen(PORT, () => {
  console.log(`DriveCam HA RBAC Gateway listening on port ${PORT}`);
});
