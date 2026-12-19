"""The self-hosted model client: message translation, streaming, errors."""

import json

import httpx
import pytest

from app.ai import llm


def test_conversation_translates_to_openai_messages():
    contents = [
        llm.user_text("top region?"),
        {
            "role": "model",
            "parts": [
                {"text": "Let me check."},
                {"function_call": {"id": "c1", "name": "run_sql", "args": {"sql": "SELECT 1"}}},
            ],
        },
        {"role": "user", "parts": [llm.function_response_part("c1", "run_sql", [1])]},
    ]
    messages = llm.to_openai_messages("be brief", contents)

    assert messages[0] == {"role": "system", "content": "be brief"}
    assert messages[1] == {"role": "user", "content": "top region?"}
    assert messages[2]["role"] == "assistant"
    assert messages[2]["tool_calls"][0]["function"] == {
        "name": "run_sql",
        "arguments": json.dumps({"sql": "SELECT 1"}),
    }
    assert messages[3] == {
        "role": "tool",
        "tool_call_id": "c1",
        "name": "run_sql",
        "content": json.dumps({"result": [1]}),
    }


def test_request_body_carries_schema_or_tools():
    schema = {"type": "object"}
    body = llm.request_body(
        "m", [], llm.generation_config(system_instruction="s", max_output_tokens=9,
                                       output_schema=schema), stream=False
    )
    assert body["response_format"]["json_schema"]["schema"] == schema
    assert "tools" not in body

    tools = [{"name": "run_sql", "description": "d", "input_schema": schema}]
    wrap = llm.request_body(
        "m", [], llm.generation_config(system_instruction="s", max_output_tokens=9,
                                       tools=tools, force_no_tools=True), stream=True
    )
    assert wrap["tools"][0]["function"]["name"] == "run_sql"
    assert wrap["tool_choice"] == "none"
    assert wrap["stream_options"] == {"include_usage": True}


def _client(handler) -> llm.LocalModelClient:
    return llm.LocalModelClient("http://llm.test/v1", transport=httpx.MockTransport(handler))


async def test_generate_content_reads_text_and_usage():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={
            "choices": [{"message": {"role": "assistant", "content": "SELECT 1"}}],
            "usage": {"prompt_tokens": 12, "completion_tokens": 3},
        })

    config = llm.generation_config(system_instruction="s", max_output_tokens=50)
    response = await _client(handler).aio.models.generate_content(
        model="qwen", contents=[llm.user_text("q")], config=config
    )

    assert seen["url"] == "http://llm.test/v1/chat/completions"
    assert seen["body"]["model"] == "qwen"
    assert llm.text_of(response) == "SELECT 1"
    assert llm.usage_of(response) == {"input_tokens": 12, "output_tokens": 3}


async def test_stream_assembles_split_tool_calls():
    chunks = [
        {"choices": [{"delta": {"content": "Checking"}}]},
        {"choices": [{"delta": {"tool_calls": [
            {"index": 0, "id": "c1", "function": {"name": "run_sql", "arguments": '{"sq'}}
        ]}}]},
        {"choices": [{"delta": {"tool_calls": [
            {"index": 0, "function": {"arguments": 'l": "SELECT 1"}'}}
        ]}}]},
        {"choices": [], "usage": {"prompt_tokens": 5, "completion_tokens": 7}},
    ]
    body = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=body, headers={"content-type": "text/event-stream"})

    config = llm.generation_config(system_instruction="s", max_output_tokens=50)
    stream = await _client(handler).aio.models.generate_content_stream(
        model="qwen", contents=[llm.user_text("q")], config=config
    )
    responses = [r async for r in stream]

    assert llm.text_of(responses[0]) == "Checking"
    final = responses[-1]
    assert llm.function_calls_of(final) == [
        {"id": "c1", "name": "run_sql", "input": {"sql": "SELECT 1"}}
    ]
    assert llm.usage_of(final) == {"input_tokens": 5, "output_tokens": 7}
    assert llm.model_parts(final)["parts"][0]["function_call"]["args"] == {"sql": "SELECT 1"}


async def test_missing_model_maps_to_model_not_found():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"error": "model not found"})

    config = llm.generation_config(system_instruction="s", max_output_tokens=50)
    with pytest.raises(llm.APIError) as caught:
        await _client(handler).aio.models.generate_content(
            model="nope", contents=[llm.user_text("q")], config=config
        )
    assert llm.error_event(caught.value)["code"] == "model_not_found"


async def test_unreachable_server_is_reported_plainly():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    config = llm.generation_config(system_instruction="s", max_output_tokens=50)
    with pytest.raises(llm.APIError) as caught:
        await _client(handler).aio.models.generate_content(
            model="m", contents=[llm.user_text("q")], config=config
        )
    assert llm.error_event(caught.value)["message"] == "The model server is not reachable."
