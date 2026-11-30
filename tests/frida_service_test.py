import asyncio
import json
import os
import unittest
from io import BytesIO
from unittest.mock import patch

import numpy as np
import torch
from fastapi import Request, Response
from PIL import Image

import frida_service as service


class CpuModel:
    def __init__(self, path, *, device, local_files_only, model_kwargs):
        assert device == "cpu" and local_files_only and model_kwargs["dtype"] == torch.float32

    def encode_document(self, items, **kwargs):
        return np.ones((len(items), 2048), dtype=np.float32)

    encode_query = encode_document


class FridaServiceTest(unittest.IsolatedAsyncioTestCase):
    async def test_lazy_cpu_load_streamed_pdf_and_unload(self):
        with patch.dict(os.environ, {"FRIDA_DEVICE":"cpu"}), patch.object(service,"SentenceTransformer",CpuModel):
            async with service.lifespan(service.app):
                self.assertFalse((await service.health())["loaded"])
                image = Image.new("RGB",(200,100),"white")
                data = BytesIO()
                image.save(data,format="PDF",save_all=True,append_images=[image]*4)
                async def receive():
                    return {"type":"http.request","body":data.getvalue(),"more_body":False}

                resp = await service.pdf(Request({"type":"http","headers":[]},receive))
                parts = [part async for part in resp.body_iterator]
                self.assertEqual(len(json.loads("".join(parts))),5)
                self.assertTrue((await service.health())["loaded"])
                await service.unload()
                self.assertFalse((await service.health())["loaded"])
                await service.text(service.Texts(texts=["запрос"],query=True),Response(),Request({"type":"http","headers":[]}))
                self.assertTrue((await service.health())["loaded"])

    async def test_waiting_queries_run_before_background_and_cancel_cleanly(self):
        queue = service.InferenceQueue()
        order = []

        async def run(name, query=False):
            async with queue.slot(query):
                order.append(name)

        async with queue.slot():
            background = asyncio.create_task(run("next page"))
            query = asyncio.create_task(run("search", query=True))
            abandoned = asyncio.create_task(run("abandoned search", query=True))
            await asyncio.sleep(0)
            self.assertEqual(order, [])
            abandoned.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await abandoned

        await asyncio.wait_for(asyncio.gather(background, query), timeout=1)
        self.assertEqual(order, ["search", "next page"])
