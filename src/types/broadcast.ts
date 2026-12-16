export type BroadcastKind = 'tv' | 'radio';

export interface BroadcastTopic {
  id: string;
  name: string;
  iconUrl: string;
}

export interface StreamClearKey {
  kidHex: string;
  keyHex: string;
}

export interface StreamSource {
  id: string;
  label: string;
  tag?: string;
  format: 'hls' | 'dash' | 'audio' | 'iframe' | 'direct';
  url: string;
  proxiedUrl: string;
  headers: Record<string, string>;
  acceptSSL: boolean;
  clearKey?: StreamClearKey;
  isPrimary?: boolean;
  status?: 'verified' | 'embed' | 'backup';
  officialPlayerUrl?: string;
}

export interface BroadcastChannel {
  id: string;
  name: string;
  topicId: string;
  type: BroadcastKind;
  logoUrl: string;
  rawUrl: string;
  agent: string;
  backupRaw: string;
  sources: StreamSource[];
}

export interface ChannelStreamsPayload {
  channel: BroadcastChannel;
  sources: StreamSource[];
  updatedAt: string;
}

export interface SyncStatus {
  fgCode: string;
  activated: boolean;
  termsBypassed: boolean;
  liveServerUrl: string;
  tvTopicsCount: number;
  radioTopicsCount: number;
  lastSyncedAt: string;
  syncIntervalSeconds: number;
  settingsAgeSeconds: number;
}
