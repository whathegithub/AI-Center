import type { AppSettings } from '../config.js';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function resolveChatCompletionsUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed;
  }
  if (trimmed.endsWith('/v1')) {
    return `${trimmed}/chat/completions`;
  }
  // Common OpenAI-compatible base URLs that omit /v1 when only a host/path prefix is given
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname === '' || parsed.pathname === '/') {
      return `${trimmed}/v1/chat/completions`;
    }
  } catch {
    // keep trimmed as-is
  }
  return trimmed;
}

export function isLlmConfigured(settings: AppSettings): boolean {
  return Boolean(
    settings.llmSummaryEnabled &&
      settings.llmApiUrl.trim() &&
      settings.llmModel.trim(),
  );
}

export async function callChatCompletion(
  settings: AppSettings,
  messages: LlmMessage[],
  options?: { temperature?: number; timeoutMs?: number },
): Promise<string | null> {
  if (!isLlmConfigured(settings)) return null;
  const endpoint = resolveChatCompletionsUrl(settings.llmApiUrl);
  if (!endpoint) return null;

  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
  } catch {
    return null;
  }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(settings.llmApiKey ? { Authorization: `Bearer ${settings.llmApiKey}` } : {}),
      },
      body: JSON.stringify({
        model: settings.llmModel.trim(),
        messages,
        temperature: options?.temperature ?? 0.2,
      }),
      signal: AbortSignal.timeout(options?.timeoutMs ?? 20_000),
    });

    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content?.trim();
    return content || null;
  } catch {
    return null;
  }
}
