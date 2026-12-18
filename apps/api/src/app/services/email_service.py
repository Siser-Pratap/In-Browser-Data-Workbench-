"""Outbound email.

Sent over SMTP when `SMTP_HOST` is set (any provider speaks it: SES, Resend,
Postmark, Mailgun...). Without it nothing can be delivered: in development the
link is logged so the flows still work by hand, and elsewhere a warning says
that verification and password reset are unavailable.
"""

from __future__ import annotations

import asyncio
import logging
import smtplib
from collections import deque
from email.message import EmailMessage

logger = logging.getLogger("app.email")

# Undelivered messages kept for tests and local development. Bounded, and only
# kept when there is no mail server: they hold live sign-in tokens.
_OUTBOX_SIZE = 20


class EmailService:
    def __init__(
        self,
        frontend_base_url: str,
        *,
        smtp_host: str = "",
        smtp_port: int = 587,
        smtp_username: str = "",
        smtp_password: str = "",
        smtp_from: str = "",
        smtp_starttls: bool = True,
        log_links: bool = False,
    ) -> None:
        self.frontend_base_url = frontend_base_url.rstrip("/")
        self.smtp_host = smtp_host
        self.smtp_port = smtp_port
        self.smtp_username = smtp_username
        self.smtp_password = smtp_password
        self.smtp_from = smtp_from or (f"no-reply@{smtp_host}" if smtp_host else "")
        self.smtp_starttls = smtp_starttls
        self.log_links = log_links
        # Tests inspect this instead of a real inbox.
        self.sent: deque[dict] = deque(maxlen=_OUTBOX_SIZE)

    @property
    def configured(self) -> bool:
        return bool(self.smtp_host)

    def _send(self, to: str, subject: str, body: str) -> None:
        if not self.configured:
            self.sent.append({"to": to, "subject": subject, "body": body})
            if self.log_links:
                logger.info("email.not_sent", extra={"to": to, "subject": subject, "body": body})
            else:
                logger.warning(
                    "email.not_configured",
                    extra={"to": to, "subject": subject},
                )
            return

        message = EmailMessage()
        message["From"] = self.smtp_from
        message["To"] = to
        message["Subject"] = subject
        message.set_content(body)
        try:
            # Off the event loop: an SMTP exchange takes a network round trip
            # or several, and the request that triggered it shouldn't wait.
            asyncio.get_running_loop().run_in_executor(None, self._deliver, message)
        except RuntimeError:  # no running loop (scripts, sync callers)
            self._deliver(message)

    def _deliver(self, message: EmailMessage) -> None:
        try:
            with smtplib.SMTP(self.smtp_host, self.smtp_port, timeout=20) as smtp:
                if self.smtp_starttls:
                    smtp.starttls()
                if self.smtp_username:
                    smtp.login(self.smtp_username, self.smtp_password)
                smtp.send_message(message)
            logger.info("email.sent", extra={"to": message["To"], "subject": message["Subject"]})
        except Exception:  # noqa: BLE001 — log, never take the request down
            logger.exception(
                "email.failed", extra={"to": message["To"], "subject": message["Subject"]}
            )

    def send_verification(self, to: str, token: str) -> None:
        link = f"{self.frontend_base_url}/verify-email?token={token}"
        self._send(to, "Verify your email", f"Confirm your account: {link}")

    def send_password_reset(self, to: str, token: str) -> None:
        link = f"{self.frontend_base_url}/reset-password?token={token}"
        self._send(to, "Reset your password", f"Reset your password: {link}")
