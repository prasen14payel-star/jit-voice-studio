import { handleHostTtsRequest } from './_lib/hostVoiceEngine';
import { handleTtsRequest } from './_lib/lockedVoiceEngine';

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const result =
    req.body?.mode === 'host'
      ? await handleHostTtsRequest(req.body)
      : await handleTtsRequest(req.body);
  return res.status(result.status).json(result.json);
}
