"""OAuth sign-in: account linking + provider registry.

The linking logic (`link_or_create`) is provider-agnostic and unit-tested. The
authlib-backed registry is built only for providers whose client id/secret are
configured, so the app runs fine with OAuth disabled.
"""

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.config import Settings
from ..db.models import OAuthAccount, RefreshToken, User
from .errors import AccountInactive, OAuthEmailUnverified


class OAuthService:
    async def link_or_create(
        self,
        db: AsyncSession,
        provider: str,
        provider_account_id: str,
        email: str | None,
        *,
        email_verified: bool = False,
    ) -> User:
        """Resolve an OAuth identity to a workbench user.

        1. Known (provider, account id) -> its user, if the account is active.
        2. Otherwise, an existing user with the same email -> link to it, but
           only when the provider has verified that email. Anyone can register
           a password account under someone else's address, so an email match
           alone proves nothing. If the existing account's own email was never
           verified, its password and sessions belong to whoever registered it,
           not necessarily to this person: they are removed before linking.
        3. Otherwise, create a new user and link. It counts as verified only if
           the provider verified the email.
        """
        account = (
            await db.execute(
                select(OAuthAccount).where(
                    OAuthAccount.provider == provider,
                    OAuthAccount.provider_account_id == provider_account_id,
                )
            )
        ).scalar_one_or_none()
        if account is not None:
            user = (
                await db.execute(select(User).where(User.id == account.user_id))
            ).scalar_one()
            _require_active(user)
            return user

        user: User | None = None
        if email:
            email = email.strip().lower()
            user = (
                await db.execute(select(User).where(User.email == email))
            ).scalar_one_or_none()

        if user is not None:
            _require_active(user)
            if not email_verified:
                raise OAuthEmailUnverified(
                    "An account already uses this email, and the provider has not "
                    "verified it. Sign in with your password, or verify the email "
                    "with the provider first."
                )
            if not user.is_verified:
                # Possibly registered by someone else with this person's
                # address: their password and sessions must not survive.
                user.password_hash = None
                await db.execute(
                    update(RefreshToken)
                    .where(RefreshToken.user_id == user.id)
                    .values(revoked=True)
                )
                user.is_verified = True
        else:
            user = User(
                email=email or f"{provider}:{provider_account_id}",
                is_verified=bool(email) and email_verified,
            )
            db.add(user)
            await db.flush()

        db.add(
            OAuthAccount(
                user_id=user.id,
                provider=provider,
                provider_account_id=provider_account_id,
                email=email,
            )
        )
        await db.commit()
        await db.refresh(user)
        return user


def _require_active(user: User) -> None:
    if not user.is_active or user.deleted_at is not None:
        raise AccountInactive("This account is disabled.")


def configured_providers(settings: Settings) -> dict[str, dict]:
    """Provider config for authlib, only for those with credentials present."""
    providers: dict[str, dict] = {}
    if settings.google_client_id and settings.google_client_secret:
        providers["google"] = {
            "client_id": settings.google_client_id,
            "client_secret": settings.google_client_secret,
            "server_metadata_url": "https://accounts.google.com/.well-known/openid-configuration",
            "client_kwargs": {"scope": "openid email profile"},
        }
    if settings.github_client_id and settings.github_client_secret:
        providers["github"] = {
            "client_id": settings.github_client_id,
            "client_secret": settings.github_client_secret,
            "access_token_url": "https://github.com/login/oauth/access_token",
            "authorize_url": "https://github.com/login/oauth/authorize",
            "api_base_url": "https://api.github.com/",
            "client_kwargs": {"scope": "read:user user:email"},
        }
    return providers
