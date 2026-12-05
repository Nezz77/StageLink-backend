import asyncio
import math
import time
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, SecretStr

EmbeddingModel = Literal["text-embedding-3-small", "text-embedding-3-large", "gemini-embedding-2"]
GEMINI_MODEL = "gemini-embedding-2"
MODELS = ("text-embedding-3-small", "text-embedding-3-large", GEMINI_MODEL)
DIMENSIONS = 256


class EmbeddingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    model: EmbeddingModel
    text: str = Field(min_length=1, max_length=2200)
    kind: Literal["listing", "brief"] | None = None


class EmbeddingResult(BaseModel):
    model: EmbeddingModel
    outcome: Literal["succeeded", "failed"]
    vector: list[float] | None
    latencyMs: int
    inputTokens: int | None


def read_openai_vector(payload: dict, model: EmbeddingModel) -> list[float] | None:
    if payload.get("model") != model:
        return None
    data = payload.get("data")
    if not isinstance(data, list) or len(data) != 1:
        return None
    item = data[0]
    if not isinstance(item, dict) or item.get("index") != 0:
        return None
    return normalize_vector(item.get("embedding"))


def normalize_vector(vector: object) -> list[float] | None:
    if not isinstance(vector, list) or len(vector) != DIMENSIONS:
        return None
    if any(type(value) not in (float, int) or not math.isfinite(value) for value in vector):
        return None
    norm = math.hypot(*vector)
    if norm == 0 or not math.isfinite(norm):
        return None
    return [value / norm for value in vector]


async def gemini_embedding(client: httpx.AsyncClient, body: EmbeddingRequest, key: SecretStr) -> list[float] | None:
    if body.kind == "listing":
        title, delimiter, description = body.text.partition("\n\n")
        text = f"title: {title} | text: {description}" if delimiter else f"title: none | text: {body.text}"
    else:
        text = f"task: search result | query: {body.text}"
    response = await client.post(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent",
        headers={"x-goog-api-key": key.get_secret_value()},
        json={"model": "models/gemini-embedding-2", "content": {"parts": [{"text": text}]}, "output_dimensionality": DIMENSIONS},
    )
    response.raise_for_status()
    payload = response.json()
    embedding = payload.get("embedding") if isinstance(payload, dict) else None
    return normalize_vector(embedding.get("values")) if isinstance(embedding, dict) else None


async def generate_embedding(
    client: httpx.AsyncClient, body: EmbeddingRequest, key: SecretStr,
) -> EmbeddingResult:
    started = time.monotonic()
    vector = None
    input_tokens = None
    try:
        async with asyncio.timeout(8):
            if body.model == GEMINI_MODEL:
                vector = await gemini_embedding(client, body, key)
            else:
                response = await client.post(
                    "https://api.openai.com/v1/embeddings",
                    headers={"Authorization": "Bearer " + key.get_secret_value()},
                    json={"model": body.model, "input": body.text, "dimensions": DIMENSIONS, "encoding_format": "float"},
                )
                response.raise_for_status()
                payload = response.json()
                if isinstance(payload, dict):
                    usage = payload.get("usage")
                    count = usage.get("prompt_tokens") if isinstance(usage, dict) else None
                    if type(count) is int and 0 <= count <= 2_147_483_647:
                        input_tokens = count
                    vector = read_openai_vector(payload, body.model)
    except (httpx.HTTPError, TimeoutError, ValueError, OverflowError):
        pass
    return EmbeddingResult(
        model=body.model, outcome="succeeded" if vector is not None else "failed",
        vector=vector, latencyMs=round((time.monotonic() - started) * 1000), inputTokens=input_tokens,
    )
