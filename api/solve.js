// MathSnap backend (Vercel). The Gemini key stays here, never in the app.
// Set GEMINI_API_KEY in Vercel > Settings > Environment Variables.
// Do NOT paste the key into this file.

const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
const FAST_MODEL = process.env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite";

// Fast mode is open to everyone until you add PRO_CODE in Vercel.
// After that, only people who enter that code can use it.

async function askGemini(model, key, payload) {
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(payload),
    }
  );
  return { status: r.status, data: await r.json() };
}

module.exports = async function handler(req, res) {
  // Let MathSnap.html work when it is opened as a saved file (browsers call that origin "null").
  if (req.headers.origin === "null") {
    res.setHeader("Access-Control-Allow-Origin", "null");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  }
  if (req.method === "OPTIONS") return res.status(204).end();

  if (req.method !== "POST") {
    return res.status(405).json({ error: { message: "Use POST" } });
  }

  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    return res.status(500).json({ error: { message: "GEMINI_API_KEY is not set on the server" } });
  }

  const { contents, systemInstruction, system_instruction, generationConfig, mode, proCode } = req.body || {};
  if (!Array.isArray(contents) || contents.length === 0) {
    return res.status(400).json({ error: { message: "No question was sent" } });
  }

  const fast = mode === "fast";
  if (fast && process.env.PRO_CODE && proCode !== process.env.PRO_CODE) {
    return res.status(402).json({ error: { message: "PRO code needed" } });
  }

  const payload = { contents };
  const system = systemInstruction || system_instruction;
  if (system) payload.systemInstruction = system;
  if (generationConfig) payload.generationConfig = generationConfig;

  try {
    let out;
    if (fast) {
      out = await askGemini(FAST_MODEL, key, {
        ...payload,
        generationConfig: { ...generationConfig, thinkingConfig: { thinkingLevel: "low" } },
      });
    }
    // Normal mode, or the fast model was not available.
    if (!out || out.status !== 200) out = await askGemini(MODEL, key, payload);
    return res.status(out.status).json(out.data);
  } catch (e) {
    return res.status(502).json({ error: { message: "Could not reach Gemini. Try again." } });
  }
};
