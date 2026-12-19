'use client';

import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Cpu,
  Loader2,
  MessageCircleQuestion,
  Send,
  Server,
  X,
} from 'lucide-react';

import { Button } from '@/components/ui/Button';
import type { AskStage } from '@/lib/ask/pipeline';
import { useAskStore, type AskItem } from '@/stores/ask';
import { useCatalogStore } from '@/stores/catalog';
import { useTabsStore } from '@/stores/tabs';
import { useUiStore } from '@/stores/ui';

const STAGES: Record<AskStage, string> = {
  'writing-sql': 'Writing the query…',
  running: 'Running it on your data…',
  retrying: 'Fixing the query…',
  answering: 'Writing the answer…',
};

/**
 * Plain-English questions, one-sentence answers.
 *
 * Made for people who don't write SQL: the answer comes first, the rules the
 * model applied are stated so they can be checked, and the query sits behind
 * "Show query" for anyone who wants to verify it.
 */
export function AskPanel({ onClose }: { onClose: () => void }) {
  const options = useAskStore((state) => state.options);
  const choice = useAskStore((state) => state.choice);
  const busy = useAskStore((state) => state.busy);
  const stage = useAskStore((state) => state.stage);
  const progress = useAskStore((state) => state.progress);
  const items = useAskStore((state) => state.items);
  const init = useAskStore((state) => state.init);
  const choose = useAskStore((state) => state.choose);
  const ask = useAskStore((state) => state.ask);
  const clear = useAskStore((state) => state.clear);
  const tables = useCatalogStore((state) => state.tables);

  const [question, setQuestion] = useState('');
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [items, stage, progress]);

  function submit(text: string) {
    if (!text.trim() || busy || !choice) return;
    setQuestion('');
    void ask(text.trim());
  }

  return (
    <aside
      className="flex w-[26rem] shrink-0 flex-col border-l border-[var(--color-border)] bg-[var(--color-surface)]"
      aria-label="Ask your data"
    >
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-3">
        <MessageCircleQuestion className="size-3.5 text-[var(--color-accent)]" />
        <span className="text-xs font-semibold">Ask your data</span>
        <div className="ml-auto flex items-center gap-1">
          {choice && (
            <Button size="sm" onClick={() => choose(null)} title="Choose where the model runs">
              {choice === 'browser' ? 'On this device' : 'On the server'}
            </Button>
          )}
          {items.length > 0 && (
            <Button size="sm" onClick={clear}>
              Clear
            </Button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-raised)] hover:text-[var(--color-ink)]"
            aria-label="Close Ask your data"
          >
            <X className="size-4" />
          </button>
        </div>
      </header>

      <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {!options && (
          <p className="flex items-center gap-1.5 text-xs text-[var(--color-ink-muted)]">
            <Loader2 className="size-3 animate-spin" /> Checking where a model can run…
          </p>
        )}

        {options && !choice && <ModelChooser />}

        {options && choice && items.length === 0 && (
          <div className="space-y-2 text-xs text-[var(--color-ink-muted)]">
            <p>
              Ask a question in plain English. The model writes a SQL query, your browser runs
              it, and you get the answer in a sentence.
            </p>
            <p>
              Example: “How many customers earn more than ₹30,000 a year, and what is the total
              if each gets a bonus of 20% of their yearly salary?”
            </p>
            {tables.length === 0 && (
              <p className="text-[var(--color-warn)]">
                Load a file first — there are no tables yet.
              </p>
            )}
          </div>
        )}

        {items.map((item) => (
          <AskRow key={item.id} item={item} />
        ))}

        {progress && (
          <div className="space-y-1 text-xs text-[var(--color-ink-muted)]">
            <p>Loading the model into this browser (first time only)…</p>
            <div className="h-1.5 overflow-hidden rounded bg-[var(--color-canvas)]">
              <div
                className="h-full bg-[var(--color-accent)]"
                style={{ width: `${Math.round(progress.fraction * 100)}%` }}
              />
            </div>
            <p className="truncate" title={progress.text}>
              {progress.text}
            </p>
          </div>
        )}
        {busy && !progress && (
          <p className="flex items-center gap-1.5 text-xs text-[var(--color-ink-muted)]">
            <Loader2 className="size-3 animate-spin" />{' '}
            {stage ? STAGES[stage] : 'Reading your tables…'}
          </p>
        )}
      </div>

      <form
        className="flex shrink-0 gap-1.5 border-t border-[var(--color-border)] p-2"
        onSubmit={(event) => {
          event.preventDefault();
          submit(question);
        }}
      >
        <input
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder={
            tables.length === 0 ? 'Load a file first…' : 'How many orders were placed in March?'
          }
          aria-label="Your question"
          disabled={tables.length === 0 || !choice}
          className="w-full rounded border border-[var(--color-border)] bg-[var(--color-canvas)] px-2 py-1.5 text-xs focus-visible:border-[var(--color-accent)] focus-visible:outline-none disabled:opacity-50"
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          icon={
            busy ? <Loader2 className="size-3 animate-spin" /> : <Send className="size-3" />
          }
          disabled={busy || !question.trim() || tables.length === 0 || !choice}
        >
          Ask
        </Button>
      </form>
    </aside>
  );
}

function ModelChooser() {
  const options = useAskStore((state) => state.options)!;
  const choose = useAskStore((state) => state.choose);

  return (
    <div className="space-y-2">
      <p className="text-xs text-[var(--color-ink-muted)]">
        Choose where the language model runs. No outside AI service is used either way.
      </p>

      <ChoiceCard
        icon={<Cpu className="size-4" />}
        title="On this device"
        recommended
        available={options.browser.ok}
        unavailableReason={options.browser.ok ? null : options.browser.reason}
        onPick={() => choose('browser')}
      >
        Your data never leaves this browser. The first use downloads a model of about 1 GB,
        which the browser keeps for next time.
      </ChoiceCard>

      <ChoiceCard
        icon={<Server className="size-4" />}
        title="On the workbench server"
        available={options.server.ok}
        unavailableReason={options.server.ok ? null : options.server.reason}
        onPick={() => choose('server')}
      >
        Works on any device. Your question, column names, a few example values and query results
        are sent to this workbench&apos;s own server.
      </ChoiceCard>

      {!options.browser.ok && !options.server.ok && (
        <p className="flex gap-1.5 text-xs text-[var(--color-danger)]">
          <AlertCircle className="mt-0.5 size-3 shrink-0" />
          No model can run here yet: this browser lacks WebGPU and no server model is set up.
        </p>
      )}
    </div>
  );
}

function ChoiceCard({
  icon,
  title,
  recommended = false,
  available,
  unavailableReason,
  onPick,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  recommended?: boolean;
  available: boolean;
  unavailableReason: string | null;
  onPick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      disabled={!available}
      className="block w-full space-y-1 rounded border border-[var(--color-border)] p-2.5 text-left text-xs enabled:hover:border-[var(--color-accent)] disabled:opacity-60"
    >
      <span className="flex items-center gap-1.5 font-semibold">
        {icon}
        {title}
        {recommended && available && (
          <span className="rounded bg-[var(--color-accent)]/15 px-1.5 text-[10px] font-normal text-[var(--color-accent)]">
            Recommended
          </span>
        )}
      </span>
      <span className="block text-[var(--color-ink-muted)]">{children}</span>
      {unavailableReason && (
        <span className="block text-[var(--color-warn)]">Unavailable: {unavailableReason}</span>
      )}
    </button>
  );
}

function AskRow({ item }: { item: AskItem }) {
  const openTab = useTabsStore((state) => state.openTab);
  const setView = useUiStore((state) => state.setView);
  const sql = item.result?.sql ?? item.error?.sql ?? null;

  function openInEditor() {
    if (!sql) return;
    openTab({ name: 'From a question', sql, run: true });
    setView('sql');
  }

  return (
    <div className="space-y-2">
      <p className="ml-auto w-fit max-w-[90%] rounded bg-[var(--color-surface-raised)] px-2 py-1.5 text-xs">
        {item.question}
      </p>

      {item.result && (
        <div className="space-y-2 rounded border border-[var(--color-border)] p-2.5">
          <p className="text-sm leading-snug" data-testid="ask-answer">
            {item.result.answer}
          </p>
          {item.result.rules && (
            <p className="text-xs text-[var(--color-ink-muted)]">
              <span className="font-medium">How I read it:</span> {item.result.rules}
            </p>
          )}
          <ResultTable columns={item.result.result.columns} rows={item.result.result.rows} />
          <p className="text-[10px] text-[var(--color-ink-muted)]">{item.result.model}</p>
        </div>
      )}

      {item.error && (
        <p className="flex gap-1.5 rounded border border-[var(--color-danger)]/40 p-2 text-xs text-[var(--color-danger)]">
          <AlertCircle className="mt-0.5 size-3 shrink-0" />
          {item.error.message}
        </p>
      )}

      {sql && (
        <details className="text-xs">
          <summary className="cursor-pointer text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]">
            Show query
          </summary>
          <pre className="mt-1 overflow-x-auto rounded bg-[var(--color-canvas)] p-2 font-mono text-[11px] whitespace-pre-wrap">
            {sql}
          </pre>
          <Button size="sm" className="mt-1" onClick={openInEditor}>
            Open in the SQL editor
          </Button>
        </details>
      )}
    </div>
  );
}

const PREVIEW_ROWS = 5;

function ResultTable({ columns, rows }: { columns: string[]; rows: unknown[][] }) {
  // A single number is already in the sentence; a table adds nothing.
  if (rows.length === 0 || (rows.length === 1 && columns.length === 1)) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[11px]">
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column}
                className="border-b border-[var(--color-border)] px-1 py-0.5 font-medium"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, PREVIEW_ROWS).map((row, index) => (
            <tr key={index}>
              {row.map((value, cell) => (
                <td key={cell} className="px-1 py-0.5 tabular-nums">
                  {formatCell(value)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > PREVIEW_ROWS && (
        <p className="mt-0.5 text-[10px] text-[var(--color-ink-muted)]">
          {rows.length - PREVIEW_ROWS} more rows — open the query to see them all.
        </p>
      )}
    </div>
  );
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number')
    return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (typeof value === 'bigint') return value.toLocaleString();
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}
