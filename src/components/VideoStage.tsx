import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import shaka from 'shaka-player';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Maximize,
  Minimize,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Scaling,
  SlidersHorizontal,
  Star,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { BroadcastChannel, StreamSource } from '../types/broadcast';

interface QualityOption {
  id: number;
  label: string;
}

type PlayerEngine = 'official' | 'native';

interface VideoStageProps {
  channel: BroadcastChannel | null;
  sources: StreamSource[];
  activeSourceIndex: number;
  loadingStreams: boolean;
  isFavorite: boolean;
  dockChannels?: BroadcastChannel[];
  hasPrevChannel?: boolean;
  hasNextChannel?: boolean;
  onPrevChannel?: () => void;
  onNextChannel?: () => void;
  onSelectChannel?: (channel: BroadcastChannel) => void;
  onSelectSource: (index: number) => void;
  onRefreshStreams: () => void;
  onToggleFavorite: (channelId: string) => void;
}

const BACKDROP_URL = '/src/assets/images/broadcast_stage_backdrop_1797396014219.jpg';

function buildClientProxyUrl(
  targetUrl: string,
  headers: Record<string, string>,
  acceptSSL: boolean
): string {
  const params = new URLSearchParams();
  params.set('url', targetUrl);
  if (Object.keys(headers).length > 0) {
    params.set('h', JSON.stringify(headers));
  }
  if (acceptSSL) {
    params.set('ssl', '1');
  }
  return `/api/stream/proxy?${params.toString()}`;
}

function buildOfficialWrapperSrc(
  source: StreamSource,
  muted: boolean,
  volume: number,
  reloadNonce: number
): string {
  const params = new URLSearchParams();
  params.set('src', source.proxiedUrl);
  params.set('direct', source.url);
  params.set('format', source.format);
  params.set('raw', source.url);
  if (Object.keys(source.headers).length > 0) {
    params.set('h', JSON.stringify(source.headers));
  }
  if (source.acceptSSL) {
    params.set('ssl', '1');
  }
  if (source.clearKey) {
    params.set('kid', source.clearKey.kidHex);
    params.set('key', source.clearKey.keyHex);
  }
  params.set('muted', muted ? '1' : '0');
  params.set('vol', String(volume));
  params.set('r', String(reloadNonce));
  return `/official-player.html?${params.toString()}`;
}

function formatFriendlyError(rawReason: string): string {
  const lower = rawReason.toLowerCase();
  if (lower.includes('6007') || lower.includes('key') || lower.includes('drm')) {
    return 'المتصفح لم يتمكن من فك تشفير هذا البث، جرّب سيرفراً آخر.';
  }
  if (lower.includes('1001') || lower.includes('403') || lower.includes('manifest')) {
    return 'هذا السيرفر غير متاح حالياً من المصدر، اختر سيرفراً آخر أو أعد المحاولة.';
  }
  if (lower.includes('json') || lower.startsWith('{')) {
    return 'تعذر تشغيل هذا السيرفر، جرّب سيرفراً آخر.';
  }
  return 'تعذر تشغيل البث حالياً، اختر سيرفراً آخر أو أعد المحاولة.';
}

function getShortServerTag(src: StreamSource): string {
  if (src.tag) return src.tag;
  if (src.format === 'dash') return src.clearKey ? 'M+' : 'DASH';
  if (src.format === 'iframe') return 'WEB';
  if (src.format === 'audio') return 'FM';
  return 'HLS';
}

export function VideoStage({
  channel,
  sources,
  activeSourceIndex,
  loadingStreams,
  isFavorite,
  dockChannels = [],
  hasPrevChannel = false,
  hasNextChannel = false,
  onPrevChannel,
  onNextChannel,
  onSelectChannel,
  onSelectSource,
  onRefreshStreams,
  onToggleFavorite,
}: VideoStageProps) {
  const stageShellRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const officialFrameRef = useRef<HTMLIFrameElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const shakaRef = useRef<shaka.Player | null>(null);
  const activeDockCardRef = useRef<HTMLButtonElement | null>(null);

  const [playerEngine, setPlayerEngine] = useState<PlayerEngine>('official');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(0.9);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [videoFitCover, setVideoFitCover] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [backdropFailed, setBackdropFailed] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [selectedQuality, setSelectedQuality] = useState<number>(-1);

  const activeSource = sources[activeSourceIndex] || null;
  const activeSourceRef = useRef<StreamSource | null>(activeSource);
  activeSourceRef.current = activeSource;

  const isRadioOrAudio =
    channel?.type === 'radio' || activeSource?.format === 'audio';

  // Use DramaLive official Clappr engine for HLS live TV streams; native Shaka for ClearKey DASH
  const useOfficialEngine = Boolean(
    channel &&
      activeSource &&
      playerEngine === 'official' &&
      !isRadioOrAudio &&
      activeSource.format === 'hls'
  );

  useEffect(() => {
    setLogoFailed(false);
    setStreamError(null);
  }, [channel?.id]);

  // Keep active channel smoothly centered inside the quick channel dock
  useEffect(() => {
    if (activeDockCardRef.current) {
      activeDockCardRef.current.scrollIntoView({
        behavior: 'smooth',
        inline: 'center',
        block: 'nearest',
      });
    }
  }, [channel?.id]);

  const tryFailoverOrError = useCallback(
    (reason: string) => {
      if (activeSourceIndex + 1 < sources.length) {
        setStreamError(
          `جارٍ الانتقال إلى السيرفر التالي (${activeSourceIndex + 2} من ${sources.length})...`
        );
        onSelectSource(activeSourceIndex + 1);
      } else {
        setIsBuffering(false);
        setStreamError(formatFriendlyError(reason));
      }
    },
    [activeSourceIndex, sources.length, onSelectSource]
  );

  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.muted = isMuted;
      video.volume = volume;
    }
    if (useOfficialEngine && officialFrameRef.current?.contentWindow) {
      officialFrameRef.current.contentWindow.postMessage(
        { type: 'cmd:mute', muted: isMuted },
        window.location.origin
      );
      if (!isMuted) {
        officialFrameRef.current.contentWindow.postMessage(
          { type: 'cmd:volume', volume },
          window.location.origin
        );
      }
    }
  }, [isMuted, volume, useOfficialEngine]);

  useEffect(() => {
    if (useOfficialEngine && officialFrameRef.current?.contentWindow) {
      officialFrameRef.current.contentWindow.postMessage(
        { type: 'cmd:fit', fit: videoFitCover ? 'cover' : 'contain' },
        window.location.origin
      );
    }
  }, [videoFitCover, useOfficialEngine]);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  useEffect(() => {
    if (!useOfficialEngine) return;

    setStreamError(null);
    setIsBuffering(true);

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || !event.data || typeof event.data !== 'object') {
        return;
      }
      const msg = event.data as { type?: string; reason?: string };
      if (msg.type === 'player:ready') {
        setIsBuffering(false);
        officialFrameRef.current?.contentWindow?.postMessage(
          { type: 'cmd:fit', fit: videoFitCover ? 'cover' : 'contain' },
          window.location.origin
        );
      } else if (msg.type === 'player:playing') {
        setIsPlaying(true);
        setIsBuffering(false);
        setStreamError(null);
      } else if (msg.type === 'player:paused') {
        setIsPlaying(false);
      } else if (msg.type === 'player:buffering') {
        setIsBuffering(true);
      } else if (msg.type === 'player:engine-fallback') {
        setPlayerEngine('native');
      } else if (msg.type === 'player:disconnected') {
        tryFailoverOrError(msg.reason || 'انقطاع البث');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [useOfficialEngine, activeSource?.id, reloadNonce, videoFitCover, tryFailoverOrError]);

  const officialIframeSrc = useMemo(() => {
    if (!useOfficialEngine || !activeSource) return '';
    return buildOfficialWrapperSrc(activeSource, isMuted, volume, reloadNonce);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useOfficialEngine, activeSource?.id, reloadNonce]);

  useEffect(() => {
    const video = videoRef.current;
    const source = activeSourceRef.current;

    const cleanupEngines = async () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (shakaRef.current) {
        try {
          await shakaRef.current.destroy();
        } catch {
          // ignore
        }
        shakaRef.current = null;
      }
      if (video) {
        video.removeAttribute('src');
        video.load();
      }
    };

    if (!video || !source || source.format === 'iframe' || useOfficialEngine) {
      void cleanupEngines();
      if (!useOfficialEngine) {
        setIsBuffering(false);
        setStreamError(null);
      }
      return;
    }

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    let hasPlayed = false;

    setStreamError(null);
    setIsBuffering(true);
    setIsPlaying(false);
    setQualities([]);
    setSelectedQuality(-1);

    const clearWatchTimers = () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
    };

    const onVideoPlaying = () => {
      hasPlayed = true;
      clearWatchTimers();
    };

    const onVideoWaiting = () => {
      if (cancelled || video.paused) return;
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        if (cancelled || video.paused) return;
        if (hlsRef.current) {
          hlsRef.current.startLoad();
        }
        stallTimer = setTimeout(() => {
          if (!cancelled && !video.paused && video.readyState < 3) {
            tryFailoverOrError('توقف البث');
          }
        }, 10000);
      }, 9000);
    };

    video.addEventListener('playing', onVideoPlaying);
    video.addEventListener('waiting', onVideoWaiting);

    const startPlayback = async () => {
      await cleanupEngines();
      if (cancelled) return;

      const attemptPlay = () => {
        video.play().catch(() => {
          setIsBuffering(false);
        });
      };

      if (source.format === 'dash') {
        try {
          shaka.polyfill.installAll();
          if (!shaka.Player.isBrowserSupported()) {
            tryFailoverOrError('المتصفح لا يدعم DASH');
            return;
          }

          const player = new shaka.Player();
          await player.attach(video);
          if (cancelled) {
            await player.destroy();
            return;
          }
          shakaRef.current = player;

          if (source.clearKey) {
            player.configure({
              drm: {
                clearKeys: {
                  [source.clearKey.kidHex]: source.clearKey.keyHex,
                },
                preferredKeySystems: ['org.w3.clearkey'],
              },
            });
          }

          player.configure({
            streaming: {
              bufferingGoal: 25,
              rebufferingGoal: 4,
              retryParameters: {
                maxAttempts: 5,
                baseDelay: 1000,
                backoffFactor: 1.8,
              },
            },
          });

          const networking = player.getNetworkingEngine();
          if (networking) {
            networking.registerRequestFilter((_type, request) => {
              request.uris = request.uris.map((uri) => {
                if (uri.includes('/api/stream/proxy')) {
                  return uri;
                }
                let target = uri;
                const originPrefix = `${window.location.origin}/`;
                if (uri.startsWith(originPrefix)) {
                  let rel = uri.slice(originPrefix.length);
                  if (rel.startsWith('api/stream/')) {
                    rel = rel.slice('api/stream/'.length);
                  }
                  try {
                    target = new URL(rel, source.url).toString();
                  } catch {
                    target = uri;
                  }
                }
                return buildClientProxyUrl(target, source.headers, source.acceptSSL);
              });
            });
          }

          player.addEventListener('error', (event) => {
            if (cancelled) return;
            const detail = (event as unknown as { detail?: { code?: number } }).detail;
            tryFailoverOrError(`DASH ${detail?.code || ''}`.trim());
          });

          await player.load(source.proxiedUrl);
          if (!cancelled) {
            const tracks = player.getVariantTracks();
            const seenHeights = new Map<number, number>();
            tracks.forEach((tr) => {
              if (tr.height && !seenHeights.has(tr.height)) {
                seenHeights.set(tr.height, tr.id);
              }
            });
            setQualities(
              Array.from(seenHeights.entries())
                .sort((a, b) => b[0] - a[0])
                .map(([height, id]) => ({ id, label: `${height}p` }))
            );
            setIsBuffering(false);
            attemptPlay();
          }
        } catch (err) {
          if (!cancelled) {
            const code = (err as { code?: number } | null)?.code;
            tryFailoverOrError(code ? `DASH ${code}` : 'DASH');
          }
        }
        return;
      }

      if (source.format === 'hls') {
        if (Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            backBufferLength: 30,
            maxBufferLength: 45,
            maxMaxBufferLength: 90,
            maxBufferHole: 0.5,
            manifestLoadingTimeOut: 16000,
            manifestLoadingMaxRetry: 4,
            manifestLoadingRetryDelay: 1000,
            levelLoadingTimeOut: 16000,
            levelLoadingMaxRetry: 4,
            levelLoadingRetryDelay: 1000,
            fragLoadingTimeOut: 20000,
            fragLoadingMaxRetry: 6,
            fragLoadingRetryDelay: 1000,
            startFragPrefetch: true,
            capLevelToPlayerSize: true,
          });
          hlsRef.current = hls;

          let mediaRecoveryTries = 0;
          let networkRecoveryTries = 0;
          let triedDirectHttps = false;

          hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
            if (cancelled) return;
            const seenHeights = new Map<number, number>();
            (data.levels || []).forEach((lvl, idx) => {
              if (lvl.height && !seenHeights.has(lvl.height)) {
                seenHeights.set(lvl.height, idx);
              }
            });
            setQualities(
              Array.from(seenHeights.entries())
                .sort((a, b) => b[0] - a[0])
                .map(([height, id]) => ({ id, label: `${height}p` }))
            );
            setIsBuffering(false);
            attemptPlay();
          });

          hls.on(Hls.Events.FRAG_BUFFERED, () => {
            if (!cancelled) {
              networkRecoveryTries = 0;
              mediaRecoveryTries = 0;
              clearWatchTimers();
              setIsBuffering(false);
              setStreamError(null);
            }
          });

          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (cancelled || !data.fatal) return;

            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryTries < 3) {
              mediaRecoveryTries += 1;
              if (mediaRecoveryTries === 2) {
                hls.swapAudioCodec();
              }
              hls.recoverMediaError();
              return;
            }

            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              if (
                !hasPlayed &&
                !triedDirectHttps &&
                source.url.startsWith('https://')
              ) {
                triedDirectHttps = true;
                networkRecoveryTries = 0;
                hls.loadSource(source.url);
                return;
              }

              if (networkRecoveryTries < 3) {
                networkRecoveryTries += 1;
                const delay = networkRecoveryTries === 1 ? 1200 : networkRecoveryTries === 2 ? 2500 : 4500;
                setIsBuffering(true);
                retryTimer = setTimeout(() => {
                  if (!cancelled && hlsRef.current) {
                    hlsRef.current.startLoad();
                  }
                }, delay);
                return;
              }
            }

            tryFailoverOrError(data.details || 'انقطاع البث');
          });

          hls.loadSource(source.proxiedUrl);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = source.proxiedUrl;
          video.load();
          attemptPlay();
        } else {
          tryFailoverOrError('تنسيق غير مدعوم');
        }
        return;
      }

      video.src = source.proxiedUrl;
      video.load();
      attemptPlay();
    };

    void startPlayback();

    return () => {
      cancelled = true;
      clearWatchTimers();
      video.removeEventListener('playing', onVideoPlaying);
      video.removeEventListener('waiting', onVideoWaiting);
      void cleanupEngines();
    };
  }, [channel?.id, activeSource?.id, reloadNonce, useOfficialEngine, tryFailoverOrError]);

  const togglePlay = useCallback(() => {
    if (useOfficialEngine && officialFrameRef.current?.contentWindow) {
      officialFrameRef.current.contentWindow.postMessage(
        { type: isPlaying ? 'cmd:pause' : 'cmd:play' },
        window.location.origin
      );
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [useOfficialEngine, isPlaying]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => !prev);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = stageShellRef.current;
    const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!document.fullscreenElement) {
      if (el?.requestFullscreen) {
        el.requestFullscreen().catch(() => {
          video?.webkitEnterFullscreen?.();
        });
      } else {
        video?.webkitEnterFullscreen?.();
      }
    } else {
      document.exitFullscreen?.().catch(() => undefined);
    }
  }, []);

  const handleQualityChange = useCallback((qualityId: number) => {
    setSelectedQuality(qualityId);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = qualityId;
    } else if (shakaRef.current) {
      if (qualityId === -1) {
        shakaRef.current.configure({ abr: { enabled: true } });
      } else {
        const track = shakaRef.current.getVariantTracks().find((t) => t.id === qualityId);
        if (track) {
          shakaRef.current.configure({ abr: { enabled: false } });
          shakaRef.current.selectVariantTrack(track, true);
        }
      }
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        setReloadNonce((n) => n + 1);
      } else if (e.key === ' ' && target?.tagName !== 'BUTTON') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'PageUp' && onPrevChannel) {
        e.preventDefault();
        onPrevChannel();
      } else if (e.key === 'PageDown' && onNextChannel) {
        e.preventDefault();
        onNextChannel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleFullscreen, toggleMute, togglePlay, onPrevChannel, onNextChannel]);

  const isEmbedSource = activeSource?.format === 'iframe';

  return (
    <section
      ref={stageShellRef}
      id="broadcast-stage"
      className={`overflow-hidden bg-[#070A10] border-y sm:border border-white/10 ${
        isFullscreen ? 'flex h-screen w-screen flex-col' : 'sm:rounded-2xl'
      }`}
    >
      {/* Top Server & Action Bar (Matches DramaLive Source Player Header) */}
      <div className="flex items-center justify-between gap-2 bg-[#0B0F18] px-3 py-2 border-b border-white/8">
        {/* Right Side (RTL): Refresh + Servers Label + Numbered Server Pills */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            onClick={onRefreshStreams}
            disabled={!channel}
            aria-label="تحديث السيرفرات"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/8 text-slate-200 hover:bg-white/15 hover:text-white disabled:opacity-40"
          >
            <RefreshCw
              className={`h-4 w-4 ${loadingStreams ? 'animate-spin text-sky-400' : ''}`}
            />
          </button>

          <span className="hidden sm:inline shrink-0 text-xs font-bold text-slate-300">
            السيرفرات
          </span>

          <div className="flex items-center gap-1.5 overflow-x-auto py-0.5">
            {sources.length === 0 && channel ? (
              <span className="text-xs text-slate-500">
                {loadingStreams ? 'جارٍ جلب السيرفرات...' : 'السيرفر الرئيسي'}
              </span>
            ) : (
              sources.map((src, idx) => {
                const selected = idx === activeSourceIndex;
                const tag = getShortServerTag(src);
                return (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => onSelectSource(idx)}
                    className={`flex shrink-0 flex-col items-center justify-center rounded-full border px-3.5 py-1 leading-tight transition-colors min-w-[52px] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                      selected
                        ? 'border-white bg-white/18 text-white'
                        : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/12 hover:text-white'
                    }`}
                  >
                    <span className="font-mono-num text-[11px] font-bold">{idx + 1}</span>
                    <span className="text-[10px] font-semibold opacity-85">{tag}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Left Side (RTL): Channel Quick Controls + Screen Fit + Favorite + Fullscreen */}
        <div className="flex items-center gap-1.5 shrink-0">
          {channel && (
            <span className="hidden md:inline-block max-w-[180px] truncate px-2 text-xs font-bold text-slate-200">
              {channel.name}
            </span>
          )}

          {onPrevChannel && (
            <button
              type="button"
              onClick={onPrevChannel}
              disabled={!hasPrevChannel}
              aria-label="القناة السابقة"
              className="hidden sm:flex h-9 w-9 items-center justify-center rounded-xl bg-white/6 text-slate-200 hover:bg-white/15 disabled:opacity-30"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          )}

          {onNextChannel && (
            <button
              type="button"
              onClick={onNextChannel}
              disabled={!hasNextChannel}
              aria-label="القناة التالية"
              className="hidden sm:flex h-9 w-9 items-center justify-center rounded-xl bg-white/6 text-slate-200 hover:bg-white/15 disabled:opacity-30"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}

          {channel && (
            <button
              type="button"
              onClick={() => onToggleFavorite(channel.id)}
              aria-label={isFavorite ? 'إزالة من المفضلة' : 'إضافة للمفضلة'}
              className={`flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
                isFavorite
                  ? 'bg-sky-500/20 text-sky-400'
                  : 'bg-white/6 text-slate-300 hover:bg-white/15 hover:text-white'
              }`}
            >
              <Star className={`h-4 w-4 ${isFavorite ? 'fill-sky-400' : ''}`} />
            </button>
          )}

          <button
            type="button"
            onClick={() => setVideoFitCover((prev) => !prev)}
            aria-label={videoFitCover ? 'عرض قياسي' : 'ملء الإطار'}
            title={videoFitCover ? 'عرض قياسي' : 'ملء الإطار'}
            className={`flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
              videoFitCover
                ? 'bg-sky-500/20 text-sky-400'
                : 'bg-white/6 text-slate-200 hover:bg-white/15 hover:text-white'
            }`}
          >
            <Scaling className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'إنهاء ملء الشاشة' : 'ملء الشاشة'}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/6 text-slate-200 hover:bg-white/15 hover:text-white"
          >
            {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Edge-to-Edge Broadcast Viewport */}
      <div
        className={`relative w-full overflow-hidden bg-black ${
          isFullscreen ? 'flex-1 min-h-0' : 'aspect-video'
        }`}
      >
        {(!channel || isRadioOrAudio) && !backdropFailed && (
          <img
            src={BACKDROP_URL}
            alt=""
            onError={() => setBackdropFailed(true)}
            className="absolute inset-0 h-full w-full object-cover opacity-30"
          />
        )}

        <video
          ref={videoRef}
          playsInline
          autoPlay
          onClick={togglePlay}
          onPlay={() => {
            setIsPlaying(true);
            setIsBuffering(false);
          }}
          onPause={() => setIsPlaying(false)}
          onWaiting={() => setIsBuffering(true)}
          onCanPlay={() => setIsBuffering(false)}
          onError={() => {
            if (activeSource && activeSource.format !== 'hls' && activeSource.format !== 'dash') {
              tryFailoverOrError('تعذر تشغيل البث');
            }
          }}
          className={`relative z-10 h-full w-full cursor-pointer ${
            videoFitCover ? 'object-cover' : 'object-contain'
          } ${
            !channel || isEmbedSource || isRadioOrAudio || useOfficialEngine
              ? 'opacity-0 pointer-events-none'
              : 'opacity-100'
          }`}
        />

        {/* Integrated DramaLive Official Player */}
        {channel && useOfficialEngine && officialIframeSrc && (
          <iframe
            ref={officialFrameRef}
            key={`official_${activeSource?.id}_${reloadNonce}`}
            src={officialIframeSrc}
            title={channel.name}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            className="absolute inset-0 z-20 h-full w-full border-0 bg-black"
          />
        )}

        {/* Direct Web / YouTube Live Embed */}
        {channel && isEmbedSource && activeSource && (
          <iframe
            key={activeSource.id}
            src={activeSource.url}
            title={channel.name}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="no-referrer"
            className="relative z-20 h-full w-full border-0 bg-black"
          />
        )}

        {/* Radio Visual Stage */}
        {channel && isRadioOrAudio && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 text-center bg-gradient-to-t from-black/80 via-black/40 to-black/50">
            <div className="mb-3 flex h-20 w-20 items-center justify-center rounded-2xl bg-[#121826]/90 border border-white/10">
              {channel.logoUrl && !logoFailed ? (
                <img
                  src={channel.logoUrl}
                  alt={channel.name}
                  referrerPolicy="no-referrer"
                  onError={() => setLogoFailed(true)}
                  className="h-14 w-14 object-contain"
                />
              ) : (
                <Radio className="h-9 w-9 text-sky-400" />
              )}
            </div>
            <h2 className="font-display text-lg font-bold text-white sm:text-2xl">
              {channel.name}
            </h2>
            <p className="mt-1 text-xs sm:text-sm text-sky-300">
              {isPlaying ? 'البث الإذاعي يعمل الآن' : 'اضغط تشغيل للاستماع'}
            </p>
          </div>
        )}

        {/* Empty Standby */}
        {!channel && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 text-center bg-black/40">
            <Tv className="mb-3 h-10 w-10 text-sky-400" />
            <h2 className="font-display text-lg font-bold text-white sm:text-xl">
              اختر قناة للمشاهدة
            </h2>
          </div>
        )}

        {/* Simple Buffering Indicator */}
        {channel && (loadingStreams || (isBuffering && !useOfficialEngine)) && !isEmbedSource && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/40">
            <div className="flex items-center gap-2 rounded-xl bg-[#0B0F17]/90 px-4 py-2 text-xs font-semibold text-white">
              <RefreshCw className="h-4 w-4 animate-spin text-sky-400" />
              <span>جارٍ تحميل البث...</span>
            </div>
          </div>
        )}

        {/* Clean Friendly Alert */}
        {streamError && (
          <div className="absolute inset-x-3 top-3 z-30 flex items-center justify-between gap-3 rounded-xl bg-[#0B0F17]/95 border border-white/15 px-3.5 py-2.5 text-xs text-slate-100">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="h-4 w-4 shrink-0 text-sky-400" />
              <span className="truncate">{streamError}</span>
            </div>
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="shrink-0 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400"
            >
              إعادة المحاولة
            </button>
          </div>
        )}

        {/* Native Video Bottom Controls (DASH / Audio) */}
        {channel && !isEmbedSource && !useOfficialEngine && (
          <div className="absolute inset-x-0 bottom-0 z-30 flex items-center justify-between gap-2 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-3 pb-2.5 pt-8 sm:px-4">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? 'إيقاف' : 'تشغيل'}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500 text-slate-950 hover:bg-sky-400"
              >
                {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              </button>

              <span className="hidden sm:inline-flex items-center gap-1.5 px-2 text-xs font-bold text-white">
                <span className="h-2 w-2 rounded-full bg-red-500" />
                <span>LIVE</span>
              </span>

              <button
                type="button"
                onClick={toggleMute}
                aria-label={isMuted ? 'إلغاء الكتم' : 'كتم'}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-white hover:bg-white/20"
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>

              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => {
                  const v = Number.parseFloat(e.target.value);
                  setVolume(v);
                  setIsMuted(v === 0);
                }}
                aria-label="الصوت"
                className="hidden w-20 accent-sky-400 sm:block"
              />
            </div>

            <div className="flex items-center gap-1.5">
              {qualities.length > 1 && (
                <label className="flex h-10 items-center gap-1.5 rounded-xl bg-white/10 px-2.5 text-xs text-white">
                  <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <select
                    value={selectedQuality}
                    onChange={(e) => handleQualityChange(Number.parseInt(e.target.value, 10))}
                    aria-label="الجودة"
                    className="cursor-pointer bg-transparent text-xs font-mono-num text-white focus:outline-none"
                  >
                    <option value={-1} className="bg-[#121826] text-white">
                      تلقائي
                    </option>
                    {qualities.map((q) => (
                      <option key={q.id} value={q.id} className="bg-[#121826] text-white">
                        {q.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'إنهاء ملء الشاشة' : 'ملء الشاشة'}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-white hover:bg-white/20"
              >
                {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Horizontal Quick-Channel Switch Dock (Matches DramaLive Source Dock Below Player) */}
      {dockChannels.length > 0 && onSelectChannel && (
        <div className="border-t border-white/8 bg-[#090D14] px-2.5 py-2.5">
          <div className="flex items-stretch gap-2 overflow-x-auto pb-0.5">
            {dockChannels.slice(0, 40).map((ch) => {
              const selected = channel?.id === ch.id;
              return (
                <button
                  key={`dock_${ch.topicId}_${ch.id}`}
                  ref={selected ? activeDockCardRef : null}
                  type="button"
                  onClick={() => onSelectChannel(ch)}
                  className={`flex w-28 sm:w-32 shrink-0 flex-col overflow-hidden rounded-xl border transition-colors text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                    selected
                      ? 'border-sky-400 bg-sky-500 text-slate-950'
                      : 'border-white/10 bg-[#101622] text-slate-200 hover:border-white/25 hover:bg-[#161E2E]'
                  }`}
                >
                  <div
                    className={`flex h-14 w-full items-center justify-center p-2 ${
                      selected ? 'bg-black/15' : 'bg-[#080B10]'
                    }`}
                  >
                    {ch.logoUrl ? (
                      <img
                        src={ch.logoUrl}
                        alt={ch.name}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="max-h-10 max-w-[78%] object-contain"
                      />
                    ) : ch.type === 'radio' ? (
                      <Radio className="h-6 w-6 opacity-75" />
                    ) : (
                      <Tv className="h-6 w-6 opacity-75" />
                    )}
                  </div>
                  <div className="px-2 py-1.5">
                    <span
                      className={`block truncate text-[11px] font-bold ${
                        selected ? 'text-slate-950' : 'text-slate-200'
                      }`}
                    >
                      {ch.name}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
