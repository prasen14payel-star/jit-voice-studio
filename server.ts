import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import {
  handleFormatRequest,
  handleOcrRequest,
  handleScriptRequest,
  handleTtsFallbackRequest,
  handleTtsRequest,
} from './api/_lib/geminiStudio';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, hasKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  app.post('/api/ocr', async (req, res) => {
    const result = await handleOcrRequest(req.body);
    return res.status(result.status).json(result.json);
  });

  app.post('/api/format', async (req, res) => {
    const result = await handleFormatRequest(req.body);
    return res.status(result.status).json(result.json);
  });

  app.post('/api/script', async (req, res) => {
    const result = await handleScriptRequest(req.body);
    return res.status(result.status).json(result.json);
  });

  app.post('/api/tts', async (req, res) => {
    const result = await handleTtsRequest(req.body);
    return res.status(result.status).json(result.json);
  });

  app.get('/api/tts-fallback', async (req, res) => {
    const result = await handleTtsFallbackRequest({
      lang: req.query.lang,
      text: req.query.text,
    });
    if (result.status !== 200 || !result.buffer) {
      return res.status(result.status).json(result.json || { error: 'Fallback TTS failed.' });
    }
    res.setHeader('Content-Type', result.contentType || 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.status(200).send(result.buffer);
  });

  app.post('/api/tts-fallback', async (req, res) => {
    const result = await handleTtsFallbackRequest({
      lang: req.body?.lang,
      text: req.body?.text,
    });
    if (result.status !== 200 || !result.buffer) {
      return res.status(result.status).json(result.json || { error: 'Fallback TTS failed.' });
    }
    res.setHeader('Content-Type', result.contentType || 'audio/mpeg');
    return res.status(200).send(result.buffer);
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build not found. Run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`JIT Voice Studio server running on http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
