'use client';

import { create } from 'zustand';

import { runInBrowser, tableContext } from '@/lib/ask/context';
import {
  browserGenerator,
  modelOptions,
  savedChoice,
  saveChoice,
  serverGenerator,
  type LoadProgress,
  type ModelChoice,
  type ModelOptions,
} from '@/lib/ask/models';
import {
  AskError,
  askQuestion,
  type AskResult,
  type AskStage,
  type Generator,
} from '@/lib/ask/pipeline';
import { useCatalogStore } from '@/stores/catalog';

export interface AskItem {
  id: number;
  question: string;
  result?: AskResult;
  error?: { message: string; sql: string | null };
}

interface AskState {
  options: ModelOptions | null;
  choice: ModelChoice | null;
  busy: boolean;
  stage: AskStage | null;
  /** Set while the in-browser model downloads or compiles. */
  progress: LoadProgress | null;
  items: AskItem[];

  init: () => Promise<void>;
  choose: (choice: ModelChoice | null) => void;
  ask: (question: string) => Promise<void>;
  clear: () => void;
}

let nextId = 1;

export const useAskStore = create<AskState>()((set, get) => ({
  options: null,
  choice: null,
  busy: false,
  stage: null,
  progress: null,
  items: [],

  async init() {
    const options = await modelOptions();
    const saved = savedChoice();
    // A remembered choice that no longer works (no WebGPU on this machine, the
    // server went away) is dropped, so the panel asks again.
    const usable = saved && options[saved].ok ? saved : null;
    set({ options, choice: usable });
  },

  choose(choice) {
    saveChoice(choice);
    set({ choice });
  },

  async ask(question) {
    const { choice, options, busy } = get();
    if (busy || !choice || !options) return;
    const id = nextId++;
    set((state) => ({ busy: true, stage: null, items: [...state.items, { id, question }] }));

    const update = (patch: Partial<AskItem>) =>
      set((state) => ({
        items: state.items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
      }));

    try {
      const generate = generatorFor(choice, options, (progress) =>
        set({ progress: progress.fraction < 1 ? progress : null }),
      );
      const tables = await tableContext(useCatalogStore.getState().tables);
      const result = await askQuestion({
        question,
        tables,
        generate,
        run: runInBrowser,
        onStage: (stage) => set({ stage, progress: null }),
      });
      update({ result });
    } catch (error) {
      update({ error: describe(error, choice, options) });
    } finally {
      set({ busy: false, stage: null, progress: null });
    }
  },

  clear() {
    set({ items: [] });
  },
}));

function generatorFor(
  choice: ModelChoice,
  options: ModelOptions,
  onProgress: (progress: LoadProgress) => void,
): Generator {
  if (choice === 'server' && options.server.ok) return serverGenerator(options.server.model);
  return browserGenerator(onProgress);
}

function describe(
  error: unknown,
  choice: ModelChoice,
  options: ModelOptions,
): { message: string; sql: string | null } {
  if (error instanceof AskError) return { message: error.message, sql: error.sql };
  const detail = error instanceof Error ? error.message : String(error);
  if (choice === 'browser') {
    const hint = options.server.ok ? ' You can switch to the server model instead.' : '';
    return { message: `The in-browser model failed: ${detail}.${hint}`, sql: null };
  }
  return { message: `The server model failed: ${detail}`, sql: null };
}
