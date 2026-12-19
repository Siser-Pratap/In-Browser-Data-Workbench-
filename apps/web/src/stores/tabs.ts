'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { retargetChart, type ChartSpec } from '@/lib/charts/spec';
import { getEngine } from '@/lib/engine/engine';
import type { QueryResult } from '@/lib/engine/types';
import { parseSqlError, type ParsedSqlError } from '@/lib/sql/errors';
import { isReadOnlyStatement, splitStatements } from '@/lib/sql/statements';
import { track } from '@/lib/telemetry/telemetry';
import { newId } from '@/lib/utils/id';
import { useCatalogStore } from './catalog';
import { useDatasetStore } from './datasets';
import { useHistoryStore } from './history';

/**
 * Query tabs.
 *
 * The split between `QueryTab` and `TabRuntime` is the important part: the tab
 * (its name and its SQL) is the user's work and is persisted, while the runtime
 * (result rows, error, timing) is derived and is not. Persisting a result would
 * mean writing potentially tens of thousands of rows of the user's data into
 * localStorage on every query — exactly the thing this product promises not to
 * do — and it would go stale the moment a table is re-imported. Re-running is
 * cheap; storing is not.
 */

export interface QueryTab {
  id: string;
  name: string;
  sql: string;
  /**
   * The chart built beside this tab's result, if any.
   *
   * Persisted with the tab, because a chart spec is authored work like the SQL
   * is — and it holds no data, only a query and an encoding, so storing it costs
   * a few hundred bytes and leaks nothing.
   */
  chart?: ChartSpec | null;
}

export type TabStatus = 'idle' | 'running' | 'done' | 'error';

export interface TabRuntime {
  status: TabStatus;
  result: QueryResult | null;
  error: ParsedSqlError | null;
  /**
   * The exact SQL that produced `result`.
   *
   * Not the same as the tab's current `sql`: the user may have run a selection,
   * or edited the buffer since. Export, "save as table" and charts all need the
   * query that actually made these rows, not whatever is in the editor now.
   */
  ranSql: string | null;
  /**
   * True when DuckDB confirmed it stopped the run at the user's request, so the
   * rows shown are partial. Not set by merely asking: a cancel that arrives
   * after the query finished leaves a complete answer.
   */
  cancelled: boolean;
  /** The user pressed Stop and the query hasn't ended yet. */
  stopping?: boolean;
}

/** Each running tab's abort handle, so Stop reaches only that tab's query. */
const controllers = new Map<string, AbortController>();

const IDLE: TabRuntime = {
  status: 'idle',
  result: null,
  error: null,
  ranSql: null,
  cancelled: false,
};

interface TabsState {
  tabs: QueryTab[];
  activeId: string | null;
  runtime: Record<string, TabRuntime>;

  openTab: (options?: { name?: string; sql?: string; run?: boolean }) => string;
  closeTab: (id: string) => void;
  setActive: (id: string) => void;
  setSql: (id: string, sql: string) => void;
  setChart: (id: string, chart: ChartSpec | null) => void;
  renameTab: (id: string, name: string) => void;
  /** Run `sql` if given (a selection), otherwise the tab's whole buffer. */
  runTab: (id: string, sql?: string) => Promise<void>;
  cancelTab: (id: string) => Promise<void>;
  /** Terminate the engine to end a query that won't stop; reloads saved tables. */
  forceStop: () => Promise<void>;
  clearAll: () => void;
}

export const useTabsStore = create<TabsState>()(
  persist(
    (set, get) => ({
      tabs: [],
      activeId: null,
      runtime: {},

      openTab({ name, sql = '', run = false } = {}) {
        const id = newId('tab');
        const tab: QueryTab = { id, name: name ?? nextTabName(get().tabs), sql };
        set((state) => ({
          tabs: [...state.tabs, tab],
          activeId: id,
          runtime: { ...state.runtime, [id]: IDLE },
        }));
        if (run && sql.trim()) void get().runTab(id);
        return id;
      },

      closeTab(id) {
        set((state) => {
          const index = state.tabs.findIndex((tab) => tab.id === id);
          const tabs = state.tabs.filter((tab) => tab.id !== id);
          const runtime = { ...state.runtime };
          delete runtime[id];
          return {
            tabs,
            runtime,
            // Focus the neighbour rather than jumping to the first tab: closing
            // the third of five should land on what was next to it.
            activeId:
              state.activeId === id
                ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null)
                : state.activeId,
          };
        });
      },

      setActive(id) {
        set({ activeId: id });
      },

      setSql(id, sql) {
        set((state) => ({
          tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, sql } : tab)),
        }));
      },

      setChart(id, chart) {
        set((state) => ({
          tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, chart } : tab)),
        }));
      },

      renameTab(id, name) {
        set((state) => ({
          tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, name } : tab)),
        }));
      },

      async runTab(id, sql) {
        const tab = get().tabs.find((item) => item.id === id);
        if (!tab) return;
        const statement = (sql ?? tab.sql).trim();
        if (!statement) return;

        patchRuntime(set, id, {
          status: 'running',
          error: null,
          cancelled: false,
          stopping: false,
        });
        const started = performance.now();
        const controller = new AbortController();
        controllers.set(id, controller);

        try {
          // A cancelled query still resolves — with the batches that arrived
          // before DuckDB stopped. `cancelled` is left set by `cancelTab` so the
          // grid can label those rows as partial rather than passing them off as
          // the whole answer.
          const result = await getEngine().runQuery(statement, undefined, controller.signal);
          // A CREATE / DROP / ALTER changes the table list the sidebar, editor
          // autocomplete and charts read from.
          if (splitStatements(statement).some((part) => !isReadOnlyStatement(part.sql))) {
            void useCatalogStore.getState().refresh();
          }
          // Keep the tab's chart on the query that produced the grid.
          const chart = get().tabs.find((item) => item.id === id)?.chart;
          if (chart && result.columns.length > 0) {
            // The chart reads the statement the grid shows: a script's last one.
            const shown = splitStatements(statement).at(-1)?.sql ?? statement;
            const retargeted = retargetChart(chart, shown, result.columns);
            if (retargeted !== chart) get().setChart(id, retargeted);
          }
          patchRuntime(set, id, {
            status: 'done',
            result,
            error: null,
            ranSql: statement,
            cancelled: result.cancelled === true,
            stopping: false,
          });
          track('query.run');
          void useHistoryStore.getState().record({
            sql: statement,
            durationMs: Math.round(performance.now() - started),
            rowCount: result.rowCount,
            ok: true,
            tables: tableNames(),
          });
        } catch (error) {
          patchRuntime(set, id, {
            status: 'error',
            error: parseSqlError(error),
            result: null,
            ranSql: statement,
            stopping: false,
          });
          track('query.fail');
          void useHistoryStore.getState().record({
            sql: statement,
            durationMs: Math.round(performance.now() - started),
            rowCount: null,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            tables: tableNames(),
          });
        } finally {
          if (controllers.get(id) === controller) controllers.delete(id);
        }
      },

      async cancelTab(id) {
        // Only this tab's query: other tabs and dashboards keep running. The
        // "partial" label comes from the result, once DuckDB confirms the stop.
        track('query.cancel');
        patchRuntime(set, id, { stopping: true });
        controllers.get(id)?.abort();
      },

      async forceStop() {
        // Terminating the worker ends every running query, in every tab; each
        // one's `runTab` then lands in its error branch.
        track('query.force_stop');
        await useDatasetStore.getState().forceRestart();
      },

      clearAll() {
        set({ tabs: [], activeId: null, runtime: {} });
      },
    }),
    {
      name: 'workbench-tabs',
      // Only the SQL the user wrote. Results — which are their data — are never
      // written to disk by this store.
      partialize: (state) => ({
        tabs: state.tabs,
        activeId: state.activeId,
      }),
      onRehydrateStorage: () => (state) => {
        // Restored tabs have no runtime; give each one a clean idle slot so the
        // UI never has to guard against a missing entry.
        if (!state) return;
        state.runtime = Object.fromEntries(state.tabs.map((tab) => [tab.id, IDLE]));
      },
    },
  ),
);

function patchRuntime(
  set: (partial: (state: TabsState) => Partial<TabsState>) => void,
  id: string,
  patch: Partial<TabRuntime>,
): void {
  set((state) => ({
    runtime: { ...state.runtime, [id]: { ...(state.runtime[id] ?? IDLE), ...patch } },
  }));
}

function tableNames(): string[] {
  return useDatasetStore.getState().datasets.map((dataset) => dataset.table);
}

/** "Query 1", "Query 2", … skipping names already taken. */
export function nextTabName(tabs: QueryTab[]): string {
  const taken = new Set(tabs.map((tab) => tab.name));
  for (let n = 1; ; n++) {
    const candidate = `Query ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The runtime for a tab, never undefined. */
export function runtimeFor(state: TabsState, id: string | null): TabRuntime {
  return (id && state.runtime[id]) || IDLE;
}
