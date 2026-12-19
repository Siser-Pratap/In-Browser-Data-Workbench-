import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

/** The frame for the pages an account email links to. */
export function AccountPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto min-h-full w-full max-w-sm p-6">
      <Link
        href="/"
        className="mb-4 inline-flex items-center gap-1 text-xs text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
      >
        <ArrowLeft className="size-3" /> Workbench
      </Link>
      <h1 className="text-lg font-semibold">{title}</h1>
      <div className="mt-4 text-sm">{children}</div>
    </div>
  );
}
