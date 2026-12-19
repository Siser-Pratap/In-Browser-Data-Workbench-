from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app

from .conftest import database_url


@pytest.fixture
def client():
    settings = Settings(
        llm_base_url="http://llm.test/v1",
        database_url=database_url(),
        db_auto_create=True,
        cookie_secure=False,
        jwt_secret="test-secret",
        rate_limit_auth_per_minute=3,
        _env_file=None,
    )
    app = create_app(settings)
    with TestClient(app) as c:
        yield c


def test_auth_endpoint_rate_limited_with_retry_after(client, monkeypatch):
    # 3 allowed per minute; the 4th trips the limiter. The windows are fixed
    # minutes, so pin the clock: requests straddling a minute boundary would
    # otherwise land in two windows and never trip it.
    from app.core import ratelimit

    monkeypatch.setattr(ratelimit, "time", SimpleNamespace(time=lambda: 1_800_000_010.0))
    payload = {"email": "nobody@example.com", "password": "whatever12"}
    statuses = [client.post("/api/v1/auth/login", json=payload).status_code for _ in range(4)]
    assert statuses[:3] == [401, 401, 401]  # wrong creds, but allowed through
    limited = client.post("/api/v1/auth/login", json=payload)
    assert limited.status_code == 429
    assert int(limited.headers["Retry-After"]) >= 0
    assert limited.json()["status"] == 429


def test_non_auth_endpoints_not_limited_by_auth_bucket(client):
    # The generous default bucket doesn't trip on a handful of health checks.
    for _ in range(10):
        assert client.get("/healthz").status_code == 200


def test_the_default_limit_actually_applies_to_the_expensive_endpoints():
    """`rate_limit_default_per_minute` was dead config: every call site passed
    `auth=True`, so setting it had no effect anywhere."""
    settings = Settings(
        llm_base_url="",
        database_url=database_url(),
        db_auto_create=True,
        jwt_secret="test-secret",
        rate_limit_default_per_minute=2,
        _env_file=None,
    )
    app = create_app(settings)
    with TestClient(app) as c:
        body = {"question": "q", "tables": [{"name": "t", "columns": []}]}
        # AI is unconfigured here, so these 503 — but they must still be counted.
        assert c.post("/api/v1/ai/sql", json=body).status_code == 503
        assert c.post("/api/v1/ai/sql", json=body).status_code == 503
        limited = c.post("/api/v1/ai/sql", json=body)
        assert limited.status_code == 429
        assert "Retry-After" in limited.headers


def test_stale_windows_are_evicted_instead_of_accumulating():
    """One entry per client IP, never released, is an unbounded leak."""
    from app.core.ratelimit import RateLimiter

    limiter = RateLimiter(max_tracked_keys=10)
    # Entries from a window that has already closed carry no information.
    limiter._hits.update({f"old:{i}": (1, 0) for i in range(50)})
    limiter.check("current", limit=100)

    assert len(limiter._hits) <= 11
    assert "current" in limiter._hits


@pytest.mark.parametrize(
    ("path", "payload"),
    [
        ("/api/v1/auth/verify-email", {"token": "x"}),
        ("/api/v1/auth/password/reset", {"token": "x", "password": "whatever12"}),
    ],
)
def test_token_guessing_endpoints_are_limited(client, path, payload):
    statuses = [client.post(path, json=payload).status_code for _ in range(5)]
    assert 429 in statuses


def test_refresh_is_limited_in_its_own_bucket():
    settings = Settings(
        llm_base_url="http://llm.test/v1",
        database_url=database_url(),
        db_auto_create=True,
        cookie_secure=False,
        jwt_secret="test-secret",
        rate_limit_auth_per_minute=3,
        rate_limit_default_per_minute=5,
        _env_file=None,
    )
    with TestClient(create_app(settings)) as c:
        statuses = [c.post("/api/v1/auth/refresh").status_code for _ in range(7)]
        assert statuses[:5].count(429) == 0
        assert 429 in statuses[5:]
        # Sign-in still works: refreshes don't use up the sign-in bucket.
        login = c.post(
            "/api/v1/auth/login", json={"email": "a@example.com", "password": "whatever12"}
        )
        assert login.status_code == 401


def test_signed_out_ai_callers_are_not_bucketed_by_a_header(client):
    from app.core.deps import optional_user_id

    class Req:
        def __init__(self, host):
            self.client = type("C", (), {"host": host})()

    import asyncio

    settings = client.app.state.settings
    first = asyncio.run(optional_user_id(Req("10.0.0.1"), settings, None))
    second = asyncio.run(optional_user_id(Req("10.0.0.2"), settings, None))
    assert first == "anonymous:10.0.0.1"
    assert first != second
