// PharmTalk server: serves the web app and proxies Claude calls so the API key stays on the server.
// Run: ANTHROPIC_API_KEY=... node server.js
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { CASES, ENGLISH_ITEMS } from "./cases.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(here, "public");
const PORT = Number(process.env.PORT || 3000);
const ACCESS_CODE = process.env.ACCESS_CODE || ""; // optional class code students must enter
const PATIENT_MODEL = process.env.PATIENT_MODEL || "claude-opus-5-5";
const FEEDBACK_MODEL = process.env.FEEDBACK_MODEL || "claude-opus-5-5";
const RESULTS_WEBHOOK_URL = process.env.RESULTS_WEBHOOK_URL || ""; // optional, e.g. a Google Apps Script web app
const USE_FALLBACKS = process.env.USE_FALLBACKS !== "false";

const client = new Anthropic();

const MAX_TURNS = 120;
const MAX_TURN_CHARS = 2000;

// ---------- Claude calls ----------

// Server-side refusal fallback; retried without it if the API rejects the parameter.
async function createMessage(params) {
  if (USE_FALLBACKS) {
    try {
      return await client.beta.messages.create({
        ...params,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
    } catch (err) {
      if (!(err instanceof Anthropic.BadRequestError)) throw err;
      console.warn("Fallback request rejected, retrying without fallbacks:", err.message);
    }
  }
  return client.messages.create(params);
}

function textOf(response) {
  return response.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

async function patientReply(caseDef, turns) {
  const response = await createMessage({
    model: PATIENT_MODEL,
    max_tokens: 4000,
    output_config: { effort: "low" },
    system: [{ type: "text", text: caseDef.systemPrompt, cache_control: { type: "ephemeral" } }],
    messages: turns.map((t) => ({ role: t.role, content: t.text })),
  });
  if (response.stop_reason === "refusal") {
    return "Sorry, could you say that again, please?";
  }
  return textOf(response) || "Sorry, could you say that again, please?";
}

function transcriptText(caseDef, turns) {
  return turns
    .map((t, i) => {
      if (t.role === "assistant") return `[${i + 1}] ${caseDef.patientName.toUpperCase()}: ${t.text}`;
      const m = t.meta || {};
      const how = m.mode === "voice" ? `spoken${m.seconds ? `, ${m.seconds}s` : ""}` : "typed";
      return `[${i + 1}] PHARMACIST (${how}): ${t.text}`;
    })
    .join("\n");
}

function feedbackSchema(caseDef) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["option_chosen", "history", "english", "strengths", "improvements", "overall_comment"],
    properties: {
      option_chosen: { type: "string", description: "Which treatment option the student chose, in a few words" },
      history: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["no", "score", "comment"],
          properties: {
            no: { type: "integer", enum: caseDef.historyItems.map((i) => i.no) },
            score: { type: "integer", enum: [0, 1, 2] },
            comment: { type: "string" },
          },
        },
      },
      english: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["key", "score", "comment"],
          properties: {
            key: { type: "string", enum: ENGLISH_ITEMS.map((i) => i.key) },
            score: { type: "integer", enum: [0, 1, 2, 3] },
            comment: { type: "string" },
          },
        },
      },
      strengths: { type: "array", items: { type: "string" } },
      improvements: { type: "array", items: { type: "string" } },
      overall_comment: { type: "string" },
    },
  };
}

async function generateFeedback(caseDef, turns, language) {
  const historyRubric = caseDef.historyItems
    .map((i) => `${i.no}. ${i.item} (max ${i.max}) - ${i.guide}`)
    .join("\n");
  const englishRubric = ENGLISH_ITEMS.map((i) => `- ${i.key}: ${i.item} (max ${i.max}) - ${i.guide}`).join("\n");
  const commentLang =
    language === "th"
      ? "Write every comment, strength, improvement and the overall comment in Thai (you may keep English example phrases in English so the student can copy them)."
      : "Write every comment, strength, improvement and the overall comment in clear, simple English suitable for a Thai pharmacy student.";

  const system = `You are an experienced pharmacy-practice instructor assessing a Thai pharmacy student's simulated community-pharmacy consultation conducted in English. The student played the pharmacist; the simulated patient was ${caseDef.patientLabel} (${caseDef.title} case).

Score strictly and only from evidence in the transcript. Credit an item only if the student actually asked or said it; information the patient volunteered does not earn credit. For the treatment items, first decide which option the student chose and evaluate only that option.

Part 1 - History taking, prescribing medicine, and giving advice skills. Score every item:
${historyRubric}

Part 2 - English communication skills. Score every item:
${englishRubric}
Pronunciation is not assessed. The pharmacist's turns are speech-recognition transcripts, so do not penalise obvious recognition errors (misheard words, missing punctuation) as grammar or vocabulary mistakes.

Comments: for each item give one or two sentences saying what the student did, and when points were lost, what they should have said (give a short example phrase in English). Strengths and improvements: two to four bullet points each, specific to this conversation. ${commentLang}`;

  const response = await createMessage({
    model: FEEDBACK_MODEL,
    max_tokens: 16000,
    output_config: { effort: "high", format: { type: "json_schema", schema: feedbackSchema(caseDef) } },
    system,
    messages: [
      {
        role: "user",
        content: `Here is the full consultation transcript. Assess it.\n\n<transcript>\n${transcriptText(caseDef, turns)}\n</transcript>`,
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new Error("The feedback request was declined. Please try again.");
  if (response.stop_reason === "max_tokens") throw new Error("Feedback was cut off. Please try again.");
  const raw = JSON.parse(textOf(response));

  // Merge with the canonical rubric so every item is present, scores are clamped, and totals are exact.
  const byNo = new Map((raw.history || []).map((h) => [h.no, h]));
  const history = caseDef.historyItems.map((i) => {
    const h = byNo.get(i.no);
    const score = h ? Math.max(0, Math.min(i.max, Math.round(h.score))) : 0;
    return { no: i.no, item: i.item, max: i.max, score, comment: h?.comment || "Not assessed." };
  });
  const byKey = new Map((raw.english || []).map((e) => [e.key, e]));
  const english = ENGLISH_ITEMS.map((i, idx) => {
    const e = byKey.get(i.key);
    const score = e ? Math.max(0, Math.min(i.max, Math.round(e.score))) : 0;
    return { no: idx + 1, item: i.item, max: i.max, score, comment: e?.comment || "Not assessed." };
  });
  const sum = (arr, k) => arr.reduce((a, x) => a + x[k], 0);
  return {
    caseId: caseDef.id,
    caseTitle: caseDef.title,
    optionChosen: raw.option_chosen,
    history,
    historyTotal: sum(history, "score"),
    historyMax: sum(history, "max"),
    english,
    englishTotal: sum(english, "score"),
    englishMax: sum(english, "max"),
    strengths: raw.strengths || [],
    improvements: raw.improvements || [],
    overallComment: raw.overall_comment || "",
  };
}

// ---------- HTTP plumbing ----------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== "string" && !Buffer.isBuffer(body);
  res.writeHead(status, {
    "Content-Type": isJson ? "application/json; charset=utf-8" : headers["Content-Type"] || "text/plain",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

async function readJson(req, limit = 400_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("Request too large"), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw Object.assign(new Error("Invalid JSON"), { status: 400 });
  }
}

// Simple per-IP rate limit to protect API spend.
const hits = new Map();
function rateLimited(ip, limit = 40, windowMs = 60_000) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(ip, list);
  return list.length > limit;
}

function validateTurns(turns) {
  if (!Array.isArray(turns) || turns.length === 0 || turns.length > MAX_TURNS) return "Invalid conversation.";
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const expected = i % 2 === 0 ? "user" : "assistant";
    if (!t || t.role !== expected || typeof t.text !== "string" || !t.text.trim() || t.text.length > MAX_TURN_CHARS)
      return "Invalid conversation.";
  }
  return null;
}

function publicCases() {
  return Object.values(CASES).map((c) => ({
    id: c.id, title: c.title, patientName: c.patientName, patientLabel: c.patientLabel, avatar: c.avatar,
    brief: c.brief, briefTh: c.briefTh, voice: c.voice,
    historyMax: c.historyItems.reduce((a, i) => a + i.max, 0),
    englishMax: ENGLISH_ITEMS.reduce((a, i) => a + i.max, 0),
  }));
}

async function postResults(payload) {
  if (!RESULTS_WEBHOOK_URL) return;
  try {
    await fetch(RESULTS_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.error("Results webhook failed:", err.message);
  }
}

async function handleApi(req, res, url) {
  const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").toString().split(",")[0].trim();

  if (url.pathname === "/api/config" && req.method === "GET") {
    return send(res, 200, { needsCode: Boolean(ACCESS_CODE), cases: publicCases() });
  }

  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
  if (ACCESS_CODE && req.headers["x-access-code"] !== ACCESS_CODE) return send(res, 401, { error: "Wrong class access code." });
  if (rateLimited(ip)) return send(res, 429, { error: "Too many requests. Please wait a moment." });

  if (url.pathname === "/api/login") return send(res, 200, { ok: true });

  const body = await readJson(req);
  const caseDef = CASES[body.caseId];
  if (!caseDef) return send(res, 400, { error: "Unknown case." });
  const problem = validateTurns(body.turns);
  if (problem) return send(res, 400, { error: problem });

  if (url.pathname === "/api/chat") {
    if (body.turns.length % 2 !== 1) return send(res, 400, { error: "Invalid conversation." });
    const reply = await patientReply(caseDef, body.turns);
    return send(res, 200, { reply });
  }

  if (url.pathname === "/api/feedback") {
    const language = body.language === "th" ? "th" : "en";
    const feedback = await generateFeedback(caseDef, body.turns, language);
    const student = { name: String(body.student?.name || "").slice(0, 120), id: String(body.student?.id || "").slice(0, 60) };
    postResults({
      timestamp: new Date().toISOString(),
      student,
      durationSeconds: Number(body.durationSeconds) || null,
      ...feedback,
      transcript: transcriptText(caseDef, body.turns),
    });
    return send(res, 200, feedback);
  }

  return send(res, 404, { error: "Not found" });
}

async function serveStatic(res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, "Forbidden");
  try {
    const data = await fs.readFile(file);
    send(res, 200, data, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
  } catch {
    send(res, 404, "Not found");
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    return await serveStatic(res, url);
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return send(res, 429, { error: "The AI service is busy. Please try again in a moment." });
    if (err instanceof Anthropic.AuthenticationError) {
      console.error("Anthropic authentication failed - check ANTHROPIC_API_KEY");
      return send(res, 500, { error: "Server is not configured correctly (API key)." });
    }
    if (err instanceof Anthropic.APIError) {
      console.error(`Anthropic API error ${err.status}:`, err.message);
      return send(res, 502, { error: "The AI service had a problem. Please try again." });
    }
    console.error(err);
    send(res, err.status || 500, { error: err.status ? err.message : "Server error. Please try again." });
  }
});

server.listen(PORT, () => console.log(`PharmTalk running on http://localhost:${PORT}`));
