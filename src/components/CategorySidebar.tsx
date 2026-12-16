import { useMemo, useState } from 'react';
import { FolderOpen, Search } from 'lucide-react';
import type { BroadcastKind, BroadcastTopic } from '../types/broadcast';

interface CategorySidebarProps {
  kind: BroadcastKind;
  topics: BroadcastTopic[];
  activeTopicId: string;
  loading: boolean;
  onSelectTopic: (topicId: string) => void;
}

export function CategorySidebar({
  kind,
  topics,
  activeTopicId,
  loading,
  onSelectTopic,
}: CategorySidebarProps) {
  const [filterText, setFilterText] = useState('');

  const filteredTopics = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return topics;
    return topics.filter((t) => t.name.toLowerCase().includes(q) || t.id.toLowerCase().includes(q));
  }, [topics, filterText]);

  return (
    <>
      {/* Mobile & Tablet Horizontal Category Rail */}
      <div className="lg:hidden">
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {loading && topics.length === 0
            ? Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-10 w-24 shrink-0 animate-pulse rounded-xl bg-white/5"
                />
              ))
            : filteredTopics.slice(0, 80).map((topic) => {
                const selected = topic.id === activeTopicId;
                return (
                  <button
                    key={topic.id}
                    type="button"
                    onClick={() => onSelectTopic(topic.id)}
                    className={`shrink-0 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-semibold min-h-[42px] transition-colors ${
                      selected
                        ? 'bg-sky-500 text-slate-950'
                        : 'bg-[#121826] text-slate-300 hover:bg-[#172033] hover:text-white'
                    }`}
                  >
                    {topic.name}
                  </button>
                );
              })}
        </div>
      </div>

      {/* Desktop & Smart TV Clean Sidebar */}
      <aside className="hidden lg:flex lg:w-60 xl:w-64 lg:shrink-0 lg:flex-col rounded-2xl bg-[#121826] overflow-hidden max-h-[calc(100vh-5.5rem)] sticky top-20">
        <div className="p-3 border-b border-white/6">
          <div className="relative">
            <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={kind === 'tv' ? 'تصفية الباقات...' : 'تصفية الإذاعات...'}
              className="w-full rounded-xl bg-[#0B0F17] py-2 pr-8 pl-3 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-sky-400"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {loading && topics.length === 0 ? (
            <div className="space-y-1.5 p-1">
              {Array.from({ length: 10 }).map((_, idx) => (
                <div key={idx} className="h-9 animate-pulse rounded-xl bg-white/5" />
              ))}
            </div>
          ) : filteredTopics.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center text-xs text-slate-500">
              <FolderOpen className="mb-2 h-5 w-5 text-slate-600" />
              <span>لا توجد باقات</span>
            </div>
          ) : (
            filteredTopics.map((topic) => {
              const selected = topic.id === activeTopicId;
              return (
                <button
                  key={topic.id}
                  type="button"
                  onClick={() => onSelectTopic(topic.id)}
                  className={`flex w-full items-center rounded-xl px-3.5 py-2.5 text-right text-xs font-semibold transition-colors ${
                    selected
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-300 hover:bg-white/6 hover:text-white'
                  }`}
                >
                  <span className="truncate">{topic.name}</span>
                </button>
              );
            })
          )}
        </div>
      </aside>
    </>
  );
}
