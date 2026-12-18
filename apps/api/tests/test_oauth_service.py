"""Unit tests for the OAuth account-linking logic (no HTTP / provider needed)."""

import datetime as dt
import uuid

import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.security import hash_password
from app.db.base import Base
from app.db.models import OAuthAccount, RefreshToken, User
from app.services.errors import AccountInactive, OAuthEmailUnverified
from app.services.oauth_service import OAuthService


@pytest_asyncio.fixture
async def session():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    async with maker() as s:
        yield s
    await engine.dispose()


async def test_creates_verified_user_for_new_identity(session):
    user = await OAuthService().link_or_create(
        session, "google", "g-123", "new@example.com", email_verified=True
    )
    assert user.email == "new@example.com"
    assert user.is_verified is True
    assert user.password_hash is None


async def test_links_to_existing_user_by_email(session):
    existing = User(
        email="ada@example.com", password_hash=hash_password("pw12345678"), is_verified=True
    )
    session.add(existing)
    await session.commit()

    user = await OAuthService().link_or_create(
        session, "github", "gh-9", "ada@example.com", email_verified=True
    )
    assert user.id == existing.id
    linked = (await session.get(OAuthAccount, (await _only_oauth(session)).id))
    assert linked.provider == "github"


async def test_returns_same_user_for_known_identity(session):
    svc = OAuthService()
    first = await svc.link_or_create(session, "google", "g-1", "x@example.com")
    second = await svc.link_or_create(session, "google", "g-1", "x@example.com")
    assert first.id == second.id
    # No duplicate oauth account row.
    from sqlalchemy import func, select

    count = (await session.execute(select(func.count()).select_from(OAuthAccount))).scalar()
    assert count == 1


async def _only_oauth(session) -> OAuthAccount | None:
    return (await session.execute(select(OAuthAccount))).scalars().first()


# -- bug 13: linking must not hand over someone else's account -----------------


async def test_unverified_provider_email_does_not_link(session):
    existing = User(email="ada@example.com", password_hash=hash_password("pw12345678"))
    session.add(existing)
    await session.commit()

    with pytest.raises(OAuthEmailUnverified):
        await OAuthService().link_or_create(
            session, "github", "gh-9", "ada@example.com", email_verified=False
        )
    assert await _only_oauth(session) is None


async def test_linking_to_an_unverified_account_removes_its_password_and_sessions(session):
    # Someone registered with Ada's address and their own password...
    squatter = User(email="ada@example.com", password_hash=hash_password("attacker-pw1"))
    session.add(squatter)
    await session.flush()
    session.add(
        RefreshToken(
            user_id=squatter.id,
            family_id=uuid.uuid4(),
            token_hash="a" * 64,
            expires_at=dt.datetime.now(dt.UTC) + dt.timedelta(days=1),
        )
    )
    await session.commit()

    # ...then Ada signs in with Google, which has verified the address.
    user = await OAuthService().link_or_create(
        session, "google", "g-ada", "ada@example.com", email_verified=True
    )

    assert user.id == squatter.id
    assert user.password_hash is None
    assert user.is_verified is True
    token = (await session.execute(select(RefreshToken))).scalars().one()
    assert token.revoked is True


async def test_linking_keeps_the_password_of_a_verified_account(session):
    owner = User(
        email="ada@example.com", password_hash=hash_password("pw12345678"), is_verified=True
    )
    session.add(owner)
    await session.commit()

    user = await OAuthService().link_or_create(
        session, "google", "g-ada", "ada@example.com", email_verified=True
    )
    assert user.password_hash is not None


async def test_inactive_accounts_cannot_sign_in_with_oauth(session):
    svc = OAuthService()
    user = await svc.link_or_create(session, "google", "g-1", "x@example.com", email_verified=True)
    user.is_active = False
    await session.commit()

    with pytest.raises(AccountInactive):
        await svc.link_or_create(session, "google", "g-1", "x@example.com", email_verified=True)


async def test_new_user_is_verified_only_if_the_provider_verified_the_email(session):
    user = await OAuthService().link_or_create(
        session, "github", "gh-2", "new@example.com", email_verified=False
    )
    assert user.is_verified is False


# -- reading the provider's verification flag ----------------------------------


class _Resp:
    def __init__(self, data):
        self._data = data

    def json(self):
        return self._data


class _GitHub:
    def __init__(self, profile, emails):
        self._pages = {"user": profile, "user/emails": emails}

    async def get(self, path, token):
        return _Resp(self._pages[path])


async def test_google_email_verified_flag_is_read():
    from app.routers.oauth import _fetch_identity

    token = {"userinfo": {"sub": "1", "email": "a@example.com", "email_verified": False}}
    assert await _fetch_identity("google", None, token) == ("1", "a@example.com", False)
    token["userinfo"]["email_verified"] = True
    assert await _fetch_identity("google", None, token) == ("1", "a@example.com", True)


async def test_github_public_email_counts_only_if_verified():
    from app.routers.oauth import _fetch_identity

    client = _GitHub(
        {"id": 7, "email": "claimed@example.com"},
        [
            {"email": "claimed@example.com", "verified": False, "primary": False},
            {"email": "real@example.com", "verified": True, "primary": True},
        ],
    )
    assert await _fetch_identity("github", client, {}) == ("7", "real@example.com", True)

    unverified = _GitHub(
        {"id": 8, "email": "claimed@example.com"},
        [{"email": "claimed@example.com", "verified": False, "primary": True}],
    )
    assert await _fetch_identity("github", unverified, {}) == ("8", "claimed@example.com", False)
