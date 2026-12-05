import { config } from './config.js';
import { LLM_TOOLS } from './story.js';

/**
 * Sanitize LLM token chunks for ElevenLabs v4 TTS:
 * - Strip markdown characters (*, _, #, `) that sound awful in TTS
 * - Keep [audio tags] intact
 */
export function sanitizeSpokenText(text) {
  return String(text || '')
    .replace(/[*_`#]/g, '')
    .replace(/\s*\[neutral\]\s*$/i, '')
    .replace(/\s+\[[^\]]+\]\s*$/, '');
}

/**
 * Stream a chat completion from any OpenAI-compatible API (Gemini OpenAI-compat, OpenRouter, OpenAI).
 * Calls onToken(chunk) in real time for spoken content, and returns { text, toolCalls, ttfbMs, totalMs, aborted }.
 */
export async function streamChatCompletion({
  messages,
  tools = LLM_TOOLS,
  onToken,
  signal,
}) {
  if (!config.llm.apiKey) {
    throw new Error('LLM_API_KEY is not configured');
  }

  const t0 = Date.now();
  let ttfbMs = null;

  const payload = {
    model: config.llm.model,
    messages,
    stream: true,
    max_tokens: config.llm.maxTokens,
    temperature: 0.78,
  };

  if (tools && tools.length > 0) {
    payload.tools = tools;
    payload.tool_choice = 'auto';
  }

  if (config.llm.reasoningEffort && config.llm.baseUrl.includes('googleapis.com')) {
    payload.reasoning_effort = config.llm.reasoningEffort;
  }

  const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.llm.apiKey}`,
      'HTTP-Referer': config.publicBaseUrl,
      'X-Title': 'Switchboard 408 - Twilio Voice AI Hackathon',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`LLM HTTP ${res.status}: ${errText.slice(0, 240)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';
  const toolMap = new Map();
  let aborted = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;

        let parsed;
        try {
          parsed = JSON.parse(data);
        } catch {
          continue;
        }

        const delta = parsed?.choices?.[0]?.delta;
        if (!delta) continue;

        if (typeof delta.content === 'string' && delta.content.length > 0) {
          if (ttfbMs === null) ttfbMs = Date.now() - t0;
          const cleanChunk = delta.content.replace(/[*_`#]/g, '');
          if (cleanChunk) {
            fullText += cleanChunk;
            if (onToken) onToken(cleanChunk);
          }
        }

        if (Array.isArray(delta.tool_calls)) {
          if (ttfbMs === null) ttfbMs = Date.now() - t0;
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolMap.has(idx)) {
              toolMap.set(idx, {
                id: tc.id || `call_${idx}_${Date.now()}`,
                name: tc.function?.name || '',
                argumentsRaw: '',
                extraContent: tc.extra_content || null,
              });
            }
            const entry = toolMap.get(idx);
            if (tc.id) entry.id = tc.id;
            if (tc.function?.name) entry.name = tc.function.name;
            if (tc.function?.arguments) entry.argumentsRaw += tc.function.arguments;
            if (tc.extra_content) entry.extraContent = tc.extra_content;
          }
        }
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      aborted = true;
    } else {
      throw err;
    }
  }

  const toolCalls = Array.from(toolMap.values()).map((entry) => {
    let args = {};
    try {
      args = entry.argumentsRaw ? JSON.parse(entry.argumentsRaw) : {};
    } catch {
      args = {};
    }
    return {
      id: entry.id,
      name: entry.name,
      arguments: args,
      argumentsRaw: entry.argumentsRaw,
      extraContent: entry.extraContent,
    };
  });

  return {
    text: sanitizeSpokenText(fullText.trim()),
    toolCalls,
    ttfbMs: ttfbMs ?? Date.now() - t0,
    totalMs: Date.now() - t0,
    aborted,
  };
}
