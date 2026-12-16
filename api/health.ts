export default function handler(_req: any, res: any) {
  res.status(200).json({ ok: true, hasKey: Boolean(process.env.GEMINI_API_KEY) });
}
