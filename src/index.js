// devdao.io 整站镜像：所有请求原样反代到上游，保留 UI 与实时数据
// 部署后通过自定义域名 devdao.ganaweb3.top 访问

import { handleTrace } from './trace.js';

const UPSTREAM = 'https://devdao.io';

// 转发请求时要丢弃的头（由 Cloudflare / 浏览器注入，会影响上游判断）
const STRIP_REQUEST_HEADERS = [
  'host',
  'connection',
  'keep-alive',
  'accept-encoding',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'cf-worker',
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-real-ip',
];

// 响应返回时要丢弃的头（内容已被 Cloudflare 解码）
const STRIP_RESPONSE_HEADERS = [
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
];

// 上游地址 → 镜像地址
function rewriteLocation(value, origin) {
  if (!value) return value;
  try {
    const u = new URL(value, UPSTREAM);
    if (u.hostname === 'devdao.io' || u.hostname === 'www.devdao.io') {
      return origin + u.pathname + u.search + u.hash;
    }
  } catch {}
  return value;
}

// 去掉 Cookie 的 Domain，避免浏览器以 devdao.io 域名拒收
function rewriteSetCookie(raw) {
  return raw.split(';').map(s => s.trim())
    .filter(s => {
      const k = s.toLowerCase();
      return !k.startsWith('domain=') && !k.startsWith('partitioned');
    })
    .map(s => (s.toLowerCase().startsWith('samesite=none') ? 'SameSite=Lax' : s))
    .join('; ');
}

// ============ 会话 Cookie 罐 ============
// 上游的会话 Cookie 可能是会话级/短时效，切到别的软件再回来就丢了。
// 这里把它另存进一个长效 Cookie（dvjar），请求时自动补回给上游。
const JAR_COOKIE = 'dvjar';
const JAR_MAX_AGE = 15552000; // 180 天

function parseCookieHeader(raw) {
  const out = {};
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function encodeJar(obj) {
  return btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeJar(value) {
  try {
    const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64));
  } catch {
    return {};
  }
}

function splitSetCookie(c) {
  const pair = c.split(';')[0].trim();
  const i = pair.indexOf('=');
  if (i <= 0) return null;
  return { name: pair.slice(0, i).trim(), value: pair.slice(i + 1).trim() };
}


export default {
  async fetch(request) {
    const incoming = new URL(request.url);

    // 追溯工具页（同源，沿用登录态），不影响其余反代逻辑
    const trace = handleTrace(incoming);
    if (trace) return trace;

    // 探针：确认 Worker 已经接管该域名
    if (incoming.pathname === '/__mirror_ping') {
      return new Response(JSON.stringify({
        ok: true,
        upstream: UPSTREAM,
        host: incoming.hostname,
        ts: Date.now(),
      }), { headers: { 'content-type': 'application/json; charset=utf-8' } });
    }

    const target = new URL(incoming.pathname + incoming.search, UPSTREAM);

    const headers = new Headers(request.headers);
    for (const name of STRIP_REQUEST_HEADERS) headers.delete(name);

    // 取出浏览器 Cookie，与 Cookie 罐合并（浏览器实时 Cookie 优先），dvjar 不发给上游
    const browserCookies = parseCookieHeader(headers.get('cookie') || '');
    const savedJar = browserCookies[JAR_COOKIE] ? decodeJar(browserCookies[JAR_COOKIE]) : {};
    delete browserCookies[JAR_COOKIE];

    const mergedCookies = { ...savedJar, ...browserCookies };
    const mergedCookieHeader = Object.keys(mergedCookies).length
      ? Object.entries(mergedCookies).map(([k, v]) => `${k}=${v}`).join('; ')
      : '';
    if (mergedCookieHeader) headers.set('cookie', mergedCookieHeader);
    else headers.delete('cookie');

    const init = { method: request.method, headers, redirect: 'manual' };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      init.body = await request.arrayBuffer();
    }

    let upstream;
    try {
      upstream = await fetch(target.toString(), init);
    } catch (err) {
      return new Response(`上游不可达: ${err.message}`, {
        status: 502,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }

    const out = new Headers(upstream.headers);
    for (const name of STRIP_RESPONSE_HEADERS) out.delete(name);

    const location = out.get('location');
    if (location) out.set('location', rewriteLocation(location, incoming.origin));

    const setCookies = typeof upstream.headers.getSetCookie === 'function'
      ? upstream.headers.getSetCookie()
      : (upstream.headers.get('set-cookie') ? [upstream.headers.get('set-cookie')] : []);

    // 同步更新 Cookie 罐
    const nextJar = { ...savedJar };
    let jarChanged = false;
    for (const c of setCookies) {
      const kv = splitSetCookie(c);
      if (!kv) continue;
      const lower = c.toLowerCase();
      const removed = /max-age\s*=\s*0(\D|$)/.test(lower) ||
        /expires\s*=\s*thu,\s*01\s*jan\s*1970/.test(lower);
      if (removed) {
        if (kv.name in nextJar) { delete nextJar[kv.name]; jarChanged = true; }
      } else if (kv.value) {
        nextJar[kv.name] = kv.value;
        jarChanged = true;
      }
    }

    if (setCookies.length) {
      out.delete('set-cookie');
      for (const c of setCookies) out.append('set-cookie', rewriteSetCookie(c));
    }

    // 登出时清空罐；否则把罐写回长效 Cookie
    if (incoming.pathname === '/api/user/logout') {
      out.append('set-cookie', `${JAR_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
    } else if (jarChanged && Object.keys(nextJar).length) {
      const encoded = encodeJar(nextJar);
      if (encoded.length <= 3500) {
        out.append('set-cookie', `${JAR_COOKIE}=${encoded}; Path=/; Max-Age=${JAR_MAX_AGE}; HttpOnly; Secure; SameSite=Lax`);
      }
    }

    // HTML 不缓存，避免上游 s-maxage=1年 导致内容长期不更新；静态资源仍按上游缓存策略
    const ct = out.get('content-type') || '';
    if (ct.includes('text/html')) {
      out.set('cache-control', 'no-cache');
      out.delete('etag');
      out.delete('last-modified');
    }

    out.set('x-devdao-mirror', '1');

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: out,
    });
  },
};
