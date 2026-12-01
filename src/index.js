// devdao.io 整站镜像：所有请求原样反代到上游，保留 UI 与实时数据
// 部署后通过自定义域名 devdao.ganaweb3.top 访问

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

export default {
  async fetch(request) {
    const incoming = new URL(request.url);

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
    if (setCookies.length) {
      out.delete('set-cookie');
      for (const c of setCookies) out.append('set-cookie', rewriteSetCookie(c));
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
