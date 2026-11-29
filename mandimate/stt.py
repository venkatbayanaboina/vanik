"""Optional server-side speech-to-text.

The web app's default is the browser's own speech recognition (Web Speech API
with lang "te-IN" in Chrome), which needs no key. For other browsers, or to
compare engines, the server can transcribe through any OpenAI-compatible
`/audio/transcriptions` endpoint:

  MANDIMATE_STT_BASE_URL   e.g. https://api.openai.com/v1
  MANDIMATE_STT_API_KEY
  MANDIMATE_STT_MODEL      e.g. a Whisper-family model
  MANDIMATE_STT_LANGUAGE   ISO-639-1 code, default "te"

How well each engine handles Telugu market speech in noise is exactly what
docs/evaluation.md asks you to measure; nothing here assumes one is good.
"""

from __future__ import annotations

import os
import time

import httpx

from mandimate.speech import SpeechError, Transcript


class Transcriber:
    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        language: str = "te",
        client: httpx.Client | None = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.language = language
        self.client = client or httpx.Client(timeout=30.0)

    @classmethod
    def from_env(cls) -> Transcriber | None:
        url = os.environ.get("MANDIMATE_STT_BASE_URL", "")
        key = os.environ.get("MANDIMATE_STT_API_KEY", "")
        model = os.environ.get("MANDIMATE_STT_MODEL", "")
        if not (url and key and model):
            return None
        return cls(url, key, model, os.environ.get("MANDIMATE_STT_LANGUAGE", "te"))

    name = "openai-compatible"

    def transcribe(
        self, audio: bytes, filename: str, content_type: str, language: str | None = None
    ) -> Transcript:
        started = time.monotonic()
        try:
            resp = self.client.post(
                f"{self.base_url}/audio/transcriptions",
                headers={"Authorization": f"Bearer {self.api_key}"},
                data={"model": self.model, "language": (language or self.language)[:2]},
                files={"file": (filename, audio, content_type)},
            )
            resp.raise_for_status()
        except httpx.HTTPError as exc:
            raise SpeechError(
                f"stt: {exc}", "The speech service had a problem. Please type."
            ) from exc
        return Transcript(
            str(resp.json().get("text", "")).strip(),
            None,
            self.name,
            int((time.monotonic() - started) * 1000),
        )
