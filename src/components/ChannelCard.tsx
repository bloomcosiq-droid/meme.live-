import { useState } from 'react';
import { Radio, Star, Tv } from 'lucide-react';
import type { BroadcastChannel } from '../types/broadcast';

interface ChannelCardProps {
  channel: BroadcastChannel;
  isActive: boolean;
  isFavorite: boolean;
  onSelect: (channel: BroadcastChannel) => void;
  onToggleFavorite: (channelId: string) => void;
}

export function ChannelCard({
  channel,
  isActive,
  isFavorite,
  onSelect,
  onToggleFavorite,
}: ChannelCardProps) {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div
      className={`group relative flex flex-col overflow-hidden rounded-2xl transition-colors ${
        isActive
          ? 'bg-[#172133] ring-2 ring-sky-400'
          : 'bg-[#121826] hover:bg-[#161E2E]'
      }`}
    >
      <button
        type="button"
        aria-label={isFavorite ? 'إزالة من المفضلة' : 'إضافة للمفضلة'}
        onClick={(e) => {
          e.stopPropagation();
          onToggleFavorite(channel.id);
        }}
        className={`absolute top-2 left-2 z-10 flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
          isFavorite
            ? 'text-sky-400 bg-black/30'
            : 'text-slate-500 opacity-75 hover:text-white group-hover:opacity-100'
        }`}
      >
        <Star className={`h-4 w-4 ${isFavorite ? 'fill-sky-400' : ''}`} />
      </button>

      <button
        type="button"
        onClick={() => onSelect(channel)}
        className="flex flex-1 flex-col text-right focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 rounded-2xl"
      >
        <div className="flex h-24 w-full items-center justify-center bg-[#0D121C] p-4">
          {channel.logoUrl && !imgFailed ? (
            <img
              src={channel.logoUrl}
              alt={channel.name}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="max-h-14 max-w-[72%] object-contain"
            />
          ) : channel.type === 'radio' ? (
            <Radio className="h-8 w-8 text-sky-400/80" />
          ) : (
            <Tv className="h-8 w-8 text-slate-600" />
          )}
        </div>

        <div className="px-3 py-2.5">
          <h3
            className={`line-clamp-1 text-xs sm:text-sm font-semibold ${
              isActive ? 'text-sky-400' : 'text-slate-100'
            }`}
          >
            {channel.name}
          </h3>
        </div>
      </button>
    </div>
  );
}
