"""Dense FRIDA inference for the internal library network."""
import asyncio
import base64
import gc
import json
import os
from time import perf_counter
from contextlib import asynccontextmanager, closing

import anyio
import pypdfium2 as pdfium
import torch
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sentence_transformers import SentenceTransformer


class InferenceQueue:
    def __init__(self):
        self.ready = asyncio.Condition()
        self.running = False
        self.queries = 0

    @asynccontextmanager
    async def slot(self, query=False):
        async with self.ready:
            self.queries += int(query)
            try:
                await self.ready.wait_for(lambda: not self.running and (query or not self.queries))
                self.running = True
            finally:
                self.queries -= int(query)
                self.ready.notify_all()
        try:
            yield
        finally:
            async with self.ready:
                self.running = False
                self.ready.notify_all()


@asynccontextmanager
async def lifespan(app):
    device = os.environ.get("FRIDA_DEVICE", "cuda")
    if device not in ("cpu", "cuda"):
        raise ValueError("FRIDA_DEVICE must be cpu or cuda")
    if device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA unavailable; start FRIDA with the CPU Compose overlay")
    app.state.device = device
    app.state.cuda_available = torch.cuda.is_available()
    app.state.model_device = None
    app.state.model = None
    app.state.generation = 0
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None)
queue = InferenceQueue()


@app.get("/health")
async def health():
    return {"status": "ready", "device": app.state.model_device or app.state.device,
            "cudaAvailable": app.state.cuda_available, "loaded": app.state.model is not None}


def release_model():
    app.state.model = None
    gc.collect()
    if app.state.model_device == "cuda":
        torch.cuda.empty_cache()
    app.state.model_device = None


@app.post("/unload")
async def unload():
    app.state.generation += 1
    if queue.running:
        return {"pending": True}
    async with queue.slot(query=True):
        await anyio.to_thread.run_sync(release_model)
    return {"pending": False}


class Texts(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=16)
    query: bool = False


def requested_device(request):
    device = request.headers.get("x-frida-device", app.state.device)
    if device == "auto":
        return "cuda" if app.state.cuda_available else "cpu"
    if device not in ("cpu", "cuda"):
        raise HTTPException(400, "Invalid FRIDA device")
    if device == "cuda" and not app.state.cuda_available:
        raise HTTPException(503, "CUDA unavailable")
    return device


def encode(items, query, device):
    if app.state.model_device is not None and app.state.model_device != device:
        release_model()
    if app.state.model is None:
        dtype = torch.float32 if device == "cpu" else torch.bfloat16
        app.state.model = SentenceTransformer(os.environ.get("FRIDA_MODEL_DIR", "/model"), device=device,
                                             local_files_only=True, model_kwargs={"dtype": dtype})
        app.state.model_device = device
    method = app.state.model.encode_query if query else app.state.model.encode_document
    vectors = method(items, batch_size=1, normalize_embeddings=True, show_progress_bar=False)
    return [base64.b64encode(v.astype("<f4").tobytes()).decode("ascii") for v in vectors]


@app.post("/text")
async def text(body: Texts, response: Response, request: Request):
    if any(len(t) > 16000 for t in body.texts):
        raise HTTPException(413)
    device = requested_device(request)
    if not body.query and len(body.texts) > 1:
        return stream_vectors(len(body.texts), lambda i: encode([body.texts[i]], False, device)[0], app.state.generation)
    async with inference_slot(response, query=body.query):
        return await anyio.to_thread.run_sync(encode, body.texts, body.query, device)


@asynccontextmanager
async def inference_slot(response: Response | None = None, *, query=False, generation=None):
    received = perf_counter()
    if generation is None:
        generation = app.state.generation
    async with queue.slot(query):
        if generation != app.state.generation:
            raise HTTPException(503, "Model unloaded")
        started = perf_counter()
        try:
            yield
            finished = perf_counter()
        finally:
            if generation != app.state.generation:
                await anyio.to_thread.run_sync(release_model)
    if response is not None:
        response.headers["Server-Timing"] = (
            f"queue;dur={(started-received)*1000:.2f}, encode;dur={(finished-started)*1000:.2f}"
        )


def page_vector(page, device):
    bitmap = page.render(scale=1000 / max(page.get_size()))
    try:
        return encode([bitmap.to_pil().convert("RGB")], False, device)[0]
    finally:
        bitmap.close()


def page_count(data):
    with closing(pdfium.PdfDocument(data)) as doc:
        if len(doc) > 256:
            raise HTTPException(413, "PDF exceeds 256 pages")
        return len(doc)


def single_page(data, i, device):
    with closing(pdfium.PdfDocument(data)) as doc, closing(doc[i]) as page:
        return page_vector(page, device)


def stream_vectors(count, vector_at, generation):
    async def items():
        yield "["
        for i in range(count):
            try:
                async with inference_slot(generation=generation):
                    vector = await anyio.to_thread.run_sync(vector_at, i)
            except HTTPException as error:
                if error.status_code == 503 and generation != app.state.generation:
                    return  # An incomplete array cannot be committed as a complete index.
                raise
            yield ("," if i else "") + json.dumps(vector)
        yield "]"

    return StreamingResponse(items(), media_type="application/json")


@app.post("/pdf")
async def pdf(request: Request):
    device = requested_device(request)
    generation = app.state.generation
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > 64 * 1024 * 1024:
            raise HTTPException(413)
        data.extend(chunk)
    payload = bytes(data)
    async with inference_slot(generation=generation):
        pages = await anyio.to_thread.run_sync(page_count, payload)
    return stream_vectors(pages, lambda i: single_page(payload, i, device), generation)
