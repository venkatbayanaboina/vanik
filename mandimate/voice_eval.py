"""Voice evaluation: does speech recognition hear orders well enough to bill them?

Two modes, both scored with the same checks as the transcript test set:

  loopback     Telugu orders -> Sarvam voice (TTS) -> optional market-like noise
               -> Sarvam recognition (STT) -> bill. Synthetic speech is cleaner
               than a real vendor, so treat this as an upper bound and a smoke test
               of the whole pipeline, not as proof.

  recordings   Real recordings (the honest test). A YAML manifest like
               tests/data/holdout.yaml with an `audio:` path on each case.

  SARVAM_API_KEY=... uv run python -m mandimate.voice_eval loopback
  SARVAM_API_KEY=... uv run python -m mandimate.voice_eval recordings path/to/manifest.yaml

Noise mixing needs ffmpeg. Results go to eval/voice_report.md.
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import yaml

from mandimate.evaluation import CASES, load_cases, run_case
from mandimate.speech import SarvamSpeech, SpeechError, Transcript

ROOT = Path(__file__).resolve().parents[1]

# Noise levels: pink noise mixed under the speech, in dB relative to full scale.
# "-30" is a quiet shop, "-18" a busy market (roughly; not calibrated).
NOISE_LEVELS: dict[str, float | None] = {
    "clean": None,
    "noise -30 dB": -30.0,
    "noise -18 dB": -18.0,
}

# Cases to speak: Telugu script reads best with a Telugu voice.
LOOPBACK_CATEGORIES = {"telugu_script", "correction", "price_memory", "query"}


class Speech(Protocol):
    def transcribe(self, audio: bytes, filename: str, content_type: str) -> Transcript: ...
    def speak(self, text: str, lang: str = "te") -> bytes: ...


@dataclass
class VoiceOutcome:
    case_id: str
    condition: str
    passed: bool
    transcript: str
    problem: str
    stt_ms: int


def add_noise(mp3: bytes, level_db: float) -> tuple[bytes, str]:
    """Mix pink noise under the speech with ffmpeg; returns (wav bytes, mime)."""
    with tempfile.TemporaryDirectory() as tmp:
        src, out = Path(tmp) / "in.mp3", Path(tmp) / "out.wav"
        src.write_bytes(mp3)
        amplitude = 10 ** (level_db / 20)
        subprocess.run(
            [
                "ffmpeg",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(src),
                "-f",
                "lavfi",
                "-i",
                f"anoisesrc=color=pink:amplitude={amplitude:.4f}:sample_rate=16000",
                "-filter_complex",
                "[0:a]aresample=16000[s];[s][1:a]amix=inputs=2:duration=first",
                "-ac",
                "1",
                "-ar",
                "16000",
                str(out),
            ],
            check=True,
        )
        return out.read_bytes(), "audio/wav"


def _spoken_case(case: dict[str, Any], heard: str) -> dict[str, Any]:
    return {**case, "say": heard}


def loopback(
    speech: Speech,
    *,
    noise: Callable[[bytes, float], tuple[bytes, str]] | None,
    cases: list[dict[str, Any]] | None = None,
) -> list[VoiceOutcome]:
    cases = cases or [
        c
        for c in load_cases(CASES)
        if c.get("category") in LOOPBACK_CATEGORIES and any("ఀ" <= ch <= "౿" for ch in str(c["say"]))
    ]
    results: list[VoiceOutcome] = []
    for case in cases:
        try:
            audio = speech.speak(str(case["say"]), "te")
        except SpeechError as exc:
            results.append(VoiceOutcome(case["id"], "tts", False, "", str(exc), 0))
            continue
        for condition, level in NOISE_LEVELS.items():
            if level is not None and noise is None:
                continue
            clip, mime = (audio, "audio/mpeg") if level is None else noise(audio, level)  # type: ignore[misc]
            results.append(_score(speech, case, clip, mime, condition))
    return results


def recordings(speech: Speech, manifest: Path) -> list[VoiceOutcome]:
    base = manifest.parent
    results = []
    for case in yaml.safe_load(manifest.read_text(encoding="utf-8")):
        path = base / case["audio"]
        mime = {
            ".wav": "audio/wav",
            ".mp3": "audio/mpeg",
            ".m4a": "audio/mp4",
            ".ogg": "audio/ogg",
            ".webm": "audio/webm",
        }.get(path.suffix.lower(), "audio/wav")
        results.append(_score(speech, case, path.read_bytes(), mime, case.get("condition", "real")))
    return results


def _score(
    speech: Speech, case: dict[str, Any], clip: bytes, mime: str, condition: str
) -> VoiceOutcome:
    try:
        heard = speech.transcribe(clip, "clip" + {"audio/wav": ".wav"}.get(mime, ".mp3"), mime)
    except SpeechError as exc:
        return VoiceOutcome(case["id"], condition, False, "", str(exc), 0)
    outcome = run_case(_spoken_case(case, heard.text))
    return VoiceOutcome(
        case["id"], condition, outcome.passed, heard.text, outcome.problem, heard.elapsed_ms
    )


def report(results: list[VoiceOutcome], mode: str) -> str:
    lines = [f"# MandiMate voice evaluation ({mode})", ""]
    if mode == "loopback":
        lines += [
            "Synthetic Telugu speech (Sarvam voice) with mixed-in pink noise. An upper",
            "bound on real vendors: run `recordings` with real audio before claiming more.",
            "",
        ]
    conditions = list(dict.fromkeys(r.condition for r in results))
    lines += ["| Condition | Bills correct | Median recognition time |", "|---|---|---|"]
    for cond in conditions:
        rs = [r for r in results if r.condition == cond]
        times = sorted(r.stt_ms for r in rs if r.stt_ms)
        median = f"{times[len(times) // 2]} ms" if times else "-"
        lines.append(f"| {cond} | {sum(r.passed for r in rs)}/{len(rs)} | {median} |")
    failures = [r for r in results if not r.passed]
    if failures:
        lines += [
            "",
            "## Misses",
            "",
            "| Case | Condition | Heard | Problem |",
            "|---|---|---|---|",
        ]
        lines += [
            f"| {r.case_id} | {r.condition} | {r.transcript} | {r.problem} |" for r in failures
        ]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m mandimate.voice_eval")
    sub = ap.add_subparsers(dest="mode", required=True)
    sub.add_parser("loopback", help="synthetic speech round trip (costs a few rupees)")
    rec = sub.add_parser("recordings", help="real recordings listed in a YAML manifest")
    rec.add_argument("manifest", type=Path)
    args = ap.parse_args(argv)

    speech = SarvamSpeech.from_env()
    if speech is None:
        print("Set SARVAM_API_KEY first (https://indus.sarvam.ai/key-management).")
        return 2
    if args.mode == "loopback":
        noise = add_noise if shutil.which("ffmpeg") else None
        if noise is None:
            print("ffmpeg not found: running the clean condition only.")
        results = loopback(speech, noise=noise)
    else:
        results = recordings(speech, args.manifest)
    text = report(results, args.mode)
    print(text)
    out = ROOT / "eval" / "voice_report.md"
    out.parent.mkdir(exist_ok=True)
    out.write_text(text, encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
