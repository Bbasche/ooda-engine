// ai.js — Unified AI client (Gemini / OpenAI)
// Single module that all other modules import for LLM calls.
// Switch provider via AI_PROVIDER env var.

require('dotenv').config();
const { GoogleGenAI } = require('@google/genai');

// ── Config ──────────────────────────────────────────────────────────────────

const PROVIDER = process.env.AI_PROVIDER || 'gemini';

// ── Gemini client ───────────────────────────────────────────────────────────

let _gemini;
function getGemini() {
  if (!_gemini) {
    if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY not set');
    _gemini = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  }
  return _gemini;
}

// ── OpenAI client ───────────────────────────────────────────────────────────

let _openai;
function getOpenAI() {
  if (!_openai) {
    if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY not set');
    const OpenAI = require('openai');
    _openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return _openai;
}

// ── Unified text generation ─────────────────────────────────────────────────

/**
 * Generate text from a prompt.
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @param {object} [options]
 * @param {number} [options.maxTokens=4000]
 * @param {number} [options.temperature=0.5]
 * @param {boolean} [options.json=false] — request JSON output
 * @param {string} [options.model] — override model name
 * @returns {Promise<string>} raw text response
 */
async function generateText(systemPrompt, userPrompt, options = {}) {
  const { maxTokens = 4000, temperature = 0.5, json = false, model } = options;

  if (PROVIDER === 'gemini') {
    const ai = getGemini();
    const result = await ai.models.generateContent({
      model: model || 'gemini-2.0-flash',
      contents: userPrompt,
      config: {
        systemInstruction: systemPrompt,
        temperature,
        maxOutputTokens: maxTokens,
        ...(json ? { responseMimeType: 'application/json' } : {}),
      },
    });
    return result.text;
  }

  // OpenAI
  const openai = getOpenAI();
  const response = await openai.chat.completions.create({
    model: model || 'gpt-4o',
    max_tokens: maxTokens,
    temperature,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  });
  return response.choices[0].message.content;
}

// ── Unified vision generation ───────────────────────────────────────────────

/**
 * Generate text from a prompt + images.
 * @param {string} prompt
 * @param {Array<{base64: string, mimeType?: string}>} images
 * @param {object} [options]
 * @returns {Promise<string>}
 */
async function generateVision(prompt, images, options = {}) {
  const { maxTokens = 1500, temperature = 0.2, json = false, model, detail } = options;

  if (PROVIDER === 'gemini') {
    const ai = getGemini();
    const contents = [{ text: prompt }];
    for (const img of images) {
      contents.push({
        inlineData: {
          mimeType: img.mimeType || 'image/jpeg',
          data: img.base64,
        },
      });
    }
    const result = await ai.models.generateContent({
      model: model || 'gemini-2.0-flash',
      contents,
      config: {
        temperature,
        maxOutputTokens: maxTokens,
        ...(json ? { responseMimeType: 'application/json' } : {}),
      },
    });
    return result.text;
  }

  // OpenAI
  const openai = getOpenAI();
  const content = [{ type: 'text', text: prompt }];
  for (const img of images) {
    content.push({
      type: 'image_url',
      image_url: {
        url: `data:${img.mimeType || 'image/jpeg'};base64,${img.base64}`,
        ...(detail ? { detail } : {}),
      },
    });
  }
  const response = await openai.chat.completions.create({
    model: model || 'gpt-4o',
    max_tokens: maxTokens,
    temperature,
    messages: [{ role: 'user', content }],
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  });
  return response.choices[0].message.content;
}

// ── JSON parse helper ───────────────────────────────────────────────────────

function parseJsonResponse(text) {
  try {
    return JSON.parse(text);
  } catch {
    let cleaned = text.trim();
    if (cleaned.startsWith('```')) {
      cleaned = cleaned.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
    }
    try {
      return JSON.parse(cleaned);
    } catch {
      const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[0]);
      }
      throw new Error(`Failed to parse AI response as JSON: ${text.substring(0, 300)}`);
    }
  }
}

module.exports = {
  PROVIDER,
  generateText,
  generateVision,
  parseJsonResponse,
  getGemini,
  getOpenAI,
};
