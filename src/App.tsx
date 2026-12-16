import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Radio, RefreshCw, Search, Star, Trophy, Tv, X } from 'lucide-react';
import { CategorySidebar } from './components/CategorySidebar';
import { ChannelCard } from './components/ChannelCard';
import { VideoStage } from './components/VideoStage';
import type {
  BroadcastChannel,
  BroadcastKind,
  BroadcastTopic,
  ChannelStreamsPayload,
  StreamSource,
} from './types/broadcast';

const DEFAULT_FG_CODE = '232425';
const STORAGE_FAVS_KEY = 'dramalive_favorites_v1';

type ViewMode = 'browse' | 'favorites';

function readStoredChannels(key: string): BroadcastChannel[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BroadcastChannel[]) : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [kind, setKind] = useState<BroadcastKind>('tv');
  const [viewMode, setViewMode] = useState<ViewMode>('browse');

  const [topics, setTopics] = useState<BroadcastTopic[]>([]);
  const [activeTopicId, setActiveTopicId] = useState<string>('hot_now');
  const [channels, setChannels] = useState<BroadcastChannel[]>([]);
  const [loadingTopics, setLoadingTopics] = useState<boolean>(true);
  const [loadingChannels, setLoadingChannels] = useState<boolean>(true);

  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchResults, setSearchResults] = useState<BroadcastChannel[] | null>(null);
  const [searching, setSearching] = useState<boolean>(false);

  const [activeChannel, setActiveChannel] = useState<BroadcastChannel | null>(null);
  const [activeSources, setActiveSources] = useState<StreamSource[]>([]);
  const [activeSourceIndex, setActiveSourceIndex] = useState<number>(0);
  const [loadingStreams, setLoadingStreams] = useState<boolean>(false);

  const [favorites, setFavorites] = useState<BroadcastChannel[]>(() =>
    readStoredChannels(STORAGE_FAVS_KEY)
  );

  const [syncingAll, setSyncingAll] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activeChannelRef = useRef<BroadcastChannel | null>(null);
  activeChannelRef.current = activeChannel;
  const searchInputRef = useRef<HTMLInputElement>(null);

  const favoriteIds = useMemo(
    () => new Set(favorites.map((c) => c.id)),
    [favorites]
  );

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_FAVS_KEY, JSON.stringify(favorites));
    } catch {
      // ignore storage errors
    }
  }, [favorites]);

  const selectChannel = useCallback(
    async (channel: BroadcastChannel, forceRefresh = false) => {
      setActiveChannel(channel);
      setActiveSources(channel.sources);
      setActiveSourceIndex(0);
      setLoadingStreams(true);

      if (window.innerWidth < 1024) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }

      try {
        const params = new URLSearchParams({
          type: channel.type,
          fgCode: DEFAULT_FG_CODE,
          lang: 'ar',
        });
        if (forceRefresh) {
          params.set('refresh', '1');
        }
        const res = await fetch(
          `/api/channel/${encodeURIComponent(channel.id)}/streams?${params.toString()}`
        );
        if (res.ok) {
          const payload = (await res.json()) as ChannelStreamsPayload;
          if (activeChannelRef.current?.id === channel.id) {
            if (payload.sources.length > 0) {
              setActiveSources(payload.sources);
              setActiveSourceIndex(0);
            }
            setActiveChannel((prev) =>
              prev && prev.id === channel.id
                ? { ...prev, ...payload.channel, sources: payload.sources }
                : prev
            );
          }
        }
      } catch {
        // Keep inline sources
      } finally {
        if (activeChannelRef.current?.id === channel.id) {
          setLoadingStreams(false);
        }
      }
    },
    []
  );

  const loadTopics = useCallback(
    async (targetKind: BroadcastKind, forceRefresh = false): Promise<BroadcastTopic[]> => {
      setLoadingTopics(true);
      try {
        const params = new URLSearchParams({
          type: targetKind,
          fgCode: DEFAULT_FG_CODE,
          lang: 'ar',
        });
        if (forceRefresh) {
          params.set('refresh', '1');
        }
        const res = await fetch(`/api/topics?${params.toString()}`);
        if (!res.ok) {
          throw new Error('تعذر جلب باقات القنوات');
        }
        const data = (await res.json()) as { topics: BroadcastTopic[] };
        const list = data.topics || [];
        setTopics(list);
        setErrorMessage(null);
        return list;
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'تعذر الاتصال بخدمة البث'
        );
        return [];
      } finally {
        setLoadingTopics(false);
      }
    },
    []
  );

  const loadChannelsForTopic = useCallback(
    async (
      topicId: string,
      targetKind: BroadcastKind,
      forceRefresh = false,
      autoPickFirst = false
    ) => {
      if (!topicId) return;
      setLoadingChannels(true);
      try {
        const params = new URLSearchParams({
          topic: topicId,
          type: targetKind,
          fgCode: DEFAULT_FG_CODE,
          lang: 'ar',
        });
        if (forceRefresh) {
          params.set('refresh', '1');
        }
        const res = await fetch(`/api/channels?${params.toString()}`);
        if (!res.ok) {
          throw new Error('تعذر جلب القنوات');
        }
        const data = (await res.json()) as { channels: BroadcastChannel[] };
        const list = data.channels || [];
        setChannels(list);
        setErrorMessage(null);

        if (autoPickFirst && !activeChannelRef.current && list.length > 0) {
          void selectChannel(list[0], false);
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'تعذر تحميل القنوات');
      } finally {
        setLoadingChannels(false);
      }
    },
    [selectChannel]
  );

  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      const loadedTopics = await loadTopics(kind, false);
      if (!active) return;
      const defaultTopic =
        kind === 'tv'
          ? loadedTopics.find((t) => t.id === 'hot_now')?.id || loadedTopics[0]?.id || 'hot_now'
          : loadedTopics[0]?.id || '';

      if (defaultTopic) {
        setActiveTopicId(defaultTopic);
        await loadChannelsForTopic(defaultTopic, kind, false, true);
      }
    };
    void bootstrap();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  useEffect(() => {
    const interval = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (viewMode === 'browse' && activeTopicId && !searchResults) {
        void loadChannelsForTopic(activeTopicId, kind, true, false);
      }
    }, 60_000);

    return () => clearInterval(interval);
  }, [activeTopicId, kind, viewMode, searchResults, loadChannelsForTopic]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults(null);
      setSearching(false);
      return;
    }

    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(
          `/api/search?q=${encodeURIComponent(q)}&fgCode=${DEFAULT_FG_CODE}&lang=ar`
        );
        if (res.ok) {
          const data = (await res.json()) as { channels: BroadcastChannel[] };
          setSearchResults(data.channels || []);
        }
      } catch {
        const lower = q.toLowerCase();
        setSearchResults(channels.filter((c) => c.name.toLowerCase().includes(lower)));
      } finally {
        setSearching(false);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [searchQuery, channels]);

  const handleSelectTopic = (topicId: string) => {
    setViewMode('browse');
    setSearchQuery('');
    setSearchResults(null);
    setActiveTopicId(topicId);
    void loadChannelsForTopic(topicId, kind, false, false);
  };

  const handleJumpToSports = async () => {
    setViewMode('browse');
    setSearchQuery('');
    setSearchResults(null);
    if (kind !== 'tv') {
      setKind('tv');
      return;
    }
    const sportsTopic =
      topics.find((t) => t.id === 'live_matches') ||
      topics.find((t) => t.id === 'arabic_sport') ||
      topics.find((t) => t.name.includes('رياض'));
    if (sportsTopic) {
      setActiveTopicId(sportsTopic.id);
      await loadChannelsForTopic(sportsTopic.id, 'tv', true, false);
    }
  };

  const handleForceSync = async () => {
    setSyncingAll(true);
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fgCode: DEFAULT_FG_CODE, force: true, lang: 'ar' }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          tvTopics: BroadcastTopic[];
          radioTopics: BroadcastTopic[];
        };
        setTopics(kind === 'tv' ? data.tvTopics : data.radioTopics);
        if (activeTopicId) {
          await loadChannelsForTopic(activeTopicId, kind, true, false);
        }
        if (activeChannelRef.current) {
          await selectChannel(activeChannelRef.current, true);
        }
      }
    } catch {
      setErrorMessage('تعذر تحديث القنوات حالياً.');
    } finally {
      setSyncingAll(false);
    }
  };

  const handleToggleFavorite = (channelId: string) => {
    setFavorites((prev) => {
      const exists = prev.some((c) => c.id === channelId);
      if (exists) {
        return prev.filter((c) => c.id !== channelId);
      }
      const found =
        channels.find((c) => c.id === channelId) ||
        searchResults?.find((c) => c.id === channelId) ||
        (activeChannel?.id === channelId ? activeChannel : undefined);
      if (!found) return prev;
      return [found, ...prev];
    });
  };

  const displayedChannels = useMemo(() => {
    if (searchResults !== null) return searchResults;
    if (viewMode === 'favorites') return favorites;
    return channels;
  }, [searchResults, viewMode, favorites, channels]);

  const activeChannelIndex = useMemo(() => {
    if (!activeChannel) return -1;
    return displayedChannels.findIndex((c) => c.id === activeChannel.id);
  }, [activeChannel, displayedChannels]);

  const hasPrevChannel = activeChannelIndex > 0;
  const hasNextChannel =
    activeChannelIndex >= 0 && activeChannelIndex < displayedChannels.length - 1;

  const handlePrevChannel = useCallback(() => {
    if (activeChannelIndex > 0) {
      void selectChannel(displayedChannels[activeChannelIndex - 1], false);
    }
  }, [activeChannelIndex, displayedChannels, selectChannel]);

  const handleNextChannel = useCallback(() => {
    if (activeChannelIndex >= 0 && activeChannelIndex < displayedChannels.length - 1) {
      void selectChannel(displayedChannels[activeChannelIndex + 1], false);
    }
  }, [activeChannelIndex, displayedChannels, selectChannel]);

  const activeTopicName = useMemo(() => {
    if (searchResults !== null) return `نتائج البحث: ${searchQuery}`;
    if (viewMode === 'favorites') return 'المفضلة';
    return topics.find((t) => t.id === activeTopicId)?.name || 'القنوات';
  }, [searchResults, searchQuery, viewMode, topics, activeTopicId]);

  const isSportsActive =
    kind === 'tv' &&
    viewMode === 'browse' &&
    (activeTopicId === 'live_matches' || activeTopicId === 'arabic_sport');

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex flex-col pb-20 md:pb-0">
      {/* Ultra-Simple 3-Zone Header */}
      <header className="sticky top-0 z-40 border-b border-white/6 bg-[#0B0F17]/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-4 px-4 sm:px-6 lg:gap-8">
          {/* Zone 1: Wordmark */}
          <button
            type="button"
            onClick={() => {
              setKind('tv');
              setViewMode('browse');
              setSearchQuery('');
              setSearchResults(null);
            }}
            className="whitespace-nowrap shrink-0 font-display text-lg font-extrabold tracking-tight text-white hover:text-sky-400 transition-colors"
          >
            DramaLive
          </button>

          {/* Zone 2: Simple Single-Line Nav Links */}
          <nav
            aria-label="الأقسام"
            className="hidden md:flex items-center gap-6"
          >
            <button
              type="button"
              onClick={() => {
                setViewMode('browse');
                setSearchQuery('');
                setSearchResults(null);
                setKind('tv');
              }}
              className={`whitespace-nowrap shrink-0 py-1 text-sm font-semibold transition-colors ${
                kind === 'tv' && viewMode === 'browse' && !isSportsActive && !searchResults
                  ? 'text-sky-400'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              التلفزيون
            </button>

            <button
              type="button"
              onClick={() => void handleJumpToSports()}
              className={`whitespace-nowrap shrink-0 py-1 text-sm font-semibold transition-colors ${
                isSportsActive ? 'text-sky-400' : 'text-slate-300 hover:text-white'
              }`}
            >
              الرياضة
            </button>

            <button
              type="button"
              onClick={() => {
                setViewMode('browse');
                setSearchQuery('');
                setSearchResults(null);
                setKind('radio');
              }}
              className={`whitespace-nowrap shrink-0 py-1 text-sm font-semibold transition-colors ${
                kind === 'radio' && viewMode === 'browse'
                  ? 'text-sky-400'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              الإذاعة
            </button>

            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSearchResults(null);
                setViewMode('favorites');
              }}
              className={`whitespace-nowrap shrink-0 py-1 text-sm font-semibold transition-colors ${
                viewMode === 'favorites' ? 'text-sky-400' : 'text-slate-300 hover:text-white'
              }`}
            >
              المفضلة
            </button>
          </nav>

          {/* Zone 3: Search + Primary Sync Action */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              aria-label="بحث"
              onClick={() => {
                setSearchOpen((prev) => {
                  const next = !prev;
                  if (next) {
                    setTimeout(() => searchInputRef.current?.focus(), 40);
                  }
                  return next;
                });
              }}
              className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
                searchOpen || searchQuery
                  ? 'bg-sky-500/20 text-sky-400'
                  : 'bg-[#121826] text-slate-300 hover:text-white'
              }`}
            >
              <Search className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => void handleForceSync()}
              disabled={syncingAll}
              className="flex h-10 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-sky-500 px-3.5 text-xs sm:text-sm font-bold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${syncingAll ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
          </div>
        </div>

        {(searchOpen || searchQuery) && (
          <div className="border-t border-white/6 bg-[#0E1420] px-4 py-2.5 sm:px-6">
            <div className="mx-auto relative max-w-[1440px]">
              <Search className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="اكتب اسم القناة..."
                className="w-full rounded-xl bg-[#0B0F17] py-2.5 pr-10 pl-10 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-sky-400"
              />
              <button
                type="button"
                aria-label="إغلاق البحث"
                onClick={() => {
                  setSearchQuery('');
                  setSearchResults(null);
                  setSearchOpen(false);
                }}
                className="absolute left-3 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-5 sm:px-6 sm:py-5">
        {errorMessage && (
          <div className="mx-4 sm:mx-0 mt-3 sm:mt-0 flex items-center justify-between gap-3 rounded-xl bg-[#121826] border border-white/10 px-4 py-2.5 text-xs text-slate-200">
            <span>{errorMessage}</span>
            <button
              type="button"
              onClick={() => void handleForceSync()}
              className="shrink-0 rounded-lg bg-sky-500 px-3 py-1 font-bold text-slate-950"
            >
              إعادة المحاولة
            </button>
          </div>
        )}

        <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
          {/* Desktop Category Column */}
          <div className="hidden lg:block">
            <CategorySidebar
              kind={kind}
              topics={topics}
              activeTopicId={activeTopicId}
              loading={loadingTopics}
              onSelectTopic={handleSelectTopic}
            />
          </div>

          <div className="min-w-0 flex-1 space-y-5">
            {/* Clean Player Stage */}
            <VideoStage
              channel={activeChannel}
              sources={activeSources}
              activeSourceIndex={activeSourceIndex}
              loadingStreams={loadingStreams}
              isFavorite={activeChannel ? favoriteIds.has(activeChannel.id) : false}
              dockChannels={displayedChannels}
              hasPrevChannel={hasPrevChannel}
              hasNextChannel={hasNextChannel}
              onPrevChannel={handlePrevChannel}
              onNextChannel={handleNextChannel}
              onSelectChannel={(selected) => void selectChannel(selected, false)}
              onSelectSource={(idx) => setActiveSourceIndex(idx)}
              onRefreshStreams={() => {
                if (activeChannel) {
                  void selectChannel(activeChannel, true);
                }
              }}
              onToggleFavorite={handleToggleFavorite}
            />

            {/* Mobile & Tablet Category Bar */}
            <div className="px-4 sm:px-0 lg:hidden">
              <CategorySidebar
                kind={kind}
                topics={topics}
                activeTopicId={activeTopicId}
                loading={loadingTopics}
                onSelectTopic={handleSelectTopic}
              />
            </div>

            {/* Clean Channels Grid */}
            <section className="px-4 sm:px-0 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm sm:text-base font-bold text-white">
                  {activeTopicName}
                </h2>
                <span className="text-xs text-slate-400 font-mono-num">
                  {searching ? 'جارٍ البحث...' : `${displayedChannels.length} قناة`}
                </span>
              </div>

              {(loadingChannels && searchResults === null && viewMode === 'browse') || searching ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
                  {Array.from({ length: 10 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="h-36 animate-pulse rounded-2xl bg-[#121826]"
                    />
                  ))}
                </div>
              ) : displayedChannels.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-2xl bg-[#121826] py-12 px-4 text-center">
                  <Tv className="mb-2 h-7 w-7 text-slate-600" />
                  <p className="text-sm font-semibold text-slate-200">
                    {viewMode === 'favorites' ? 'لا توجد قنوات مفضلة' : 'لا توجد قنوات متاحة'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
                  {displayedChannels.map((ch) => (
                    <ChannelCard
                      key={`${ch.topicId}_${ch.id}`}
                      channel={ch}
                      isActive={activeChannel?.id === ch.id}
                      isFavorite={favoriteIds.has(ch.id)}
                      onSelect={(selected) => void selectChannel(selected, false)}
                      onToggleFavorite={handleToggleFavorite}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      </main>

      {/* Simple Mobile Bottom Bar (4 Clean Tabs) */}
      <nav
        aria-label="التنقل السفلي"
        className="fixed bottom-0 inset-x-0 z-40 grid grid-cols-4 border-t border-white/8 bg-[#0B0F17]/95 backdrop-blur-md md:hidden pb-[env(safe-area-inset-bottom)]"
      >
        <button
          type="button"
          onClick={() => {
            setViewMode('browse');
            setSearchQuery('');
            setSearchResults(null);
            setKind('tv');
          }}
          className={`flex flex-col items-center justify-center gap-1 min-h-[54px] text-[11px] font-semibold ${
            kind === 'tv' && viewMode === 'browse' && !isSportsActive
              ? 'text-sky-400'
              : 'text-slate-400'
          }`}
        >
          <Tv className="h-5 w-5" />
          <span>التلفزيون</span>
        </button>

        <button
          type="button"
          onClick={() => void handleJumpToSports()}
          className={`flex flex-col items-center justify-center gap-1 min-h-[54px] text-[11px] font-semibold ${
            isSportsActive ? 'text-sky-400' : 'text-slate-400'
          }`}
        >
          <Trophy className="h-5 w-5" />
          <span>الرياضة</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setViewMode('browse');
            setSearchQuery('');
            setSearchResults(null);
            setKind('radio');
          }}
          className={`flex flex-col items-center justify-center gap-1 min-h-[54px] text-[11px] font-semibold ${
            kind === 'radio' && viewMode === 'browse' ? 'text-sky-400' : 'text-slate-400'
          }`}
        >
          <Radio className="h-5 w-5" />
          <span>الإذاعة</span>
        </button>

        <button
          type="button"
          onClick={() => setViewMode('favorites')}
          className={`flex flex-col items-center justify-center gap-1 min-h-[54px] text-[11px] font-semibold ${
            viewMode === 'favorites' ? 'text-sky-400' : 'text-slate-400'
          }`}
        >
          <Star className="h-5 w-5" />
          <span>المفضلة</span>
        </button>
      </nav>
    </div>
  );
}
