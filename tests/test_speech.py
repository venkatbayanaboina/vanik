"""Sarvam client against a fake server that enforces the documented contract
(https://docs.sarvam.ai/api-reference/speech-to-text/transcribe and
/text-to-speech/convert, read 2026-11-29)."""

import base64
import json
from datetime import datetime

import httpx
import pytest
from fastapi.testclient import TestClient

from mandimate.api import create_app
from mandimate.assistant import Assistant
from mandimate.speech import SarvamSpeech, SpeechError, Transcript, default_keyterms
from mandimate.store import IST, Store

FAKE_MP3 = b"ID3fake-mp3-bytes"


def fake_sarvam(transcript: str = "టమాట 2 కిలోలు కిలో 40", status: int = 200):
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["api-subscription-key"] == "test-key"
        seen["path"] = request.url.path
        if status != 200:
            return httpx.Response(
                status,
                json={
                    "error": {
                        "message": "no credits",
                        "code": "insufficient_quota_error",
                        "request_id": None,
                    }
                },
            )
        if request.url.path == "/speech-to-text":
            assert request.headers["content-type"].startswith("multipart/form-data")
            body = request.content
            for field in (
                b'name="file"',
                b'name="model"',
                b'name="language_code"',
                b'name="mode"',
                b'name="keyterms"',
                b"saaras:v4",
                b"te-IN",
            ):
                assert field in body, field
            # keyterms must be ONE field holding a JSON array (docs)
            start = body.index(b'name="keyterms"')
            chunk = body[start:].split(b"\r\n\r\n", 1)[1].split(b"\r\n--", 1)[0]
            terms = json.loads(chunk.decode())
            assert isinstance(terms, list) and 0 < len(terms) <= 50
            assert all(len(t) <= 64 for t in terms)
            seen["keyterms"] = terms
            return httpx.Response(
                200, json={"request_id": "r1", "transcript": transcript, "language_code": "te-IN"}
            )
        if request.url.path == "/text-to-speech":
            payload = json.loads(request.content)
            assert payload["language_code"] in {"te-IN", "en-IN"}
            assert payload["model"] == "bulbul:v4-flash"
            assert 1 <= len(payload["text"]) <= 2500
            assert payload["output_audio_codec"] == "mp3"
            assert payload["speech_sample_rate"] in {8000, 16000, 22050, 24000, 32000, 44100, 48000}
            seen["tts"] = payload
            seen["tts_calls"] = seen.get("tts_calls", 0) + 1
            return httpx.Response(
                200, json={"request_id": "r2", "audios": [base64.b64encode(FAKE_MP3).decode()]}
            )
        return httpx.Response(404)

    return httpx.Client(transport=httpx.MockTransport(handler)), seen


def test_transcribe_sends_the_documented_fields():
    client, seen = fake_sarvam()
    heard = SarvamSpeech("test-key", client=client).transcribe(b"webm", "a.webm", "audio/webm")
    assert heard.text == "టమాట 2 కిలోలు కిలో 40"
    assert heard.language == "te-IN"
    assert seen["path"] == "/speech-to-text"
    assert "టమాట" in seen["keyterms"]


def test_keyterms_include_every_telugu_vegetable_name():
    from mandimate.vocab import ITEMS

    terms = default_keyterms()
    assert len(terms) <= 50
    assert all(item.telugu in terms for item in ITEMS if item.category == "veg")
    grocery = default_keyterms("grocery")
    assert all(item.telugu in grocery for item in ITEMS if item.category == "grocery")


def test_speak_uses_a_telugu_voice_and_caches():
    client, seen = fake_sarvam()
    sarvam = SarvamSpeech("test-key", client=client)
    assert sarvam.speak("మొత్తం 130 రూపాయలు.", "te") == FAKE_MP3
    assert seen["tts"]["speaker"] == "kavitha_te_conversation"
    sarvam.speak("మొత్తం 130 రూపాయలు.", "te")
    assert seen["tts_calls"] == 1  # identical phrase served from cache


def test_quota_errors_become_friendly_messages():
    client, _ = fake_sarvam(status=402)
    with pytest.raises(SpeechError) as err:
        SarvamSpeech("test-key", client=client).transcribe(b"x", "a.webm", "audio/webm")
    assert "credits" in err.value.user_message


def test_network_failure_is_reported_not_raised_raw():
    def boom(request):
        raise httpx.ConnectError("offline")

    sarvam = SarvamSpeech("test-key", client=httpx.Client(transport=httpx.MockTransport(boom)))
    with pytest.raises(SpeechError) as err:
        sarvam.transcribe(b"x", "a.webm", "audio/webm")
    assert "internet" in err.value.user_message


# ---------------------------------------------------------------- through the API


def app_with(stt=None, tts=None) -> TestClient:
    store = Store(":memory:", clock=lambda: datetime(2026, 11, 29, 10, tzinfo=IST))
    return TestClient(create_app(store, Assistant(store), stt=stt, tts=tts))


def test_spoken_order_becomes_a_bill():
    client, _ = fake_sarvam("టమాట 2 కిలోలు కిలో 40, ఉల్లిపాయ ఒక కిలో 35, బంగాళదుంప అర కిలో 30")
    sarvam = SarvamSpeech("test-key", client=client)
    c = app_with(stt=sarvam, tts=sarvam)
    r = c.post("/api/transcribe", files={"audio": ("o.webm", b"audio", "audio/webm")}).json()
    assert r["provider"] == "sarvam"
    assert r["result"]["bill"]["payable"] == "130"
    speech = c.post("/api/speak", json={"text": r["result"]["reply"]["te"], "lang": "te"})
    assert speech.status_code == 200 and speech.headers["content-type"] == "audio/mpeg"
    assert c.get("/api/health").json()["server_stt"] == "sarvam"


def test_speech_failure_is_a_502_with_a_message():
    client, _ = fake_sarvam(status=402)
    c = app_with(stt=SarvamSpeech("test-key", client=client))
    r = c.post("/api/transcribe", files={"audio": ("o.webm", b"audio", "audio/webm")})
    assert r.status_code == 502 and "credits" in r.json()["detail"]


class SilentSTT:
    name = "fake"

    def transcribe(self, *args, **kwargs):
        return Transcript("", None, "fake", 5)


def test_silence_returns_no_result():
    r = (
        app_with(stt=SilentSTT())
        .post("/api/transcribe", files={"audio": ("o.webm", b"audio", "audio/webm")})
        .json()
    )
    assert r["transcript"] == "" and r["result"] is None


def test_without_providers_the_browser_is_used():
    c = app_with()
    assert c.post("/api/speak", json={"text": "hi", "lang": "en"}).status_code == 501
    health = c.get("/api/health").json()
    assert health["server_stt"] is None and health["server_tts"] is None
