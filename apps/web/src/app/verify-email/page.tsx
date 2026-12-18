'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';

import { AccountPage } from '@/components/auth/AccountPage';
import { verifyEmail } from '@/lib/api/auth';

/** Where the verification email's link lands: confirms the address once. */
export default function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = use(searchParams);
  const [state, setState] = useState<'working' | 'done' | { error: string }>(() =>
    token ? 'working' : { error: 'This link is missing its token. Open the link from the email again.' },
  );

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    verifyEmail(token)
      .then(() => {
        if (!cancelled) setState('done');
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({
            error:
              error instanceof Error
                ? error.message
                : 'This link has expired or was already used.',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <AccountPage title="Verify your email">
      {state === 'working' && <p className="text-[var(--color-ink-muted)]">Checking the link…</p>}
      {state === 'done' && (
        <p role="status">
          Your email is confirmed.{' '}
          <Link href="/" className="underline">
            Back to the workbench
          </Link>
        </p>
      )}
      {typeof state === 'object' && (
        <p role="alert" className="text-[var(--color-danger)]">
          {state.error}
        </p>
      )}
    </AccountPage>
  );
}
