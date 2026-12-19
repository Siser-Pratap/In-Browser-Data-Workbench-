/**
 * Where the model runs: in this browser, or on the workbench server.
 *
 * The browser is preferred — nothing about the data leaves the device. It
 * needs WebGPU and a one-time download (about 1 GB, cached by the browser).
 * When that isn't possible, the server's self-hosted model is the fallback;
 * no third-party AI service is involved either way.
 */

import { request } from '@/lib/api/client';
import { apiConfigured } from '@/lib/api/config';

import type { Generator } from './pipeline';
import type { ChatMessage } from './prompts';

/** Qwen2.5-Coder 1.5B, 4-bit: strong at SQL for its size, ~1 GB to download. */
export const BROWSER_MODEL_ID = 'Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC';
export const BROWSER_MODEL_LABEL = 'Qwen2.5-Coder 1.5B, running in this browser';

export type ModelChoice = 'browser' | 'server';

export interface ModelOptions {
  browser: { ok: true } | { ok: false; reason: string };
  server: { ok: true; model: string } | { ok: false; reason: string };
}

interface GpuNavigator {
  gpu?: { requestAdapter(): Promise<unknown | null> };
}

export async function browserSupport(): Promise<ModelOptions['browser']> {
  const gpu = (navigator as Navigator & GpuNavigator).gpu;
  if (!gpu) {
    return { ok: false, reason: 'This browser has no WebGPU (try desktop Chrome or Edge).' };
  }
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) return { ok: false, reason: 'No compatible graphics adapter was found.' };
  } catch {
    return { ok: false, reason: 'The graphics adapter could not be opened.' };
  }
  return { ok: true };
}

export async function serverSupport(): Promise<ModelOptions['server']> {
  if (!apiConfigured()) return { ok: false, reason: 'No workbench server is configured.' };
  try {
    const status = await request<{ available: boolean; model: string | null }>('/ai/status');
    if (status.available && status.model) return { ok: true, model: status.model };
    return { ok: false, reason: 'The server has no model configured.' };
  } catch {
    return { ok: false, reason: 'The workbench server is not reachable.' };
  }
}

export async function modelOptions(): Promise<ModelOptions> {
  const [browser, server] = await Promise.all([browserSupport(), serverSupport()]);
  return { browser, server };
}

export interface LoadProgress {
  /** 0 to 1. */
  fraction: number;
  text: string;
}

interface WebLlmEngine {
  chat: {
    completions: {
      create(request: {
        messages: ChatMessage[];
        max_tokens: number;
        temperature: number;
      }): Promise<{ choices: { message: { content: string | null } }[] }>;
    };
  };
}

let browserEngine: Promise<WebLlmEngine> | null = null;

/**
 * The in-browser model, loaded once per page. WebLLM is imported on demand so
 * its code (and the model) is only fetched by people who use this feature.
 */
export function browserGenerator(onProgress?: (progress: LoadProgress) => void): Generator {
  const load = () => {
    browserEngine ??= (async () => {
      const { CreateWebWorkerMLCEngine } = await import('@mlc-ai/web-llm');
      const worker = new Worker(new URL('./webllm.worker.ts', import.meta.url), {
        type: 'module',
      });
      const engine = await CreateWebWorkerMLCEngine(worker, BROWSER_MODEL_ID, {
        initProgressCallback: (report) =>
          onProgress?.({ fraction: report.progress, text: report.text }),
      });
      return engine as unknown as WebLlmEngine;
    })().catch((error: unknown) => {
      browserEngine = null; // let a later attempt start over
      throw error;
    });
    return browserEngine;
  };

  return {
    label: BROWSER_MODEL_LABEL,
    async complete(messages, { maxTokens }) {
      const engine = await load();
      const reply = await engine.chat.completions.create({
        messages,
        max_tokens: maxTokens,
        temperature: 0,
      });
      return reply.choices[0]?.message.content ?? '';
    },
  };
}

/** Load the in-browser model ahead of the first question. */
export async function warmBrowserModel(
  onProgress?: (progress: LoadProgress) => void,
): Promise<void> {
  await browserGenerator(onProgress).complete([{ role: 'user', content: 'Reply with OK.' }], {
    maxTokens: 2,
  });
}

export function serverGenerator(model: string): Generator {
  return {
    label: `${model}, on the workbench server`,
    async complete(messages, { maxTokens }) {
      const reply = await request<{ text: string }>('/ai/complete', {
        method: 'POST',
        body: { messages, max_tokens: maxTokens },
      });
      return reply.text;
    },
  };
}

// -- the user's choice, remembered ------------------------------------------

const CHOICE_KEY = 'workbench-ask-model';

export function savedChoice(): ModelChoice | null {
  try {
    const value = localStorage.getItem(CHOICE_KEY);
    return value === 'browser' || value === 'server' ? value : null;
  } catch {
    return null;
  }
}

export function saveChoice(choice: ModelChoice | null): void {
  try {
    if (choice) localStorage.setItem(CHOICE_KEY, choice);
    else localStorage.removeItem(CHOICE_KEY);
  } catch {
    // Private mode: the choice just isn't remembered.
  }
}
