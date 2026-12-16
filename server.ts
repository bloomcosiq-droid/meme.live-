import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { dramaLiveService, DEFAULT_FG } from './server/dramaliveService.ts';
import { handleLogoProxy, handleStreamProxy } from './server/proxy.ts';
import type { BroadcastKind } from './src/types/broadcast.ts';

const PORT = 3000;
const isProduction = process.env.NODE_ENV === 'production';

function parseKind(value: unknown): BroadcastKind {
  return value === 'radio' ? 'radio' : 'tv';
}

function parseLang(value: unknown): 'ar' | 'en' {
  return value === 'en' ? 'en' : 'ar';
}

function parseFgCode(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_FG;
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return cleaned || DEFAULT_FG;
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(express.json({ limit: '256kb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, fgCode: DEFAULT_FG, termsBypassed: true });
  });

  app.get('/api/status', async (req, res) => {
    try {
      const fgCode = parseFgCode(req.query.fgCode);
      const status = await dramaLiveService.getStatus(fgCode);
      res.json(status);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر الاتصال بخدمة التحديث المباشر',
      });
    }
  });

  app.post('/api/sync', async (req, res) => {
    try {
      const body = (req.body || {}) as { fgCode?: string; force?: boolean; lang?: string };
      const fgCode = parseFgCode(body.fgCode);
      const lang = parseLang(body.lang);
      const force = Boolean(body.force);

      if (force) {
        dramaLiveService.clearCaches();
      }
      await dramaLiveService.ensureSettings(force);
      await dramaLiveService.ensureActivated(fgCode);
      const [tvTopics, radioTopics, status] = await Promise.all([
        dramaLiveService.getTopics('tv', fgCode, lang, force),
        dramaLiveService.getTopics('radio', fgCode, lang, force),
        dramaLiveService.getStatus(fgCode),
      ]);

      res.json({ status, tvTopics, radioTopics });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'فشل مزامنة القنوات المباشرة',
      });
    }
  });

  app.get('/api/topics', async (req, res) => {
    try {
      const type = parseKind(req.query.type);
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';

      const topics = await dramaLiveService.getTopics(type, fgCode, lang, refresh);
      res.json({ topics, fgCode, type, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب باقات القنوات',
      });
    }
  });

  app.get('/api/channels', async (req, res) => {
    try {
      const topic = typeof req.query.topic === 'string' ? req.query.topic.trim() : 'hot_now';
      if (!topic || topic.length > 100) {
        res.status(400).json({ error: 'معرف الباقة غير صالح' });
        return;
      }
      const type = parseKind(req.query.type);
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';

      const channels = await dramaLiveService.getChannelsByTopic(topic, type, fgCode, lang, refresh);
      res.json({ channels, topic, type, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب القنوات المباشرة',
      });
    }
  });

  app.get('/api/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!q) {
        res.json({ channels: [] });
        return;
      }
      if (q.length > 80) {
        res.status(400).json({ error: 'عبارة البحث طويلة جداً' });
        return;
      }
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const channels = await dramaLiveService.searchChannels(q, fgCode, lang);
      res.json({ channels, query: q, updatedAt: new Date().toISOString() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'فشل البحث في القنوات',
      });
    }
  });

  app.get('/api/channel/:id/streams', async (req, res) => {
    try {
      const channelId = String(req.params.id || '').trim();
      if (!channelId || channelId.length > 120) {
        res.status(400).json({ error: 'معرف القناة غير صالح' });
        return;
      }
      const type = parseKind(req.query.type);
      const fgCode = parseFgCode(req.query.fgCode);
      const lang = parseLang(req.query.lang);
      const refresh = req.query.refresh === '1';

      const payload = await dramaLiveService.getChannelStreams(channelId, type, fgCode, lang, refresh);
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'تعذر جلب سيرفرات القناة',
      });
    }
  });

  app.get('/api/stream/proxy', handleStreamProxy);
  app.get('/api/logo', handleLogoProxy);

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DramaLive TV server listening on http://0.0.0.0:${PORT}`);

    const runBackgroundSync = async (force = false) => {
      try {
        await dramaLiveService.ensureActivated(DEFAULT_FG);
        await Promise.all([
          dramaLiveService.getTopics('tv', DEFAULT_FG, 'ar', force),
          dramaLiveService.getTopics('radio', DEFAULT_FG, 'ar', force),
          dramaLiveService.getChannelsByTopic('hot_now', 'tv', DEFAULT_FG, 'ar', force),
        ]);
      } catch {
        // Retry automatically on next sync cycle
      }
    };

    void runBackgroundSync(false);
    setInterval(() => {
      void runBackgroundSync(true);
    }, 60_000);
  });
}

void createApp();
