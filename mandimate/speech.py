"""Speech in and out: Sarvam AI (Indian-language speech APIs) by default.

Why a cloud API built for Indian languages (see docs/voice.md):
- Telugu market speech mixes Telugu and English; Sarvam's Saaras models are
  trained for Indian languages and code-mixing, and the vendor's phone needs
  no model download.
- `keyterms` biases recognition toward our vocabulary (vegetable names, "kilo").
- Its "transcribe" mode normalises spoken numbers to digits, which is exactly
  what billing needs.

Field names follow https://docs.sarvam.ai/api-reference/speech-to-text/transcribe
and https://docs.sarvam.ai/api-reference/text-to-speech/convert (read
2026-11-29). Run `uv run python -m mandimate.speech_check` with a key to verify
them against the live service.

Environment:
  SARVAM_API_KEY                 enables Sarvam speech-to-text and text-to-speech
  MANDIMATE_STT_MODEL            default saaras:v4
  MANDIMATE_STT_MODE             default transcribe (number normalisation)
  MANDIMATE_STT_LANGUAGE         default te-IN ("unknown" = auto-detect)
  MANDIMATE_TTS_MODEL            default bulbul:v4-flash
  MANDIMATE_TTS_SPEAKER_TE / _EN default kavitha_te_conversation / simran_en_customer
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import time
from collections import OrderedDict
from dataclasses import dataclass

import httpx

from mandimate.vocab import ITEMS

SARVAM_BASE = "https://api.sarvam.ai"
MAX_AUDIO_BYTES = 10 * 1024 * 1024  # the REST API is for clips under 30 s


class SpeechError(RuntimeError):
    """A speech provider call failed; `user_message` is safe to show the vendor."""

    def __init__(self, message: str, user_message: str, status: int | None = None):
        super().__init__(message)
        self.user_message = user_message
        self.status = status


@dataclass
class Transcript:
    text: str
    language: str | None
    provider: str
    elapsed_ms: int


def default_keyterms(category: str = "veg") -> list[str]:
    """Up to 50 terms (Sarvam limit) to bias recognition toward the shop's words:
    the shop type's Telugu names first, then the other products'."""
    terms: list[str] = ["కిలో", "కిలోలు", "గ్రాములు", "రూపాయలు", "కట్ట", "kilo", "grams"]
    first = [item for item in ITEMS if item.category == category]
    rest = [item for item in ITEMS if item.category != category]
    terms += [item.telugu for item in first]
    terms += [item.telugu for item in rest]
    terms += [item.english for item in first]
    seen: set[str] = set()
    unique = [t for t in terms if not (t in seen or seen.add(t))]
    return [t[:64] for t in unique[:50]]


def _error_from(resp: httpx.Response, what: str) -> SpeechError:
    try:
        detail = resp.json().get("error", {})
        code, message = detail.get("code", ""), detail.get("message", "")
    except ValueError:
        code, message = "", resp.text[:200]
    user = {
        401: "Speech service key is not valid.",
        402: "Speech credits are used up. Type the order, or top up the speech account.",
        403: "Speech service key is not valid.",
        429: "Too many requests to the speech service. Wait a moment and try again.",
    }.get(resp.status_code, "The speech service had a problem. Please try again or type.")
    if code == "insufficient_quota_error":
        user = "Speech credits are used up. Type the order, or top up the speech account."
    return SpeechError(f"{what}: HTTP {resp.status_code} {code} {message}", user, resp.status_code)


class SarvamSpeech:
    name = "sarvam"

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = SARVAM_BASE,
        stt_model: str = "saaras:v4",
        stt_mode: str = "transcribe",
        stt_language: str = "te-IN",
        tts_model: str = "bulbul:v4-flash",
        speaker_te: str = "kavitha_te_conversation",
        speaker_en: str = "simran_en_customer",
        keyterms: list[str] | None = None,
        client: httpx.Client | None = None,
        cache_size: int = 256,
    ):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.stt_model, self.stt_mode, self.stt_language = stt_model, stt_mode, stt_language
        self.tts_model = tts_model
        self.speakers = {"te": speaker_te, "en": speaker_en}
        self.keyterms = keyterms if keyterms is not None else default_keyterms()
        self.client = client or httpx.Client(timeout=httpx.Timeout(20.0, connect=5.0))
        self._tts_cache: OrderedDict[str, bytes] = OrderedDict()
        self._cache_size = cache_size

    @classmethod
    def from_env(cls) -> SarvamSpeech | None:
        key = os.environ.get("SARVAM_API_KEY", "")
        if not key:
            return None
        env = os.environ.get
        return cls(
            key,
            base_url=env("MANDIMATE_SARVAM_BASE_URL", SARVAM_BASE),
            stt_model=env("MANDIMATE_STT_MODEL", "saaras:v4"),
            stt_mode=env("MANDIMATE_STT_MODE", "transcribe"),
            stt_language=env("MANDIMATE_STT_LANGUAGE", "te-IN"),
            tts_model=env("MANDIMATE_TTS_MODEL", "bulbul:v4-flash"),
            speaker_te=env("MANDIMATE_TTS_SPEAKER_TE", "kavitha_te_conversation"),
            speaker_en=env("MANDIMATE_TTS_SPEAKER_EN", "simran_en_customer"),
        )

    def _headers(self) -> dict[str, str]:
        return {"api-subscription-key": self.api_key}

    # ------------------------------------------------------------ speech-to-text

    def transcribe(
        self, audio: bytes, filename: str, content_type: str, language: str | None = None
    ) -> Transcript:
        if not audio:
            raise SpeechError("empty audio", "I did not hear anything. Please try again.")
        if len(audio) > MAX_AUDIO_BYTES:
            raise SpeechError("audio too large", "That recording is too long. Keep it short.")
        data = {
            "model": self.stt_model,
            "mode": self.stt_mode,
            "language_code": language or self.stt_language,
        }
        if self.keyterms and self.stt_model == "saaras:v4":
            data["keyterms"] = json.dumps(self.keyterms, ensure_ascii=False)
        started = time.monotonic()
        try:
            resp = self.client.post(
                f"{self.base_url}/speech-to-text",
                headers=self._headers(),
                data=data,
                files={"file": (filename, audio, content_type)},
            )
        except httpx.HTTPError as exc:
            raise SpeechError(
                f"stt transport: {exc}",
                "Could not reach the speech service. Check the internet, or type.",
            ) from exc
        if resp.status_code != 200:
            raise _error_from(resp, "stt")
        body = resp.json()
        return Transcript(
            text=str(body.get("transcript", "")).strip(),
            language=body.get("language_code"),
            provider=self.name,
            elapsed_ms=int((time.monotonic() - started) * 1000),
        )

    # ------------------------------------------------------------ text-to-speech

    def speak(self, text: str, lang: str = "te") -> bytes:
        """MP3 audio of `text`. Identical phrases are cached to save credits."""
        text = text.strip()[:2500]
        if not text:
            raise SpeechError("empty text", "Nothing to say.")
        language_code = "te-IN" if lang == "te" else "en-IN"
        key = hashlib.sha256(f"{language_code}|{self.tts_model}|{text}".encode()).hexdigest()
        if key in self._tts_cache:
            self._tts_cache.move_to_end(key)
            return self._tts_cache[key]
        payload = {
            "text": text,
            "language_code": language_code,
            "model": self.tts_model,
            "speaker": self.speakers["te" if lang == "te" else "en"],
            "output_audio_codec": "mp3",
            "speech_sample_rate": 24000,
            "pace": 1.05,
            "enable_preprocessing": True,  # reads ₹ amounts and numbers naturally
        }
        try:
            resp = self.client.post(
                f"{self.base_url}/text-to-speech", headers=self._headers(), json=payload
            )
        except httpx.HTTPError as exc:
            raise SpeechError(
                f"tts transport: {exc}", "Could not reach the speech service."
            ) from exc
        if resp.status_code != 200:
            raise _error_from(resp, "tts")
        audios = resp.json().get("audios") or []
        if not audios:
            raise SpeechError("tts: no audio returned", "The voice reply failed.")
        audio = base64.b64decode(audios[0])
        self._tts_cache[key] = audio
        if len(self._tts_cache) > self._cache_size:
            self._tts_cache.popitem(last=False)
        return audio
