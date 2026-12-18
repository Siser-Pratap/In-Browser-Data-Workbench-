'use client';

import { use, useState } from 'react';
import Link from 'next/link';

import { AccountPage } from '@/components/auth/AccountPage';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { resetPassword } from '@/lib/api/auth';

/** Where the reset email's link lands: choose a new password. */
export default function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = use(searchParams);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(
    token ? null : 'This link is missing its token. Open the link from the email again.',
  );

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!token) return;
    if (password !== confirm) {
      setError('The two passwords don’t match.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await resetPassword(token, password);
      setDone(true);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'This link has expired or was already used.',
      );
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AccountPage title="Password changed">
        <p role="status">
          Your password is changed, and every other session is signed out.{' '}
          <Link href="/" className="underline">
            Sign in to the workbench
          </Link>
        </p>
      </AccountPage>
    );
  }

  return (
    <AccountPage title="Choose a new password">
      <form className="space-y-3" onSubmit={(event) => void submit(event)}>
        <Field label="New password" hint="At least 8 characters.">
          {({ id, className }) => (
            <input
              id={id}
              className={className}
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
        </Field>
        <Field label="Repeat it">
          {({ id, className }) => (
            <input
              id={id}
              className={className}
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
          )}
        </Field>
        {error && (
          <p role="alert" className="text-xs text-[var(--color-danger)]">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" busy={busy} disabled={!token}>
          Change password
        </Button>
      </form>
    </AccountPage>
  );
}
