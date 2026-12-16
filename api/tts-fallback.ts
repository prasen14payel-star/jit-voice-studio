import { handleTtsFallbackRequest } from './_lib/geminiStudio';

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const params = req.method === 'GET' ? req.query ?? {} : req.body ?? {};
  const result = await handleTtsFallbackRequest({
    lang: params.lang,
    text: params.text,
  });

  if (result.status !== 200 || !result.buffer) {
    return res.status(result.status).json(result.json || { error: 'Fallback TTS failed.' });
  }

  res.setHeader('Content-Type', result.contentType || 'audio/mpeg');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.status(200).send(result.buffer);
}
