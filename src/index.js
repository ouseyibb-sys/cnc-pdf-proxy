/**
 * Allow-listed Cloudflare Worker PDF Relay for CNC Tool Library PWA
 *
 * Purpose:
 *   Manufacturer PDF servers rarely send `Access-Control-Allow-Origin`, so
 *   browsers block `fetch()` and ignore cross-origin `<a download>`.
 *   Deploy this single file to your own Cloudflare Worker (free tier) to enable:
 *     1) True 1-tap auto-save into IndexedDB on iPad / iOS PWA
 *     2) HTTP Range streaming in Mozilla PDF.js without CORS errors
 *     3) Forced file download when `?download=1` is passed
 *
 * Security:
 *   - Strict hostname allow-list (exact manufacturer PDF hosts only; NO wildcards)
 *   - Rejects private IPs, arbitrary ports, non-GET/HEAD requests, and SSRF redirects
 *   - Restricts CORS origin to `https://ouseyibb-sys.github.io` and localhost
 *     (override via Worker env var `ALLOWED_ORIGIN` if self-hosting elsewhere)
 *   - NEVER deploy an unauthenticated open proxy (e.g., default cors-anywhere).
 */

const ALLOWED_PDF_HOSTS = new Set([
  'cdn2.walter-tools.com',
  'd16vz4puxlsxm1.cloudfront.net',
  'data.mmc-carbide.com',
  'data.moldino.com',
  'emtoolsearch.uniontool.co.jp',
  'ftp.fptools.com',
  'fukudaseiko.co.jp',
  'go.sandvik.coromant.com',
  'schunkjapan.jp',
  'toolnavi.jp',
  'tungaloy.com',
  'www.atom21.co.jp',
  'www.big-daishowa.co.jp',
  'www.eiko-sha.co.jp',
  'www.emuge-franken.jp',
  'www.fptools.com',
  'www.guhring.co.jp',
  'www.iscar.co.jp',
  'www.korloy.com',
  'www.kosmek.co.jp',
  'www.kyocera.co.jp',
  'www.nachi-fujikoshi.co.jp',
  'www.nikken-kosakusho.co.jp',
  'www.ns-tool.com',
  'www.nttool.com',
  'www.okazaki-seiko.co.jp',
  'www.phhorn.jp',
  'www.yukiwa.co.jp',
])

const HTTP_ALLOWED_HOSTS = new Set(['fukudaseiko.co.jp'])
const DEFAULT_APP_ORIGIN = 'https://ouseyibb-sys.github.io'
const MAX_REDIRECTS = 3

function resolveAllowedOrigin(request, env) {
  const origin = request.headers.get('Origin') || ''
  if (!origin) return (env && env.ALLOWED_ORIGIN) || DEFAULT_APP_ORIGIN
  if (env && env.ALLOWED_ORIGIN && origin === env.ALLOWED_ORIGIN) return origin
  if (origin === DEFAULT_APP_ORIGIN) return origin
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin
  return null
}

function buildCorsHeaders(allowedOrigin) {
  const headers = new Headers()
  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin)
    headers.set('Vary', 'Origin')
  }
  headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
  headers.set('Access-Control-Allow-Headers', 'Range, Content-Type')
  headers.set(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Range, Accept-Ranges, Content-Disposition, Content-Type',
  )
  headers.set('Access-Control-Max-Age', '86400')
  return headers
}

function isTargetUrlAllowed(rawUrl) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { ok: false, reason: 'Invalid URL' }
  }

  const host = parsed.hostname.toLowerCase()
  if (!ALLOWED_PDF_HOSTS.has(host)) {
    return { ok: false, reason: `Host not in allow-list: ${host}` }
  }

  if (parsed.protocol === 'https:') {
    if (parsed.port && parsed.port !== '443') {
      return { ok: false, reason: 'Non-standard port blocked' }
    }
    return { ok: true, url: parsed }
  }

  if (parsed.protocol === 'http:' && HTTP_ALLOWED_HOSTS.has(host)) {
    if (parsed.port && parsed.port !== '80') {
      return { ok: false, reason: 'Non-standard port blocked' }
    }
    return { ok: true, url: parsed }
  }

  return { ok: false, reason: 'Only HTTPS catalog URLs are allowed' }
}

function sanitizeFilename(raw, fallbackUrl) {
  let name = (raw || '').trim()
  if (!name) {
    try {
      const seg = fallbackUrl.pathname.split('/').pop() || 'catalog.pdf'
      name = decodeURIComponent(seg)
    } catch {
      name = 'catalog.pdf'
    }
  }
  name = name.split(/[\\/]/).pop() || 'catalog.pdf'
  if (!name.toLowerCase().endsWith('.pdf')) name += '.pdf'
  return name
}

function contentDispositionHeader(name) {
  const safeAscii = name.replace(/["\\\r\n]/g, '_').replace(/[^\x20-\x7E]/g, '_')
  const encoded = encodeURIComponent(name)
  return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encoded}`
}

function jsonError(status, message, corsHeaders) {
  const h = new Headers(corsHeaders)
  h.set('Content-Type', 'application/json; charset=utf-8')
  return new Response(JSON.stringify({ ok: false, error: message }), { status, headers: h })
}

export default {
  async fetch(request, env) {
    const allowedOrigin = resolveAllowedOrigin(request, env)
    const corsHeaders = buildCorsHeaders(allowedOrigin)

    if (request.headers.get('Origin') && !allowedOrigin) {
      return new Response('Origin not allowed', { status: 403 })
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders })
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return jsonError(405, 'Method not allowed', corsHeaders)
    }

    const reqUrl = new URL(request.url)
    const targetParam = reqUrl.searchParams.get('url')
    if (!targetParam) {
      const h = new Headers(corsHeaders)
      h.set('Content-Type', 'application/json; charset=utf-8')
      return new Response(
        JSON.stringify({ ok: true, service: 'cnc-pdf-proxy', allowedHosts: ALLOWED_PDF_HOSTS.size }),
        { status: 200, headers: h },
      )
    }

    let check = isTargetUrlAllowed(targetParam)
    if (!check.ok) {
      return jsonError(403, check.reason, corsHeaders)
    }

    const upstreamHeaders = new Headers()
    const range = request.headers.get('Range')
    if (range) upstreamHeaders.set('Range', range)
    upstreamHeaders.set('Accept', 'application/pdf,*/*;q=0.8')

    let currentUrl = check.url
    let upstreamRes = null

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      upstreamRes = await fetch(currentUrl.href, {
        method: request.method,
        headers: upstreamHeaders,
        redirect: 'manual',
      })

      if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
        const loc = upstreamRes.headers.get('Location')
        if (!loc) break
        const nextUrl = new URL(loc, currentUrl).href
        check = isTargetUrlAllowed(nextUrl)
        if (!check.ok) {
          return jsonError(403, `Redirect blocked: ${check.reason}`, corsHeaders)
        }
        currentUrl = check.url
        continue
      }
      break
    }

    if (!upstreamRes) {
      return jsonError(502, 'Upstream fetch failed', corsHeaders)
    }

    const outHeaders = new Headers(corsHeaders)
    for (const key of ['Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges', 'ETag', 'Last-Modified']) {
      const val = upstreamRes.headers.get(key)
      if (val) outHeaders.set(key, val)
    }
    if (!outHeaders.has('Content-Type')) {
      outHeaders.set('Content-Type', 'application/pdf')
    }
    outHeaders.set('Cache-Control', 'public, max-age=3600')

    const forceDownload = reqUrl.searchParams.get('download') === '1'
    if (forceDownload) {
      const fileName = sanitizeFilename(reqUrl.searchParams.get('filename'), currentUrl)
      outHeaders.set('Content-Disposition', contentDispositionHeader(fileName))
    } else {
      outHeaders.set('Content-Disposition', 'inline')
    }

    return new Response(request.method === 'HEAD' ? null : upstreamRes.body, {
      status: upstreamRes.status,
      headers: outHeaders,
    })
  },
}
