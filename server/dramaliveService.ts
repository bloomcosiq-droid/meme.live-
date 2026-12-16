import crypto from 'node:crypto';
import { safeFetchStreamSnippet } from './proxy.ts';
import type {
  BroadcastChannel,
  BroadcastKind,
  BroadcastTopic,
  StreamClearKey,
  StreamSource,
  SyncStatus,
} from '../src/types/broadcast.ts';

const AES_KEY = Buffer.from('0123456789abcdef', 'utf8');
const MAIN_BOOTSTRAP_URL = 'https://main.fastconnections.online/api/live/livedrama/v13.0.0/';
const DEFAULT_LIVE_URL = 'https://li0.highperformanceconnect.shop/api/live/livedrama/v13.0.0/';
const DEFAULT_REDIRECT_URL = 'https://re0.highperformanceconnect.shop/redirect/';
const DEFAULT_FG_CODE = (process.env.DEFAULT_FG_CODE || '232425').trim() || '232425';

const SETTINGS_TTL_MS = 5 * 60 * 1000;
const TOPICS_TTL_MS = 60 * 1000;
const CHANNELS_TTL_MS = 45 * 1000;
const STREAMS_TTL_MS = 30 * 1000;

interface ServerEndpoints {
  mainUrl: string;
  liveUrl: string;
  redirectUrl: string;
  fgcodeUrl: string;
  webPlayerUrl: string;
  webPlayerSecret: string;
  fetchedAt: number;
}

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
}

function encryptPayload(plainText: string): string {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-128-cbc', AES_KEY, iv);
  let encrypted = cipher.update(plainText, 'utf8', 'base64');
  encrypted += cipher.final('base64');
  return `${encrypted}:${iv.toString('base64')}`;
}

function decryptPayload(cipherBundle: string): string {
  const trimmed = cipherBundle.trim();
  const sepIndex = trimmed.lastIndexOf(':');
  if (sepIndex === -1) {
    throw new Error('Invalid encrypted response format');
  }
  const ct = trimmed.slice(0, sepIndex);
  const ivB64 = trimmed.slice(sepIndex + 1);
  const iv = Buffer.from(ivB64, 'base64');
  if (iv.length !== 16) {
    throw new Error('Invalid IV length in encrypted response');
  }
  const decipher = crypto.createDecipheriv('aes-128-cbc', AES_KEY, iv);
  let decrypted = decipher.update(ct, 'base64', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

function base64UrlToHex(input: string): string | null {
  try {
    const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLen);
    const buf = Buffer.from(padded, 'base64');
    if (buf.length === 0) return null;
    return buf.toString('hex');
  } catch {
    return null;
  }
}

function parseClearKey(raw?: { uuid?: string; clearkey?: string }): StreamClearKey | undefined {
  if (!raw?.clearkey) return undefined;
  const parts = raw.clearkey.split(':');
  if (parts.length !== 2) return undefined;
  const kidHex = base64UrlToHex(parts[0]);
  const keyHex = base64UrlToHex(parts[1]);
  if (!kidHex || !keyHex) return undefined;
  return { kidHex, keyHex };
}

function evpBytesToKey(password: Buffer, salt: Buffer): { key: Buffer; iv: Buffer } {
  const chunks: Buffer[] = [];
  let prev = Buffer.alloc(0);
  while (Buffer.concat(chunks).length < 48) {
    prev = crypto.createHash('md5').update(Buffer.concat([prev, password, salt])).digest();
    chunks.push(prev);
  }
  const derived = Buffer.concat(chunks);
  return {
    key: derived.subarray(0, 32),
    iv: derived.subarray(32, 48),
  };
}

function buildOfficialPlayerUrl(
  source: StreamSource,
  webPlayerUrl: string,
  webPlayerSecret: string
): string | undefined {
  if (!webPlayerUrl || !webPlayerSecret || source.format === 'iframe') {
    return undefined;
  }
  try {
    const config: Record<string, unknown> = {
      url: source.url,
    };
    if (source.format === 'dash') {
      config.mediatype = 'dash';
    } else if (source.format === 'hls') {
      config.mediatype = 'hls';
    }
    if (Object.keys(source.headers).length > 0) {
      config.swap = source.headers;
    }
    if (source.clearKey) {
      config.drm = {
        type: 'clearkey',
        keys: [{ kid: source.clearKey.kidHex, k: source.clearKey.keyHex }],
      };
    }

    const salt = crypto.randomBytes(8);
    const { key, iv } = evpBytesToKey(Buffer.from(webPlayerSecret, 'utf8'), salt);
    const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(config), 'utf8'),
      cipher.final(),
    ]);
    const salted = Buffer.concat([Buffer.from('Salted__', 'utf8'), salt, encrypted]);
    const hash = salted.toString('base64').replace(/=+$/g, '');
    const base = webPlayerUrl.endsWith('#') ? webPlayerUrl : `${webPlayerUrl}#`;
    return `${base}${hash}`;
  } catch {
    return undefined;
  }
}

function buildProxyUrl(
  targetUrl: string,
  headers: Record<string, string>,
  acceptSSL: boolean,
  hasClearKey = false
): string {
  const params = new URLSearchParams();
  params.set('url', targetUrl);
  if (Object.keys(headers).length > 0) {
    params.set('h', JSON.stringify(headers));
  }
  if (acceptSSL) {
    params.set('ssl', '1');
  }
  if (hasClearKey) {
    params.set('ck', '1');
  }
  return `/api/stream/proxy?${params.toString()}`;
}

const REAL_CHROME_UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

function isBogusBrowserUa(ua: string): boolean {
  if (!ua) return false;
  const chromeMatch = ua.match(/Chrome\/(\d+)/i);
  if (chromeMatch) {
    const major = Number.parseInt(chromeMatch[1], 10);
    if (major >= 140 || major < 80) return true;
  }
  return false;
}

function normalizeUpstreamHeaders(
  headers: Record<string, string>,
  targetUrl: string
): Record<string, string> {
  const out: Record<string, string> = { ...headers };
  const isEmbedHost =
    targetUrl.includes('quotarevival.net') ||
    targetUrl.includes('ordernap.net') ||
    targetUrl.includes('shoof.alkass.net');

  if (!out['User-Agent'] || isBogusBrowserUa(out['User-Agent']) || (isEmbedHost && out['User-Agent'].length < 25)) {
    out['User-Agent'] = REAL_CHROME_UA;
  }
  return out;
}

function decodeEmbedEconfig(econfig: string): { stream_url?: string; stream_url_nop2p?: string } | null {
  try {
    const order = [2, 0, 3, 1];
    const raw = Buffer.from(econfig.trim(), 'base64').toString('utf8');
    if (!raw || raw.length < 16) return null;
    const chunkLen = Math.ceil(raw.length / 4);
    const chunks = [0, 1, 2, 3].map((i) => raw.slice(i * chunkLen, (i + 1) * chunkLen));
    const reordered: string[] = [];
    for (let i = 0; i < 4; i++) {
      const cleaned = chunks[i].slice(0, 3) + chunks[i].slice(4);
      reordered[order[i]] = Buffer.from(cleaned, 'base64').toString('utf8');
    }
    const decodedJson = Buffer.from(reordered.join(''), 'base64').toString('utf8');
    return JSON.parse(decodedJson) as { stream_url?: string; stream_url_nop2p?: string };
  } catch {
    return null;
  }
}

function extractEconfigUrls(html: string): string[] {
  const urls: string[] = [];
  const econfigMatch = html.match(/_econfig\s*=\s*['"]([A-Za-z0-9+/=_-]+)['"]/);
  if (econfigMatch?.[1]) {
    const cfg = decodeEmbedEconfig(econfigMatch[1]);
    if (cfg?.stream_url_nop2p && cfg.stream_url_nop2p.startsWith('http')) {
      urls.push(cfg.stream_url_nop2p);
    }
    if (cfg?.stream_url && cfg.stream_url.startsWith('http') && !urls.includes(cfg.stream_url)) {
      urls.push(cfg.stream_url);
    }
  }
  const m3u8Matches = html.match(/https?:\/\/[^\s"'<>\\]+?\.m3u8(?:\?[^\s"'<>\\]*)?/gi) || [];
  for (const m of m3u8Matches) {
    if (!urls.includes(m)) urls.push(m);
  }
  return urls;
}

function normalizeLogoUrl(rawLogo: unknown): string {
  if (typeof rawLogo !== 'string') return '';
  const trimmed = rawLogo.trim();
  if (!trimmed || (!trimmed.startsWith('http://') && !trimmed.startsWith('https://'))) {
    return '';
  }
  return `/api/logo?url=${encodeURIComponent(trimmed)}`;
}

function detectFormat(url: string, mediatype?: string, agent?: string): StreamSource['format'] {
  const lowerUrl = url.toLowerCase();
  const lowerMedia = (mediatype || '').toLowerCase();
  const lowerAgent = (agent || '').toLowerCase();

  if (lowerMedia === 'dash' || lowerUrl.includes('.mpd')) {
    return 'dash';
  }
  if (lowerUrl.includes('.m3u8') || lowerUrl.includes('/hls/') || lowerUrl.includes('playlist')) {
    return 'hls';
  }
  if (
    lowerUrl.includes('youtube.com/') ||
    lowerUrl.includes('youtu.be/') ||
    lowerAgent === 'web-player' ||
    lowerAgent === 'double_redirect'
  ) {
    return 'iframe';
  }
  if (
    lowerUrl.endsWith('.mp3') ||
    lowerUrl.endsWith('.aac') ||
    lowerUrl.endsWith('.ogg') ||
    lowerUrl.includes(':8000') ||
    lowerUrl.includes('icecast') ||
    lowerUrl.includes('shoutcast')
  ) {
    return 'audio';
  }
  return 'hls';
}

function normalizeYouTubeEmbed(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('youtube.com')) {
      if (parsed.pathname === '/watch') {
        const v = parsed.searchParams.get('v');
        if (v) return `https://www.youtube.com/embed/${encodeURIComponent(v)}?autoplay=1&rel=0`;
      }
      if (parsed.pathname.startsWith('/live/')) {
        const id = parsed.pathname.split('/')[2];
        if (id) return `https://www.youtube.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0`;
      }
      if (parsed.pathname.startsWith('/embed/')) {
        return url;
      }
    }
    if (host === 'youtu.be') {
      const id = parsed.pathname.slice(1);
      if (id) return `https://www.youtube.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0`;
    }
  } catch {
    return null;
  }
  return null;
}

function deriveSourceTag(
  description: string,
  format: StreamSource['format'],
  targetUrl: string,
  clearKey?: StreamClearKey
): string {
  if (description) {
    const clean = description.trim();
    if (clean.length <= 8) return clean.toUpperCase();
    return clean.slice(0, 10);
  }
  if (targetUrl.includes('youtube.com') || targetUrl.includes('youtu.be')) return 'YT';
  if (targetUrl.includes('quotarevival.net')) return 'SD';
  if (targetUrl.includes('ordernap.net')) return 'DLW';
  if (targetUrl.includes('alkass.net')) return 'HD';
  if (format === 'dash') return clearKey ? 'M+' : 'DASH';
  if (format === 'audio') return 'FM';
  if (format === 'iframe') return 'WEB';
  return 'HLS';
}

function parseSingleSourceCandidate(
  rawItem: string,
  agentHint: string,
  index: number,
  isPrimary: boolean,
  channelType: BroadcastKind
): StreamSource | null {
  const trimmed = rawItem.trim();
  if (!trimmed) return null;

  let targetUrl = '';
  let headers: Record<string, string> = {};
  let acceptSSL = false;
  let mediatype = '';
  let clearKey: StreamClearKey | undefined;
  let description = '';

  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as {
        url?: string;
        iframe?: string;
        agent?: string;
        acceptSSL?: string | boolean;
        mediatype?: string;
        description?: string;
        headers?: Record<string, string>;
        drm?: { uuid?: string; clearkey?: string };
      };
      targetUrl = (obj.url || obj.iframe || '').trim();
      if (obj.headers && typeof obj.headers === 'object') {
        for (const [k, v] of Object.entries(obj.headers)) {
          if (typeof v === 'string' && v.trim()) {
            headers[k] = v.trim();
          }
        }
      }
      if (obj.agent && !headers['User-Agent']) {
        headers['User-Agent'] = obj.agent;
      }
      acceptSSL = obj.acceptSSL === '1' || obj.acceptSSL === true;
      mediatype = obj.mediatype || '';
      description = (obj.description || '').replace(/^description_|_$/g, '');
      clearKey = parseClearKey(obj.drm);
    } catch {
      return null;
    }
  } else {
    targetUrl = trimmed;
    if (agentHint && agentHint !== 'redirect' && agentHint !== 'double_redirect' && agentHint !== 'advanced') {
      headers['User-Agent'] = agentHint;
    }
  }

  if (!targetUrl || targetUrl === '1' || targetUrl.includes('.LS.V2')) {
    return null;
  }
  if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
    return null;
  }

  headers = normalizeUpstreamHeaders(headers, targetUrl);

  let format = detectFormat(targetUrl, mediatype, agentHint);
  if (channelType === 'radio' && format === 'hls' && !targetUrl.toLowerCase().includes('.m3u8')) {
    format = 'audio';
  }

  if (format === 'iframe') {
    const embedUrl = normalizeYouTubeEmbed(targetUrl);
    if (embedUrl) {
      targetUrl = embedUrl;
    }
  }

  const isYoutube = targetUrl.includes('youtube.com') || targetUrl.includes('youtu.be');
  const labelParts: string[] = [];
  if (description) {
    labelParts.push(description);
  } else if (isYoutube) {
    labelParts.push('YouTube مباشر');
  } else if (format === 'dash') {
    labelParts.push(clearKey ? 'DASH HD' : 'DASH');
  } else if (format === 'hls') {
    labelParts.push('HLS مباشر');
  } else if (format === 'audio') {
    labelParts.push('بث إذاعي');
  } else {
    labelParts.push('مشغل ويب');
  }

  const hostTag = (() => {
    try {
      const h = new URL(targetUrl).hostname;
      if (h.includes('edgenextcdn')) return 'CDN 1';
      if (h.includes('shahid')) return 'CDN 2';
      if (h.includes('intigral')) return 'CDN 3';
      if (h.includes('playco')) return 'CDN 4';
      return '';
    } catch {
      return '';
    }
  })();

  const baseDesc = labelParts.join(' ');
  const label = hostTag ? `${baseDesc} · ${hostTag}` : baseDesc;
  const tag = deriveSourceTag(description, format, targetUrl, clearKey);

  return {
    id: `srv_${index}_${crypto.createHash('md5').update(targetUrl).digest('hex').slice(0, 8)}`,
    label,
    tag,
    format,
    url: targetUrl,
    proxiedUrl: format === 'iframe' ? targetUrl : buildProxyUrl(targetUrl, headers, acceptSSL, Boolean(clearKey)),
    headers,
    acceptSSL,
    clearKey,
    isPrimary,
    status: format === 'iframe' ? 'embed' : undefined,
  };
}

function buildSourceDedupeKey(src: StreamSource): string {
  const sortedHeaders = Object.keys(src.headers)
    .sort()
    .map((k) => `${k}:${src.headers[k]}`)
    .join('|');
  return `${src.url}::${sortedHeaders}::${src.acceptSSL ? '1' : '0'}`;
}

export function parseChannelSources(
  rawUrl: string,
  agent: string,
  backupRaw: string,
  channelType: BroadcastKind
): StreamSource[] {
  const candidates: StreamSource[] = [];
  const seenKeys = new Set<string>();

  const primary = parseSingleSourceCandidate(rawUrl, agent, 0, true, channelType);
  if (primary) {
    seenKeys.add(buildSourceDedupeKey(primary));
    candidates.push(primary);
  }

  if (backupRaw) {
    const segments = backupRaw.split(' -;- ');
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i].trim();
      if (!seg) continue;
      const agentSepIdx = seg.lastIndexOf(' -- ');
      const payload = agentSepIdx !== -1 ? seg.slice(0, agentSepIdx).trim() : seg;
      const segAgent = agentSepIdx !== -1 ? seg.slice(agentSepIdx + 4).trim() : agent;
      const parsed = parseSingleSourceCandidate(payload, segAgent, candidates.length, candidates.length === 0, channelType);
      if (parsed) {
        const key = buildSourceDedupeKey(parsed);
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          candidates.push(parsed);
        }
      }
    }
  }

  const scoreSource = (s: StreamSource): number => {
    let score = 0;
    if (s.status === 'verified') score += 500;
    else if (s.status === 'embed') {
      score += s.url.includes('quotarevival.net') ? 190 : s.url.includes('ordernap.net') ? 170 : 150;
    } else if (s.status === 'backup') score -= 200;

    if (s.format === 'hls') score += 100;
    else if (s.format === 'audio') score += 90;
    else if (s.format === 'dash') score += 60;
    else if (s.format === 'iframe') score += 40;
    if (!s.acceptSSL) score += 15;
    if (s.url.startsWith('https://')) score += 5;
    if (s.isPrimary) score += 2;
    return score;
  };

  return candidates.sort((a, b) => scoreSource(b) - scoreSource(a));
}

async function resolveAndProbeSource(source: StreamSource): Promise<StreamSource> {
  // 1. Resolve YouTube channel /@handle/live URLs into playable YouTube embeds
  if (
    source.format === 'iframe' &&
    (source.url.includes('youtube.com/@') || source.url.includes('youtube.com/c/'))
  ) {
    try {
      const res = await safeFetchStreamSnippet(source.url, source.headers, false, 4500, 900 * 1024);
      const vidMatch = res.text.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
      if (vidMatch?.[1]) {
        const embedUrl = `https://www.youtube.com/embed/${encodeURIComponent(vidMatch[1])}?autoplay=1&rel=0`;
        return {
          ...source,
          url: embedUrl,
          proxiedUrl: embedUrl,
          label: 'YouTube مباشر',
          tag: 'YT',
          status: 'embed',
        };
      }
    } catch {
      // Keep original if extraction fails
    }
    return { ...source, status: 'backup' };
  }

  // 2. Decode quotarevival.net / ordernap.net (_econfig) & inline HLS embeds into ad-free verified HLS streams
  if (source.format === 'iframe') {
    const isEconfigHost =
      source.url.includes('quotarevival.net') ||
      source.url.includes('ordernap.net') ||
      source.url.includes('shoof.alkass.net');

    if (isEconfigHost) {
      try {
        const embedOrigin = new URL(source.url).origin;
        const pageHeaders: Record<string, string> = {
          'User-Agent': REAL_CHROME_UA,
          'Referer': source.headers.Referer || `${embedOrigin}/`,
        };
        const pageRes = await safeFetchStreamSnippet(source.url, pageHeaders, true, 5000, 400 * 1024);
        if (pageRes.statusCode >= 200 && pageRes.statusCode < 300) {
          const candidates = extractEconfigUrls(pageRes.text);
          const streamHeaders: Record<string, string> = {
            'User-Agent': REAL_CHROME_UA,
            'Referer': `${embedOrigin}/`,
            'Origin': embedOrigin,
          };

          for (const hlsUrl of candidates) {
            try {
              const probe = await safeFetchStreamSnippet(hlsUrl, streamHeaders, true, 4000, 16384);
              if (
                probe.statusCode >= 200 &&
                probe.statusCode < 300 &&
                probe.text.trimStart().toUpperCase().includes('#EXTM3U')
              ) {
                return {
                  ...source,
                  format: 'hls',
                  url: hlsUrl,
                  headers: streamHeaders,
                  acceptSSL: true,
                  proxiedUrl: buildProxyUrl(hlsUrl, streamHeaders, true),
                  status: 'verified',
                };
              }
            } catch {
              // try next candidate URL
            }
          }
          // Embed page itself failed to yield a live stream
          return { ...source, status: 'backup' };
        }
      } catch {
        return { ...source, status: 'backup' };
      }
    }

    return { ...source, status: 'embed' };
  }

  // 3. Resolve EasyBroadcast token endpoints (e.g. token.easybroadcast.io/all?url=...)
  let candidate = source;
  if (source.url.includes('token.easybroadcast.io/')) {
    try {
      const parsedTok = new URL(source.url);
      const innerUrl = parsedTok.searchParams.get('url');
      if (innerUrl && (innerUrl.startsWith('http://') || innerUrl.startsWith('https://'))) {
        const tokRes = await safeFetchStreamSnippet(source.url, source.headers, source.acceptSSL, 3000, 8192);
        const tokenQuery = tokRes.text.trim();
        if (tokRes.statusCode >= 200 && tokRes.statusCode < 300 && tokenQuery.includes('token=')) {
          const joinChar = innerUrl.includes('?') ? '&' : '?';
          const finalUrl = `${innerUrl}${joinChar}${tokenQuery}`;
          candidate = {
            ...source,
            url: finalUrl,
            proxiedUrl: buildProxyUrl(finalUrl, source.headers, source.acceptSSL),
          };
        }
      }
    } catch {
      // Fall through to probe
    }
  }

  // 4. Fast health probe on HLS / DASH / Audio streams
  try {
    const probe = await safeFetchStreamSnippet(
      candidate.url,
      candidate.headers,
      candidate.acceptSSL,
      4000,
      16384
    );
    const bodyUpper = probe.text.trimStart().slice(0, 200).toUpperCase();
    const okStatus = probe.statusCode >= 200 && probe.statusCode < 300;
    const validContent =
      candidate.format === 'hls'
        ? bodyUpper.includes('#EXTM3U')
        : candidate.format === 'dash'
          ? bodyUpper.includes('<MPD') || probe.contentType.includes('dash')
          : okStatus;

    if (okStatus && validContent) {
      return { ...candidate, status: 'verified' };
    }
    return { ...candidate, status: 'backup' };
  } catch {
    return { ...candidate, status: 'backup' };
  }
}

export class DramaLiveService {
  private endpoints: ServerEndpoints = {
    mainUrl: MAIN_BOOTSTRAP_URL,
    liveUrl: DEFAULT_LIVE_URL,
    redirectUrl: DEFAULT_REDIRECT_URL,
    fgcodeUrl: 'fgcode.org',
    webPlayerUrl: 'https://li0.highperformanceconnect.shop/player/v3/player.html#',
    webPlayerSecret: 'REPLACE_WITH_YOUR_SECRET',
    fetchedAt: 0,
  };

  private deviceId = crypto.randomUUID();
  private redirectServiceDownUntil = 0;
  private activatedCodes = new Set<string>();
  private topicsCache = new Map<string, CacheEntry<BroadcastTopic[]>>();
  private channelsCache = new Map<string, CacheEntry<BroadcastChannel[]>>();
  private streamsCache = new Map<string, CacheEntry<StreamSource[]>>();
  private lastSyncedAt = new Date().toISOString();

  private buildBasePayload(fgCode: string, language: 'ar' | 'en' = 'ar'): Record<string, unknown> {
    return {
      user_id: 'empty',
      device_id: this.deviceId,
      device_api: '241',
      version_name: 'web_13.0.3',
      language,
      timezone: 'Etc/GMT',
      device_type: 'phone',
      os_platform: 'web',
      os: 'Chrome/130.0.0.0',
      KEY_ACTIVATED_TYPE: fgCode,
      store: 'web',
      isStoreVersion: true,
      isPremium: false,
      isCoupon_active: false,
      hideAds: false,
      appCount: JSON.stringify({ runCount: 1, adsLoaded: 0, adsShowed: 0, adsFailed: 0 }),
      mainServer: this.endpoints.mainUrl,
    };
  }

  private async postEncrypted<T = Record<string, unknown>>(
    url: string,
    payload: Record<string, unknown>,
    timeoutMs = 12000
  ): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Origin': 'https://web.dramalive.cc',
          'Referer': 'https://web.dramalive.cc/',
          'User-Agent': REAL_CHROME_UA,
        },
        body: encryptPayload(JSON.stringify(payload)),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`Upstream HTTP ${res.status}`);
      }
      const text = await res.text();
      if (!text.trim() || !text.includes(':')) {
        throw new Error('Upstream returned empty or unencrypted body');
      }
      const decrypted = decryptPayload(text);
      return JSON.parse(decrypted) as T;
    } finally {
      clearTimeout(timeout);
    }
  }

  async ensureSettings(force = false): Promise<ServerEndpoints> {
    const now = Date.now();
    if (!force && this.endpoints.fetchedAt > 0 && now - this.endpoints.fetchedAt < SETTINGS_TTL_MS) {
      return this.endpoints;
    }

    try {
      const data = await this.postEncrypted<{
        result: number;
        settings?: {
          serverSettingsModel?: {
            server_url?: string;
            live_url?: string;
            redirect_url?: string;
            fgcode_url?: string;
            webPlayerUrl?: string;
            webPlayerSecret?: string;
          };
        };
      }>(`${MAIN_BOOTSTRAP_URL}getSettings`, this.buildBasePayload('KEY_ACTIVATED', 'en'));

      const model = data.settings?.serverSettingsModel;
      if (data.result === 0 && model) {
        this.endpoints = {
          mainUrl: model.server_url || MAIN_BOOTSTRAP_URL,
          liveUrl: model.live_url || DEFAULT_LIVE_URL,
          redirectUrl: model.redirect_url || DEFAULT_REDIRECT_URL,
          fgcodeUrl: model.fgcode_url || 'fgcode.org',
          webPlayerUrl: model.webPlayerUrl || 'https://li0.highperformanceconnect.shop/player/v3/player.html#',
          webPlayerSecret: model.webPlayerSecret || 'REPLACE_WITH_YOUR_SECRET',
          fetchedAt: now,
        };
      }
    } catch {
      if (this.endpoints.fetchedAt === 0) {
        this.endpoints.fetchedAt = now - SETTINGS_TTL_MS + 30_000;
      }
    }

    return this.endpoints;
  }

  private async tryResolveRedirectEntries(
    channelId: string,
    rawUrl: string,
    agent: string,
    backupRaw: string,
    channelType: BroadcastKind,
    fgCode: string,
    language: 'ar' | 'en'
  ): Promise<StreamSource[]> {
    if (Date.now() < this.redirectServiceDownUntil) {
      return [];
    }

    const redirectTokens: Array<{ url: string; agent: string }> = [];
    if (rawUrl.includes('.LS.V2')) {
      redirectTokens.push({ url: rawUrl.trim(), agent: agent || 'redirect' });
    }
    if (backupRaw) {
      for (const seg of backupRaw.split(' -;- ')) {
        const trimmed = seg.trim();
        if (!trimmed || !trimmed.includes('.LS.V2')) continue;
        const sepIdx = trimmed.lastIndexOf(' -- ');
        const urlPart = sepIdx !== -1 ? trimmed.slice(0, sepIdx).trim() : trimmed;
        const agentPart = sepIdx !== -1 ? trimmed.slice(sepIdx + 4).trim() : agent || 'redirect';
        if (urlPart.includes('.LS.V2')) {
          redirectTokens.push({ url: urlPart, agent: agentPart });
        }
      }
    }

    if (redirectTokens.length === 0) return [];

    const endpoints = await this.ensureSettings();
    const baseRedirect = endpoints.redirectUrl.replace(/\/+$/, '');
    const resolvedSources: StreamSource[] = [];

    for (const tokenItem of redirectTokens.slice(0, 4)) {
      if (Date.now() < this.redirectServiceDownUntil) break;
      try {
        const res = await this.postEncrypted<{
          result?: number;
          data?: {
            url?: string;
            agent?: string;
            backup?: string;
          };
        }>(
          `${baseRedirect}/glbr`,
          {
            ...this.buildBasePayload(fgCode, language),
            id: channelId,
            url: tokenItem.url,
            agent: tokenItem.agent,
          },
          4500
        );

        if (res.result === 0 && res.data?.url) {
          const parsed = parseChannelSources(
            String(res.data.url || ''),
            String(res.data.agent || ''),
            String(res.data.backup || ''),
            channelType
          );
          resolvedSources.push(...parsed);
        }
      } catch {
        // Short circuit breaker (30s) when upstream re0 redirect server returns an error
        this.redirectServiceDownUntil = Date.now() + 30_000;
        break;
      }
    }

    return resolvedSources;
  }

  private async postLiveWithRetry<T = Record<string, unknown>>(
    pathSegment: string,
    payloadBuilder: () => Record<string, unknown>,
    forceRefresh = false
  ): Promise<T> {
    let endpoints = await this.ensureSettings(forceRefresh);
    let baseLive = endpoints.liveUrl.replace(/\/+$/, '');
    try {
      return await this.postEncrypted<T>(`${baseLive}/${pathSegment}`, payloadBuilder());
    } catch (firstErr) {
      // Refresh settings in case DramaLive rotated live_url upstream, then retry once
      endpoints = await this.ensureSettings(true);
      const nextLive = endpoints.liveUrl.replace(/\/+$/, '');
      if (nextLive !== baseLive) {
        baseLive = nextLive;
        return await this.postEncrypted<T>(`${baseLive}/${pathSegment}`, payloadBuilder());
      }
      throw firstErr;
    }
  }

  async ensureActivated(fgCode = DEFAULT_FG_CODE): Promise<boolean> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;
    if (this.activatedCodes.has(cleanCode)) {
      return true;
    }
    try {
      const res = await this.postLiveWithRetry<{ result: number; data?: string }>(
        'activate',
        () => ({
          ...this.buildBasePayload('KEY_ACTIVATED', 'en'),
          code: cleanCode,
        })
      );
      if (res.result === 0) {
        this.activatedCodes.add(cleanCode);
        return true;
      }
    } catch {
      // Allow fallback usage even if activate endpoint is rate-limited
    }
    this.activatedCodes.add(cleanCode);
    return true;
  }

  async getTopics(
    type: BroadcastKind,
    fgCode = DEFAULT_FG_CODE,
    language: 'ar' | 'en' = 'ar',
    forceRefresh = false
  ): Promise<BroadcastTopic[]> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;
    const cacheKey = `${cleanCode}:${type}:${language}`;
    const cached = this.topicsCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < TOPICS_TTL_MS) {
      return cached.value;
    }

    await this.ensureActivated(cleanCode);

    const res = await this.postLiveWithRetry<{
      result: number;
      live_topics?: Array<{ id_topic?: string; name_topic?: string; img_url_topic?: string }>;
    }>(
      'getliveTopics',
      () => ({
        ...this.buildBasePayload(cleanCode, language),
        type,
      }),
      forceRefresh
    );

    const topics: BroadcastTopic[] = (res.live_topics || [])
      .filter((t) => Boolean(t.id_topic && t.name_topic))
      .map((t) => ({
        id: String(t.id_topic),
        name: String(t.name_topic),
        iconUrl: normalizeLogoUrl(t.img_url_topic),
      }));

    this.topicsCache.set(cacheKey, { value: topics, fetchedAt: Date.now() });
    this.lastSyncedAt = new Date().toISOString();
    return topics;
  }

  private mapRawChannel(
    raw: {
      type?: string;
      id_live?: string;
      name?: string;
      url?: string;
      agent?: string;
      backup?: string;
      img_url?: string;
      id_topic?: string;
    },
    fallbackTopicId: string,
    fallbackType: BroadcastKind
  ): BroadcastChannel {
    const chType: BroadcastKind = raw.type === 'radio' ? 'radio' : fallbackType;
    const rawUrl = String(raw.url || '');
    const agent = String(raw.agent || '');
    const backupRaw = String(raw.backup || '');
    return {
      id: String(raw.id_live || ''),
      name: String(raw.name || 'قناة غير مسماة'),
      topicId: String(raw.id_topic || fallbackTopicId),
      type: chType,
      logoUrl: normalizeLogoUrl(raw.img_url),
      rawUrl,
      agent,
      backupRaw,
      sources: parseChannelSources(rawUrl, agent, backupRaw, chType),
    };
  }

  async getChannelsByTopic(
    topicId: string,
    type: BroadcastKind,
    fgCode = DEFAULT_FG_CODE,
    language: 'ar' | 'en' = 'ar',
    forceRefresh = false
  ): Promise<BroadcastChannel[]> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;
    const cacheKey = `${cleanCode}:${type}:${topicId}:${language}`;
    const cached = this.channelsCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CHANNELS_TTL_MS) {
      return cached.value;
    }

    await this.ensureActivated(cleanCode);

    const res = await this.postLiveWithRetry<{
      result: number;
      live?: Array<{
        type?: string;
        id_live?: string;
        name?: string;
        url?: string;
        agent?: string;
        backup?: string;
        img_url?: string;
        id_topic?: string;
      }> | null;
    }>(
      'getLiveByTopic',
      () => ({
        ...this.buildBasePayload(cleanCode, language),
        type,
        topic: topicId,
      }),
      forceRefresh
    );

    const channels = (res.live || [])
      .filter((c) => Boolean(c.id_live && c.name))
      .map((c) => this.mapRawChannel(c, topicId, type));

    this.channelsCache.set(cacheKey, { value: channels, fetchedAt: Date.now() });
    this.lastSyncedAt = new Date().toISOString();
    return channels;
  }

  async searchChannels(
    query: string,
    fgCode = DEFAULT_FG_CODE,
    language: 'ar' | 'en' = 'ar'
  ): Promise<BroadcastChannel[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;

    await this.ensureActivated(cleanCode);

    const res = await this.postLiveWithRetry<{
      result: number;
      live?: Array<{
        type?: string;
        id_live?: string;
        name?: string;
        url?: string;
        agent?: string;
        backup?: string;
        img_url?: string;
        id_topic?: string;
      }> | null;
    }>('searchLive', () => ({
      ...this.buildBasePayload(cleanCode, language),
      word: cleanQuery,
    }));

    return (res.live || [])
      .filter((c) => Boolean(c.id_live && c.name))
      .map((c) => this.mapRawChannel(c, 'search', c.type === 'radio' ? 'radio' : 'tv'));
  }

  async getChannelStreams(
    channelId: string,
    type: BroadcastKind = 'tv',
    fgCode = DEFAULT_FG_CODE,
    language: 'ar' | 'en' = 'ar',
    forceRefresh = false
  ): Promise<{ channel: BroadcastChannel; sources: StreamSource[]; updatedAt: string }> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;
    const cacheKey = `${cleanCode}:${channelId}`;
    const cached = this.streamsCache.get(cacheKey);

    await this.ensureActivated(cleanCode);

    const res = await this.postLiveWithRetry<{
      result: number;
      live?: {
        type?: string;
        id_live?: string;
        name?: string;
        url?: string;
        agent?: string;
        backup?: string;
        img_url?: string;
        id_topic?: string;
      } | null;
    }>(
      'getLiveAllStreamsById',
      () => ({
        ...this.buildBasePayload(cleanCode, language),
        id: channelId,
      }),
      forceRefresh
    );

    if (!res.live) {
      if (cached) {
        return {
          channel: {
            id: channelId,
            name: channelId,
            topicId: '',
            type,
            logoUrl: '',
            rawUrl: '',
            agent: '',
            backupRaw: '',
            sources: cached.value,
          },
          sources: cached.value,
          updatedAt: new Date(cached.fetchedAt).toISOString(),
        };
      }
      throw new Error('لم يتم العثور على روابط بث لهذه القناة');
    }

    const endpoints = await this.ensureSettings();
    const mapped = this.mapRawChannel(res.live, res.live.id_topic || '', type);
    const redirectExtras = await this.tryResolveRedirectEntries(
      channelId,
      mapped.rawUrl,
      mapped.agent,
      mapped.backupRaw,
      mapped.type,
      cleanCode,
      language
    );

    const allCandidates: StreamSource[] = [];
    const seenKeys = new Set<string>();
    for (const s of [...redirectExtras, ...mapped.sources]) {
      const key = buildSourceDedupeKey(s);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        allCandidates.push(s);
      }
    }

    // Probe top 16 servers in parallel; keep ALL remaining parsed servers from source without truncation
    const headToProbe = allCandidates.slice(0, 16);
    const tailRest = allCandidates.slice(16).map((s) => ({
      ...s,
      status: s.format === 'iframe' ? ('embed' as const) : ('backup' as const),
    }));
    const probed = [
      ...(await Promise.all(headToProbe.map((src) => resolveAndProbeSource(src)))),
      ...tailRest,
    ];

    const rankScore = (s: StreamSource): number => {
      let score = 0;
      if (s.status === 'verified') score += 600;
      else if (s.status === 'embed') score += 200;
      else if (s.status === 'backup') score -= 250;

      if (s.format === 'hls') score += 100;
      else if (s.format === 'audio') score += 95;
      else if (s.format === 'dash') score += 70;
      else if (s.format === 'iframe') score += 50;
      if (!s.acceptSSL) score += 15;
      if (s.url.startsWith('https://')) score += 5;
      return score;
    };

    const sorted = probed
      .sort((a, b) => rankScore(b) - rankScore(a))
      .map((s, idx) => ({
        ...s,
        label: `سيرفر ${idx + 1} · ${s.tag || s.label}`,
        officialPlayerUrl: buildOfficialPlayerUrl(
          s,
          endpoints.webPlayerUrl,
          endpoints.webPlayerSecret
        ),
      }));

    mapped.sources = sorted;
    this.streamsCache.set(cacheKey, { value: sorted, fetchedAt: Date.now() });
    this.lastSyncedAt = new Date().toISOString();

    return {
      channel: mapped,
      sources: sorted,
      updatedAt: this.lastSyncedAt,
    };
  }

  async getStatus(fgCode = DEFAULT_FG_CODE): Promise<SyncStatus> {
    const cleanCode = fgCode.replace(/\s+/g, '') || DEFAULT_FG_CODE;
    const endpoints = await this.ensureSettings();
    const tvTopics = this.topicsCache.get(`${cleanCode}:tv:ar`)?.value.length ?? 0;
    const radioTopics = this.topicsCache.get(`${cleanCode}:radio:ar`)?.value.length ?? 0;
    return {
      fgCode: cleanCode,
      activated: this.activatedCodes.has(cleanCode),
      termsBypassed: true,
      liveServerUrl: endpoints.liveUrl,
      tvTopicsCount: tvTopics,
      radioTopicsCount: radioTopics,
      lastSyncedAt: this.lastSyncedAt,
      syncIntervalSeconds: 60,
      settingsAgeSeconds: endpoints.fetchedAt
        ? Math.max(0, Math.floor((Date.now() - endpoints.fetchedAt) / 1000))
        : 0,
    };
  }

  clearCaches(): void {
    this.topicsCache.clear();
    this.channelsCache.clear();
    this.streamsCache.clear();
    this.endpoints.fetchedAt = 0;
  }
}

export const dramaLiveService = new DramaLiveService();
export const DEFAULT_FG = DEFAULT_FG_CODE;
