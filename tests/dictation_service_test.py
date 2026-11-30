import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from dictation_service import DictationService, GIGAAM_FILES, REQUIRED_FILES, get_settings


class DictationModelsTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        config = patch.dict(os.environ, {"STORAGE_DIR": temporary.name, "WHISPER_MODEL": "large-v3"})
        config.start()
        self.addCleanup(config.stop)
        get_settings.cache_clear()
        self.addCleanup(get_settings.cache_clear)
        with patch("dictation_service.DictationWhisper"):
            self.service = DictationService()

    @staticmethod
    def write_model(path: Path):
        path.mkdir(parents=True)
        for name in REQUIRED_FILES:
            (path / name).write_bytes(b"fixture")

    async def test_download_then_preload_saved_model(self):
        with patch("dictation_service.download_model", side_effect=lambda _name, output_dir: self.write_model(Path(output_dir))):
            await self.service.download("turbo")
        self.assertIsNone(self.service.active)
        self.assertTrue(self.service.status()["models"][0]["installed"])
        self.service.persist("turbo")
        with patch.object(self.service, "warm") as warm:
            await self.service.preload()
        warm.assert_called_once_with("turbo")
        self.assertEqual(self.service.active, "turbo")

    async def test_failed_activation_restores_previous_model_and_selection(self):
        self.service.active = "quality"
        self.service.persist("quality")
        with patch.object(self.service, "warm", side_effect=[RuntimeError("load failed"), None]) as warm:
            with self.assertLogs("dictation_service", level="ERROR"):
                await self.service.activate("turbo")
        self.assertEqual([call.args for call in warm.call_args_list], [("turbo",), ("quality",)])
        self.assertEqual(self.service.active, "quality")
        self.assertEqual(json.loads(self.service.selection.read_text(encoding="utf-8")), {"model": "quality"})

    async def test_gigaam_requires_vad_and_tokenizers_before_selection(self):
        with patch("dictation_service.find_spec", return_value=object()):
            service = DictationService()
        model_dir = service.path("gigaam-v4")
        model_dir.mkdir()
        for name in GIGAAM_FILES:
            if name != "vad.ckpt":
                (model_dir / name).touch()
        self.assertFalse(service.status()["models"][-1]["installed"])
        (model_dir / "vad.ckpt").touch()
        service.persist("gigaam-v4")
        with patch.object(service, "warm") as warm:
            await service.preload()
        warm.assert_called_once_with("gigaam-v4")
        self.assertEqual(service.active, "gigaam-v4")

    async def test_gigaam_returns_formatted_speech_from_every_segment(self):
        self.service.gigaam = Mock()
        self.service.vad = Mock()
        segments = [SimpleNamespace(text=" Первая фраза."), SimpleNamespace(text="Вторая фраза. ")]
        self.service.gigaam.transcribe_longform.return_value = {"e2e": SimpleNamespace(segments=segments)}
        self.assertEqual(self.service.recognize(b"audio", "gigaam-v4"), "Первая фраза. Вторая фраза.")
        self.assertEqual(self.service.gigaam.transcribe_longform.call_args.kwargs["vad"], self.service.vad.speech_probs)


if __name__ == "__main__":
    unittest.main()
