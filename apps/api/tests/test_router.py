import json

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app

USAGE = {"input_tokens": 100, "output_tokens": 50}


def make_client(settings: Settings, model_text: str) -> TestClient:
    """App with the model call stubbed to stream `model_text`."""
    app = create_app(settings)

    async def fake_stream_model(system: str, user_message: str, user_id: str):
        app.state.ai_service.budget.check(user_id)
        for chunk in [model_text[i : i + 20] for i in range(0, len(model_text), 20)]:
            yield {"type": "delta", "text": chunk}
        app.state.ai_service.budget.record(user_id, sum(USAGE.values()))
        yield {"type": "usage", "usage": USAGE}

    app.state.ai_service._stream_model = fake_stream_model
    return TestClient(app)


def sse_events(body: str) -> list[dict]:
    return [
        json.loads(line[len("data: ") :])
        for line in body.splitlines()
        if line.startswith("data: ")
    ]


BODY = {
    "question": "total amount by region",
    "tables": [
        {
            "name": "sales",
            "columns": [
                {"name": "region", "type": "VARCHAR"},
                {"name": "amount", "type": "DOUBLE"},
            ],
        }
    ],
}


def test_healthz(settings):
    client = make_client(settings, "")
    assert client.get("/healthz").json() == {"status": "ok"}


def test_sql_endpoint_streams_and_validates(settings):
    text = "```sql\nSELECT region, SUM(amount) AS total FROM sales GROUP BY 1\n```\nSums it."
    client = make_client(settings, text)
    response = client.post("/api/v1/ai/sql", json=BODY)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")

    events = sse_events(response.text)
    types = [e["type"] for e in events]
    assert "delta" in types
    sql_event = next(e for e in events if e["type"] == "sql")
    assert "SELECT region" in sql_event["sql"]
    assert sql_event["explanation"] == "Sums it."
    assert sql_event["corrected"] is False
    assert events[-1] == {"type": "done", "usage": USAGE}


def test_sql_endpoint_surfaces_clarification(settings):
    client = make_client(settings, "CLARIFY: Which amount column do you mean?")
    events = sse_events(client.post("/api/v1/ai/sql", json=BODY).text)
    clarification = next(e for e in events if e["type"] == "clarification")
    assert clarification["question"] == "Which amount column do you mean?"
    assert not any(e["type"] == "sql" for e in events)


def test_invalid_sql_without_successful_correction_errors(settings, monkeypatch):
    client = make_client(settings, "```sql\nDROP TABLE sales\n```\nOops.")

    async def fake_correct(*args, **kwargs):
        from app.ai.parsing import parse_response

        return parse_response("```sql\nDROP TABLE sales\n```\nStill bad."), USAGE

    client.app.state.ai_service._correct = fake_correct
    events = sse_events(client.post("/api/v1/ai/sql", json=BODY).text)
    error = next(e for e in events if e["type"] == "error")
    assert error["code"] == "validation_failed"


def test_missing_model_server_returns_503(sales_table):
    settings = Settings(llm_base_url="", _env_file=None)
    client = make_client(settings, "")
    assert client.post("/api/v1/ai/sql", json=BODY).status_code == 503


def test_budget_exhaustion_returns_429(settings):
    client = make_client(settings, "irrelevant")
    client.app.state.ai_service.budget.record(
        "anonymous:testclient", settings.ai_daily_token_budget
    )
    response = client.post("/api/v1/ai/sql", json=BODY)
    assert response.status_code == 429
    assert "budget" in response.json()["detail"].lower()


def test_explain_endpoint_streams_plaintext(settings):
    client = make_client(settings, "This query counts rows per region.")
    body = {"sql": "SELECT region, COUNT(*) FROM sales GROUP BY 1", "tables": BODY["tables"]}
    events = sse_events(client.post("/api/v1/ai/sql/explain", json=body).text)
    explanation = next(e for e in events if e["type"] == "explanation")
    assert explanation["text"] == "This query counts rows per region."


@pytest.mark.parametrize("path", ["/api/v1/ai/sql", "/api/v1/ai/sql/fix", "/api/v1/ai/sql/explain"])
def test_endpoints_reject_invalid_bodies(settings, path):
    client = make_client(settings, "")
    assert client.post(path, json={}).status_code == 422


# -- server fallback for the browser's model -----------------------------------


def _fake_model_server(app, handler):
    import httpx

    from app.ai import llm

    app.state.ai_service.client = llm.LocalModelClient(
        "http://llm.test/v1", transport=httpx.MockTransport(handler)
    )


def test_status_reports_whether_a_model_server_is_configured(settings):
    with TestClient(create_app(settings)) as c:
        assert c.get("/api/v1/ai/status").json() == {
            "available": True,
            "model": settings.ai_model,
        }
    off = Settings(llm_base_url="", _env_file=None)
    with TestClient(create_app(off)) as c:
        assert c.get("/api/v1/ai/status").json() == {"available": False, "model": None}


def test_complete_proxies_one_completion(settings):
    import httpx

    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(json.loads(request.content))
        return httpx.Response(200, json={
            "choices": [{"message": {"content": "SELECT COUNT(*) FROM sales"}}],
            "usage": {"prompt_tokens": 40, "completion_tokens": 8},
        })

    app = create_app(settings)
    with TestClient(app) as c:
        _fake_model_server(app, handler)
        resp = c.post("/api/v1/ai/complete", json={
            "messages": [
                {"role": "system", "content": "Write DuckDB SQL."},
                {"role": "user", "content": "How many sales?"},
            ],
            "max_tokens": 64,
        })
    assert resp.status_code == 200
    assert resp.json() == {
        "text": "SELECT COUNT(*) FROM sales",
        "usage": {"input_tokens": 40, "output_tokens": 8},
    }
    assert seen["messages"][0] == {"role": "system", "content": "Write DuckDB SQL."}
    assert seen["messages"][1] == {"role": "user", "content": "How many sales?"}
    assert seen["max_tokens"] == 64


def test_complete_reports_an_unreachable_model_server(settings):
    import httpx

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    app = create_app(settings)
    with TestClient(app) as c:
        _fake_model_server(app, handler)
        resp = c.post("/api/v1/ai/complete", json={
            "messages": [{"role": "user", "content": "hi"}],
        })
    assert resp.status_code == 502
    assert resp.json()["detail"] == "The model server is not reachable."


def test_complete_without_a_model_server_is_503():
    app = create_app(Settings(llm_base_url="", _env_file=None))
    with TestClient(app) as c:
        resp = c.post("/api/v1/ai/complete", json={
            "messages": [{"role": "user", "content": "hi"}],
        })
    assert resp.status_code == 503
