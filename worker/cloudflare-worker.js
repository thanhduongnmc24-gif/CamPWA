/**
 * DriveCam NEC — Cloudflare Worker RBAC Gateway (Miễn phí 100%, ghép cặp với GitHub Pages)
 * Giữ kín Google Drive OAuth Refresh Token / API Key & URL nội bộ NEC Camera Hub,
 * xác thực JWT và kiểm tra quyền từng tài khoản <-> từng camera trước khi stream!
 */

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

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges'
  };
}

function jsonResp(obj, status = 200, origin = '*') {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(origin) }
  });
}

async function hmacSign(message, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function createJWT(payload, secret) {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).replace(/=+$/, '');
  const body = btoa(unescape(encodeURIComponent(JSON.stringify(payload))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const sig = await hmacSign(`${header}.${body}`, secret);
  return `${header}.${body}.${sig}`;
}

async function verifyJWT(token, secret) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expected = await hmacSign(`${parts[0]}.${parts[1]}`, secret);
  if (expected !== parts[2]) return null;
  try {
    const pad = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const data = JSON.parse(decodeURIComponent(escape(atob(pad))));
    if (data.exp && Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

async function loadUsers(env) {
  if (env.DRIVECAM_KV) {
    const raw = await env.DRIVECAM_KV.get('users_v1');
    if (raw) {
      try { return JSON.parse(raw); } catch {}
    }
  }
  const adminPw = env.ADMIN_INITIAL_PASSWORD || 'admin123';
  return [
    {
      username: 'admin',
      displayName: 'Quản trị viên',
      role: 'admin',
      pwHash: simpleHash('admin:' + adminPw),
      allowedLiveSlots: Object.keys(LIVE_SLOT_PATHS),
      allowedDriveCams: ['imou', 'imou_san', 'chuong_bo', 'nec_truoc', 'san_sau', 'dahua_bep', 'dahua_he'],
      permissions: { canLive: true, canPlayback: true, canMultiCam: true, canDownload: true },
      customCamOrder: []
    }
  ];
}

async function getGoogleDriveAccessToken(env) {
  if (env.GDRIVE_CLIENT_ID && env.GDRIVE_REFRESH_TOKEN) {
    const body = new URLSearchParams({
      client_id: env.GDRIVE_CLIENT_ID,
      refresh_token: env.GDRIVE_REFRESH_TOKEN,
      grant_type: 'refresh_token'
    });
    if (env.GDRIVE_CLIENT_SECRET) body.set('client_secret', env.GDRIVE_CLIENT_SECRET);
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    const d = await r.json();
    if (d.access_token) return { type: 'bearer', value: d.access_token };
  }
  if (env.GDRIVE_API_KEY) return { type: 'key', value: env.GDRIVE_API_KEY };
  throw new Error('Chưa cấu hình GDRIVE_REFRESH_TOKEN hoặc GDRIVE_API_KEY trên Worker');
}

async function driveQuery(q, auth) {
  const u = new URL('https://www.googleapis.com/drive/v3/files');
  u.searchParams.set('q', q);
  u.searchParams.set('fields', 'files(id,name,mimeType,size)');
  u.searchParams.set('pageSize', '1000');
  u.searchParams.set('supportsAllDrives', 'true');
  u.searchParams.set('includeItemsFromAllDrives', 'true');
  const headers = {};
  if (auth.type === 'key') u.searchParams.set('key', auth.value);
  else headers['Authorization'] = `Bearer ${auth.value}`;
  const r = await fetch(u.toString(), { headers });
  if (!r.ok) throw new Error('Drive API HTTP ' + r.status);
  const d = await r.json();
  return d.files || [];
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '*';
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    const secret = env.JWT_SECRET || 'drivecam-change-this-jwt-secret-2026';
    const url = new URL(request.url);
    const path = url.pathname;

    // 1. POST /api/auth/login
    if (path === '/api/auth/login' && request.method === 'POST') {
      const { username, password } = await request.json();
      const uname = String(username || '').trim().toLowerCase();
      const users = await loadUsers(env);
      const found = users.find((u) => u.username.toLowerCase() === uname);
      const candidate = simpleHash(uname + ':' + String(password || '').trim());
      if (!found || found.pwHash !== candidate) {
        return jsonResp({ error: 'Sai tên đăng nhập hoặc mật khẩu.' }, 401, origin);
      }
      const safeUser = { ...found };
      delete safeUser.pwHash;
      const token = await createJWT(
        { sub: found.username, role: found.role, exp: Date.now() + 7 * 86400 * 1000 },
        secret
      );
      return jsonResp({ token, user: safeUser }, 200, origin);
    }

    // Extract JWT from Authorization header or ?token= query param
    const authHeader = request.headers.get('Authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : (url.searchParams.get('token') || '');
    const claims = await verifyJWT(bearer, secret);

    // 2. PUT /api/admin/users (Sync users & permissions from Admin PWA UI)
    if (path === '/api/admin/users' && request.method === 'PUT') {
      if (!claims || claims.role !== 'admin') {
        return jsonResp({ error: 'Chỉ quản trị viên mới được phép cập nhật phân quyền.' }, 403, origin);
      }
      if (!env.DRIVECAM_KV) {
        return jsonResp({ error: 'Chưa gắn KV Namespace DRIVECAM_KV vào Worker.' }, 500, origin);
      }
      const body = await request.json();
      if (!Array.isArray(body.users) || body.users.length === 0) {
        return jsonResp({ error: 'Danh sách tài khoản không hợp lệ.' }, 400, origin);
      }
      await env.DRIVECAM_KV.put('users_v1', JSON.stringify(body.users));
      return jsonResp({ ok: true, count: body.users.length }, 200, origin);
    }

    // 3. GET /api/live/:slotId (Proxy NEC Live Camera Panel after RBAC check)
    if (path.startsWith('/api/live/')) {
      if (!claims) return new Response('Unauthorized', { status: 401 });
      const slotId = decodeURIComponent(path.slice('/api/live/'.length));
      const users = await loadUsers(env);
      const user = users.find((u) => u.username === claims.sub);
      if (!user || !user.permissions?.canLive) return new Response('Forbidden', { status: 403 });
      if (user.role !== 'admin' && !(user.allowedLiveSlots || []).includes(slotId)) {
        return new Response('Forbidden for this camera', { status: 403 });
      }
      const targetPath = LIVE_SLOT_PATHS[slotId];
      if (!targetPath) return new Response('Unknown camera slot', { status: 404 });
      const necBase = (env.NEC_BASE_URL || 'https://camera.ha-duongnt.io.vn').replace(/\/+$/, '');
      const sep = targetPath.includes('?') ? '&' : '?';
      const upstream = `${necBase}${targetPath}${sep}mobile=1&v=6.11.25`;
      const upRes = await fetch(upstream, { headers: { 'User-Agent': request.headers.get('User-Agent') || 'DriveCam-PWA' } });
      const h = new Headers(upRes.headers);
      h.delete('X-Frame-Options');
      h.delete('Content-Security-Policy');
      const ct = h.get('Content-Type') || '';
      if (ct.includes('text/html')) {
        let htmlText = await upRes.text();
        htmlText = htmlText.replace('<head>', `<head><base href="${necBase}/">`);
        return new Response(htmlText, { status: upRes.status, headers: h });
      }
      return new Response(upRes.body, { status: upRes.status, headers: h });
    }

    // 4. GET /api/drive/clips?camera=<camId>&day=<YYYY-MM-DD>
    if (path === '/api/drive/clips' && request.method === 'GET') {
      if (!claims) return jsonResp({ error: 'Unauthorized' }, 401, origin);
      const camId = (url.searchParams.get('camera') || '').trim();
      const dayReq = (url.searchParams.get('day') || '').trim();
      const users = await loadUsers(env);
      const user = users.find((u) => u.username === claims.sub);
      if (!user || !user.permissions?.canPlayback) {
        return jsonResp({ error: 'Không có quyền xem lại.' }, 403, origin);
      }
      if (user.role !== 'admin' && !(user.allowedDriveCams || []).includes(camId)) {
        return jsonResp({ error: 'Tài khoản không được cấp quyền xem camera này.' }, 403, origin);
      }

      const rootId = env.GDRIVE_ROOT_FOLDER_ID;
      if (!rootId) return jsonResp({ error: 'Chưa cấu hình GDRIVE_ROOT_FOLDER_ID trên Worker.' }, 500, origin);
      const auth = await getGoogleDriveAccessToken(env);
      const camFolders = await driveQuery(`'${rootId}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'`, auth);
      const camFolder = camFolders.find((f) => f.name.toLowerCase() === camId.toLowerCase());
      if (!camFolder) return jsonResp({ days: [], clips: [] }, 200, origin);

      const dayFolders = await driveQuery(`'${camFolder.id}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'`, auth);
      dayFolders.sort((a, b) => b.name.localeCompare(a.name));
      const days = dayFolders.map((df) => {
        const p = df.name.split('-');
        return {
          id: df.id,
          name: df.name,
          ym: p.length >= 2 ? `${p[0]}-${p[1]}` : 'Khác',
          shortLabel: p.length === 3 ? `${p[2]}/${p[1]}` : df.name
        };
      });
      const chosenDay = dayFolders.find((d) => d.name === dayReq) || dayFolders[0];
      if (!chosenDay) return jsonResp({ days, clips: [] }, 200, origin);

      const hourFolders = await driveQuery(`'${chosenDay.id}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'`, auth);
      const sortedHours = hourFolders
        .map((hf) => ({ folder: hf, h: parseInt(hf.name, 10) }))
        .filter((x) => !isNaN(x.h) && x.h >= 0 && x.h <= 23)
        .sort((a, b) => a.h - b.h);

      const clips = [];
      for (const ph of sortedHours) {
        const files = await driveQuery(
          `'${ph.folder.id}' in parents and trashed = false and (mimeType contains 'video/' or name contains '.mp4' or name contains '.MP4')`,
          auth
        );
        const parsed = files.map((item) => {
          const base = item.name.replace(/\.[^.]+$/, '');
          const m = base.match(/(\d{1,2})\s*[-–_]\s*(\d{1,2})/);
          const min = m ? Math.min(59, parseInt(m[1], 10)) : 0;
          const sec = m ? Math.min(59, parseInt(m[2], 10)) : 0;
          return { item, min, sec };
        }).sort((a, b) => (a.min - b.min) || (a.sec - b.sec));

        for (let i = 0; i < parsed.length; i++) {
          const e = parsed[i];
          let dur = 180;
          if (i + 1 < parsed.length) {
            const gap = (parsed[i + 1].min * 60 + parsed[i + 1].sec) - (e.min * 60 + e.sec);
            if (gap >= 15 && gap <= 360) dur = gap;
          }
          const exp = Date.now() + 6 * 3600 * 1000;
          const sig = await hmacSign(`${claims.sub}:${camId}:${e.item.id}:${exp}`, secret);
          clips.push({
            id: e.item.id,
            fileName: e.item.name,
            cameraId: camId,
            dayName: chosenDay.name,
            hour: ph.h,
            startMinute: e.min,
            startSecond: e.sec,
            durationSeconds: dur,
            dayStartMinute: (ph.h * 3600 + e.min * 60 + e.sec) / 60,
            dayEndMinute: Math.min(1440, (ph.h * 3600 + e.min * 60 + e.sec + dur) / 60),
            clockLabel: `${String(ph.h).padStart(2, '0')}:${String(e.min).padStart(2, '0')}:${String(e.sec).padStart(2, '0')}`,
            streamUrl: `/api/drive/stream/${encodeURIComponent(camId)}/${encodeURIComponent(e.item.id)}?u=${encodeURIComponent(claims.sub)}&exp=${exp}&st=${sig}`
          });
        }
      }

      return jsonResp({ days, clips }, 200, origin);
    }

    // 5. GET /api/drive/stream/:camId/:fileId (Signed Per-Camera Stream Proxy with HTTP Range 206)
    if (path.startsWith('/api/drive/stream/')) {
      const segs = path.slice('/api/drive/stream/'.length).split('/');
      if (segs.length < 2) return new Response('Bad stream URL', { status: 400 });
      const camId = decodeURIComponent(segs[0]);
      const fileId = decodeURIComponent(segs[1]);
      const u = url.searchParams.get('u') || '';
      const exp = Number(url.searchParams.get('exp') || '0');
      const st = url.searchParams.get('st') || '';
      if (!u || !st || Date.now() > exp) return new Response('Stream token expired', { status: 403 });
      const expected = await hmacSign(`${u}:${camId}:${fileId}:${exp}`, secret);
      if (expected !== st) return new Response('Invalid stream signature', { status: 403 });

      const auth = await getGoogleDriveAccessToken(env);
      const mediaUrl = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
      mediaUrl.searchParams.set('alt', 'media');
      mediaUrl.searchParams.set('supportsAllDrives', 'true');
      const headers = {};
      if (auth.type === 'key') mediaUrl.searchParams.set('key', auth.value);
      else headers['Authorization'] = `Bearer ${auth.value}`;
      const range = request.headers.get('Range');
      if (range) headers['Range'] = range;

      const upstream = await fetch(mediaUrl.toString(), { headers });
      const respHeaders = new Headers(corsHeaders(origin));
      ['Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges'].forEach((h) => {
        const v = upstream.headers.get(h);
        if (v) respHeaders.set(h, v);
      });
      if (url.searchParams.get('download') === '1') {
        respHeaders.set('Content-Disposition', `attachment; filename="${camId}_${fileId}.mp4"`);
      }
      return new Response(upstream.body, { status: upstream.status, headers: respHeaders });
    }

    return jsonResp({ service: 'DriveCam NEC RBAC Gateway', status: 'ok' }, 200, origin);
  }
};
