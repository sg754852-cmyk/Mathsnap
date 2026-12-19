const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: { message: "Use POST" } });
  }

  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    return res.status(500).json({ error: { message: "GEMINI_API_KEY is not set on the server" } });
  }

  const { contents, systemInstruction, system_instruction, generationConfig } = req.body || {};
  if (!Array.isArray(contents) || contents.length === 0) {
    return res.status(400).json({ error: { message: "No question was sent" } });
  }

  const payload = { contents };
  const system = systemInstruction || system_instruction;
  if (system) payload.systemInstruction = system;
  if (generationConfig) payload.generationConfig = generationConfig;

  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(payload),
      }
    );
    return res.status(r.status).json(await r.json());
  } catch (e) {
    return res.status(502).json({ error: { message: "Could not reach Gemini. Try again." } });
  }
};
