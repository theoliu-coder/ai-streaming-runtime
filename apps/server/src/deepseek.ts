import OpenAI from 'openai';

export const DEEPSEEK_MODEL = 'deepseek-flash';

export interface DeepSeekClientOptions {
  apiKey?: string;
  baseURL?: string;
  timeoutMs?: number;
}

export function createDeepSeekClient(options: DeepSeekClientOptions = {}): OpenAI {
  const apiKey = (options.apiKey ?? process.env.DEEPSEEK_API_KEY)?.trim();

  if (!apiKey) throw new Error('DEEPSEEK_API_KEY is not configured.');

  return new OpenAI({
    baseURL: options.baseURL ?? 'https://api.deepseek.com',
    apiKey,
    timeout: options.timeoutMs ?? 30_000,
    maxRetries: 0,
  });
}
