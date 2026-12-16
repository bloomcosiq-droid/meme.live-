import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Request, Response } from 'express';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const ALLOWED_FORWARD_HEADERS = new Set(['user-agent', 'referer', 'origin']);
const MAX_REDIRECTS = 5;
const MAX_PLAYLIST_BYTES = 4 * 1024 * 1024;
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

const insecureHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
});

const secureHttpsAgent = new https.Agent({
  rejectUnauthorized: true,
  keepAlive: true,
});

const httpAgent = new http.Agent({
  keepAlive: true,
});

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIP(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateOrReservedIPv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice(7);
      if (net.isIP(mapped) === 4) {
        return isPrivateOrReservedIPv4(mapped);
      }
      return true;
    }
    // Unique local fc00::/7 or link-local fe80::/10 or multicast ff00::/8
    if (
      ip.startsWith('fc') ||
      ip.startsWith('fd') ||
      ip.startsWith('fe8') ||
      ip.startsWith('fe9') ||
      ip.startsWith('fea') ||
      ip.startsWith('feb') ||
      ip.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('رابط غير صالح');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('بروتوكول غير مدعوم');
  }
  if (parsed.username || parsed.password) {
    throw new Error('غير مسموح ببيانات اعتماد داخل الرابط');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error('نطاق محظور');
  }

  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIP(hostname)) {
      throw new Error('عنوان IP غير مسموح');
    }
    return parsed;
  }

  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error('تعذر حل عنوان الخادم');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIP(rec.address)) {
      throw new Error('عنوان الخادم يشير إلى شبكة خاصة محظورة');
    }
  }

  return parsed;
}

function sanitizeForwardHeaders(rawJson?: string): Record<string, string> {
  const clean: Record<string, string> = {
    'User-Agent': DEFAULT_UA,
  };
  if (!rawJson) return clean;

  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return clean;

    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v !== 'string') continue;
      const lower = k.trim().toLowerCase();
      if (!ALLOWED_FORWARD_HEADERS.has(lower)) continue;
      const value = v.replace(/[\r\n]/g, '').trim().slice(0, 512);
      if (!value) continue;
      if (lower === 'user-agent') clean['User-Agent'] = value;
      else if (lower === 'referer') clean['Referer'] = value;
      else if (lower === 'origin') clean['Origin'] = value;
    }
  } catch {
    return clean;
  }
  return clean;
}

interface UpstreamResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  stream: http.IncomingMessage;
  finalUrl: string;
}

async function openUpstreamStream(
  initialUrl: string,
  headers: Record<string, string>,
  acceptSSL: boolean,
  rangeHeader?: string,
  timeoutMs = 15000
): Promise<UpstreamResponse> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const safeUrl = await assertSafePublicUrl(currentUrl);
    const isHttps = safeUrl.protocol === 'https:';

    const reqHeaders: Record<string, string> = {
      ...headers,
      'Accept': '*/*',
      'Accept-Encoding': 'identity',
      'Connection': 'keep-alive',
    };
    if (rangeHeader) {
      reqHeaders['Range'] = rangeHeader;
    }

    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const client = isHttps ? https : http;
      const req = client.request(
        safeUrl,
        {
          method: 'GET',
          headers: reqHeaders,
          agent: isHttps ? (acceptSSL ? insecureHttpsAgent : secureHttpsAgent) : httpAgent,
          timeout: timeoutMs,
        },
        (incoming) => resolve(incoming)
      );

      req.on('timeout', () => {
        req.destroy(new Error('انتهت مهلة الاتصال بمصدر البث'));
      });
      req.on('error', (err) => reject(err));
      req.end();
    });

    const status = res.statusCode || 502;
    const location = res.headers.location;
    if (status >= 300 && status < 400 && location) {
      res.resume();
      const nextUrl = new URL(location, safeUrl).toString();
      currentUrl = nextUrl;
      continue;
    }

    return {
      statusCode: status,
      headers: res.headers,
      stream: res,
      finalUrl: safeUrl.toString(),
    };
  }

  throw new Error('عدد التحويلات تجاوز الحد المسموح');
}

function makeProxyHref(targetUrl: string, headersJson: string | undefined, sslFlag: boolean): string {
  const params = new URLSearchParams();
  params.set('url', targetUrl);
  if (headersJson) {
    params.set('h', headersJson);
  }
  if (sslFlag) {
    params.set('ssl', '1');
  }
  return `/api/stream/proxy?${params.toString()}`;
}

function resolvePlaylistRef(rawRef: string, baseUrl: string): string {
  const baseObj = new URL(baseUrl);
  const resolved = new URL(rawRef, baseObj);
  if (
    !resolved.search &&
    baseObj.search &&
    /(?:^|[?&])(token|token_path|expires|hdnts|wmsAuthSign|Policy)=/i.test(baseObj.search)
  ) {
    resolved.search = baseObj.search;
  }
  return resolved.toString();
}

function rewriteM3u8Playlist(
  playlist: string,
  baseUrl: string,
  headersJson: string | undefined,
  sslFlag: boolean
): string {
  const lines = playlist.split(/\r?\n/);
  const rewritten: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      rewritten.push(line);
      continue;
    }

    if (trimmed.startsWith('#')) {
      // Rewrite URI="..." and URI='...' attributes in #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, etc.
      const updatedTag = line.replace(/URI=(["'])([^"']+)\1/g, (_match, quote: string, rawRef: string) => {
        try {
          const resolved = resolvePlaylistRef(rawRef, baseUrl);
          return `URI=${quote}${makeProxyHref(resolved, headersJson, sslFlag)}${quote}`;
        } catch {
          return `URI=${quote}${rawRef}${quote}`;
        }
      });
      rewritten.push(updatedTag);
      continue;
    }

    try {
      const resolved = resolvePlaylistRef(trimmed, baseUrl);
      rewritten.push(makeProxyHref(resolved, headersJson, sslFlag));
    } catch {
      rewritten.push(line);
    }
  }

  return rewritten.join('\n');
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function rewriteMpdManifest(mpdText: string, baseUrl: string, injectClearKey: boolean): string {
  let out = mpdText;

  // Inject absolute <BaseURL> if MPD uses relative segment templates without an absolute BaseURL
  const hasAbsoluteBaseUrl = /<BaseURL[^>]*>\s*https?:\/\//i.test(out);
  if (!hasAbsoluteBaseUrl) {
    const dirUrl = new URL('./', baseUrl).toString();
    out = out.replace(/<MPD\b([^>]*)>/i, `<MPD$1>\n  <BaseURL>${escapeXmlAttr(dirUrl)}</BaseURL>`);
  }

  // Strip competing Widevine/PlayReady blocks when ClearKey keys are explicitly provided,
  // and ensure standard ClearKey ContentProtection UUID is advertised for browser EME.
  if (injectClearKey) {
    out = out
      .replace(
        /<ContentProtection\b[^>]*schemeIdUri=["']urn:uuid:(?:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed|9a04f079-9840-4286-ab92-e65be0885f95)["'][^>]*>[\s\S]*?<\/ContentProtection>/gi,
        ''
      )
      .replace(
        /<ContentProtection\b[^>]*schemeIdUri=["']urn:uuid:(?:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed|9a04f079-9840-4286-ab92-e65be0885f95)["'][^>]*\/>/gi,
        ''
      );

    if (!/e2719d58-a985-b3c9-781a-b030af78d30e/i.test(out)) {
      out = out.replace(
        /(<ContentProtection\b[^>]*mp4protection[^>]*\/\s*>)/i,
        '$1\n        <ContentProtection schemeIdUri="urn:uuid:e2719d58-a985-b3c9-781a-b030af78d30e"/>'
      );
    }
  }

  return out;
}

export async function safeFetchStreamSnippet(
  rawUrl: string,
  customHeaders: Record<string, string> = {},
  acceptSSL = false,
  timeoutMs = 2800,
  maxBytes = 256 * 1024
): Promise<{ statusCode: number; finalUrl: string; contentType: string; text: string }> {
  const forwardHeaders = sanitizeForwardHeaders(JSON.stringify(customHeaders));
  const upstream = await openUpstreamStream(rawUrl, forwardHeaders, acceptSSL, undefined, timeoutMs);
  const { statusCode, headers, stream, finalUrl } = upstream;
  const contentType = String(headers['content-type'] || '').toLowerCase();

  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      resolve({
        statusCode,
        finalUrl,
        contentType,
        text: Buffer.concat(chunks).toString('utf8'),
      });
    };

    stream.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total >= maxBytes) {
        chunks.push(chunk.subarray(0, Math.max(0, maxBytes - (total - chunk.length))));
        stream.destroy();
        finish();
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', finish);
    stream.on('close', finish);
    stream.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

export async function handleStreamProxy(req: Request, res: Response): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  const rawHeaders = typeof req.query.h === 'string' ? req.query.h : undefined;
  const acceptSSL = req.query.ssl === '1';

  if (!rawUrl) {
    res.status(400).json({ error: 'رابط البث مفقود' });
    return;
  }

  const forwardHeaders = sanitizeForwardHeaders(rawHeaders);
  const cleanHeadersParam = rawHeaders ? JSON.stringify(forwardHeaders) : undefined;
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;

  let upstream: UpstreamResponse | null = null;
  try {
    upstream = await openUpstreamStream(rawUrl, forwardHeaders, acceptSSL, rangeHeader, 15000);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'تعذر الوصول إلى مصدر البث';
    if (!res.headersSent) {
      res.status(502).json({ error: message });
    }
    return;
  }

  const { statusCode, headers, stream, finalUrl } = upstream;
  let clientClosed = false;
  req.on('close', () => {
    clientClosed = true;
    stream.destroy();
  });

  if (statusCode >= 400) {
    stream.resume();
    if (!res.headersSent) {
      res.status(statusCode).json({ error: `مصدر البث أعاد الحالة ${statusCode}` });
    }
    return;
  }

  const contentType = String(headers['content-type'] || '').toLowerCase();
  const isLikelyM3u8 =
    finalUrl.toLowerCase().includes('.m3u8') ||
    contentType.includes('mpegurl') ||
    contentType.includes('vnd.apple.mpegurl');
  const isLikelyMpd =
    finalUrl.toLowerCase().includes('.mpd') ||
    contentType.includes('dash+xml');
  const injectClearKey = req.query.ck === '1';

  if (isLikelyM3u8 || isLikelyMpd) {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    stream.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_PLAYLIST_BYTES) {
        stream.destroy(new Error('حجم قائمة التشغيل يتجاوز الحد المسموح'));
        return;
      }
      chunks.push(chunk);
    });

    stream.on('end', () => {
      if (clientClosed || res.headersSent) return;
      const bodyText = Buffer.concat(chunks).toString('utf8');
      if (isLikelyMpd && /<MPD\b/i.test(bodyText)) {
        const rewrittenMpd = rewriteMpdManifest(bodyText, finalUrl, injectClearKey);
        res.status(200);
        res.setHeader('Content-Type', 'application/dash+xml; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(rewrittenMpd);
      } else if (bodyText.trimStart().startsWith('#EXTM3U')) {
        const rewritten = rewriteM3u8Playlist(bodyText, finalUrl, cleanHeadersParam, acceptSSL);
        res.status(200);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(rewritten);
      } else {
        res.status(200);
        if (contentType) res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'no-store');
        res.send(bodyText);
      }
    });

    stream.on('error', () => {
      if (!clientClosed && !res.headersSent) {
        res.status(502).json({ error: 'فشل قراءة قائمة البث' });
      }
    });
    return;
  }

  // Binary media stream (.ts, .m4s, .mpd, .mp3, .aac, key)
  res.status(statusCode);
  if (headers['content-type']) {
    res.setHeader('Content-Type', String(headers['content-type']));
  }
  if (headers['content-length']) {
    res.setHeader('Content-Length', String(headers['content-length']));
  }
  if (headers['content-range']) {
    res.setHeader('Content-Range', String(headers['content-range']));
  }
  if (headers['accept-ranges']) {
    res.setHeader('Accept-Ranges', String(headers['accept-ranges']));
  }
  res.setHeader('X-Final-Stream-Url', finalUrl);
  res.setHeader('Cache-Control', 'no-store');

  stream.on('error', () => {
    if (!res.writableEnded) {
      res.end();
    }
  });
  stream.pipe(res);
}

export async function handleLogoProxy(req: Request, res: Response): Promise<void> {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!rawUrl) {
    res.status(400).end();
    return;
  }

  let upstream: UpstreamResponse | null = null;
  try {
    upstream = await openUpstreamStream(
      rawUrl,
      { 'User-Agent': DEFAULT_UA },
      true,
      undefined,
      8000
    );
  } catch {
    res.status(404).end();
    return;
  }

  const { statusCode, headers, stream } = upstream;
  if (statusCode >= 400) {
    stream.resume();
    res.status(404).end();
    return;
  }

  const contentType = String(headers['content-type'] || 'image/png').toLowerCase();
  if (!contentType.startsWith('image/') && !contentType.includes('octet-stream')) {
    stream.resume();
    res.status(415).end();
    return;
  }

  let bytes = 0;
  const chunks: Buffer[] = [];
  req.on('close', () => stream.destroy());

  stream.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > MAX_LOGO_BYTES) {
      stream.destroy();
      return;
    }
    chunks.push(chunk);
  });

  stream.on('end', () => {
    if (res.headersSent) return;
    res.status(200);
    res.setHeader('Content-Type', contentType.startsWith('image/') ? contentType : 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.concat(chunks));
  });

  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(404).end();
    }
  });
}
