"""The voice evaluation pipeline itself, with a fake speech provider."""

import shutil

import pytest

from mandimate.speech import Transcript
from mandimate.voice_eval import add_noise, loopback, report


class EchoSpeech:
    """TTS encodes the text; STT decodes it: a perfect recogniser."""

    def speak(self, text, lang="te"):
        return text.encode()

    def transcribe(self, audio, filename, content_type):
        return Transcript(audio.decode(), "te-IN", "echo", 7)


class MishearsNumbers(EchoSpeech):
    def transcribe(self, audio, filename, content_type):
        return Transcript(audio.decode().replace("40", "14"), "te-IN", "bad", 9)


def test_perfect_recognition_passes_every_spoken_case():
    results = loopback(EchoSpeech(), noise=None)
    assert results and all(r.passed for r in results), [r for r in results if not r.passed]


def test_misheard_numbers_are_caught_as_wrong_bills():
    results = loopback(MishearsNumbers(), noise=None)
    assert any(not r.passed for r in results)
    assert "Misses" in report(results, "loopback")


def test_noise_conditions_are_reported_separately():
    def fake_noise(audio, level):
        return audio, "audio/wav"

    results = loopback(EchoSpeech(), noise=fake_noise)
    text = report(results, "loopback")
    assert "noise -18 dB" in text and "clean" in text


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
def test_noise_mixing_produces_audio(tmp_path):
    import subprocess

    mp3 = tmp_path / "t.mp3"
    subprocess.run(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=400:duration=0.5",
            str(mp3),
        ],
        check=True,
    )
    wav, mime = add_noise(mp3.read_bytes(), -18)
    assert mime == "audio/wav" and wav[:4] == b"RIFF" and len(wav) > 1000
