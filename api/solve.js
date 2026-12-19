// MathSnap backend (Vercel). The Gemini key stays here, never in the app.
// Set GEMINI_API_KEY in Vercel > Settings > Environment Variables.
// Do NOT paste the key into this file.

const crypto = require("crypto");

const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
const FAST_MODEL = process.env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite";

// ---------- Fast PRO payment (Razorpay) ----------
// Set these in Vercel > Environment Variables, never in this file:
//   RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET   turn payment on
//   PRO_PRICE (rupees, default 49), PRO_DAYS (default 30)
//   PRO_CODE (optional) a free pass for you or your friends
// Until the two Razorpay keys are set, Fast is open to everyone.
const RZP_ID = (process.env.RAZORPAY_KEY_ID || "").trim();
const RZP_SECRET = (process.env.RAZORPAY_KEY_SECRET || "").trim();
const PAY_ON = Boolean(RZP_ID && RZP_SECRET);
const PRICE = Number(process.env.PRO_PRICE) || 49;
const DAYS = Number(process.env.PRO_DAYS) || 30;

const hmac = (text) => crypto.createHmac("sha256", RZP_SECRET).update(text).digest("hex");
function same(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function razorpay(path, body) {
  const r = await fetch("https://api.razorpay.com/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Basic " + Buffer.from(RZP_ID + ":" + RZP_SECRET).toString("base64"),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: r.ok, data: await r.json() };
}

// The pass is signed by this server, so nobody can make one or change its end date.
function makePass(paymentId, until) {
  const text = paymentId + "." + until;
  return text + "." + hmac("pass." + text);
}
function passIsValid(pass) {
  const [id, until, sign] = String(pass || "").split(".");
  return Boolean(sign) && same(sign, hmac("pass." + id + "." + until)) && Number(until) > Date.now();
}

async function grantPass(paymentId) {
  if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) return null;
  const pay = await razorpay("payments/" + paymentId);
  if (!pay.ok || !pay.data.order_id) return null;
  const order = await razorpay("orders/" + pay.data.order_id);
  if (!order.ok || !order.data.notes || order.data.notes.app !== "mathsnap") return null;
  let p = pay.data;
  if (p.status === "authorized") {
    const cap = await razorpay("payments/" + paymentId + "/capture", { amount: p.amount, currency: p.currency });
    if (cap.ok) p = cap.data;
  }
  if (p.status !== "captured") return null;
  const until = p.created_at * 1000 + Number(order.data.notes.days) * 86400000;
  return { contact: p.contact || "", until, pass: makePass(paymentId, until), paymentId };
}

async function payment(body, res) {
  const fail = (code, message) => res.status(code).json({ error: { message } });
  if (body.action === "info") return res.status(200).json({ payOn: PAY_ON, price: PRICE, days: DAYS });
  if (!PAY_ON) return fail(400, "Payment is not set up yet.");

  if (body.action === "order") {
    const o = await razorpay("orders", {
      amount: Math.round(PRICE * 100), currency: "INR", receipt: "ms_" + Date.now(),
      notes: { app: "mathsnap", days: String(DAYS) },
    });
    if (!o.ok) return fail(502, "Could not start the payment. Try again.");
    return res.status(200).json({ key: RZP_ID, orderId: o.data.id, amount: o.data.amount });
  }
  if (body.action === "verify") {
    if (!same(body.signature, hmac(body.orderId + "|" + body.paymentId))) return fail(400, "Payment could not be verified.");
    const g = await grantPass(String(body.paymentId));
    if (!g) return fail(409, "Payment is not confirmed yet. Wait a minute, then use Restore.");
    return res.status(200).json({ pass: g.pass, until: g.until, paymentId: g.paymentId });
  }
  if (body.action === "restore") {
    const g = await grantPass(String(body.paymentId || "").trim());
    const last10 = (t) => String(t || "").replace(/\D/g, "").slice(-10);
    if (!g || last10(body.phone).length !== 10 || last10(body.phone) !== last10(g.contact))
      return fail(404, "No paid PRO found for this Payment ID and mobile number.");
    if (g.until < Date.now()) return fail(410, "This PRO plan has ended. Please pay again.");
    return res.status(200).json({ pass: g.pass, until: g.until, paymentId: g.paymentId });
  }
  return fail(400, "Unknown request");
}

async function askGemini(model, key, payload, seconds) {
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(seconds * 1000),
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

  if (req.body && req.body.action) {
    try {
      return await payment(req.body, res);
    } catch (e) {
      return res.status(502).json({ error: { message: "Could not reach the payment service. Try again." } });
    }
  }

  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    return res.status(500).json({ error: { message: "GEMINI_API_KEY is not set on the server" } });
  }

  const { contents, systemInstruction, system_instruction, generationConfig, mode, proCode, proPass } = req.body || {};
  if (!Array.isArray(contents) || contents.length === 0) {
    return res.status(400).json({ error: { message: "No question was sent" } });
  }

  const fast = mode === "fast";
  if (fast && (PAY_ON || process.env.PRO_CODE)) {
    const codeOk = process.env.PRO_CODE && proCode === process.env.PRO_CODE;
    if (!codeOk && !(PAY_ON && passIsValid(proPass))) {
      return res.status(402).json({ error: { message: "PRO needed" } });
    }
  }

  const payload = { contents };
  const system = systemInstruction || system_instruction;
  if (system) payload.systemInstruction = system;
  if (generationConfig) payload.generationConfig = generationConfig;

  try {
    // Light thinking keeps answers quick. If the first model is slow, busy or
    // out of quota, the other one answers instead.
    const body = { ...payload, generationConfig: { ...generationConfig, thinkingConfig: { thinkingLevel: "low" } } };
    const [first, second] = fast ? [FAST_MODEL, MODEL] : [MODEL, FAST_MODEL];
    let out = await askGemini(first, key, body, 35).catch(() => null);
    if (!out || out.status !== 200) {
      console.log("First model failed:", first, out ? out.status : "timeout", out && out.data.error ? out.data.error.message : "");
      const backup = await askGemini(second, key, body, 60).catch(() => null);
      if (backup && (backup.status === 200 || !out)) out = backup;
    }
    if (!out) throw new Error("no answer");
    return res.status(out.status).json(out.data);
  } catch (e) {
    return res.status(502).json({ error: { message: "Could not reach Gemini. Try again." } });
  }
};
