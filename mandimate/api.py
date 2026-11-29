"""HTTP API and the web app.

    uv run uvicorn mandimate.api:create_app --factory --reload

Single-stall MVP: the vendor is chosen by the X-Vendor-Id header (default
"demo"). There is no login yet; do not expose this to the internet as is.
"""

from __future__ import annotations

import os
import re
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from mandimate.assistant import Assistant, sales_summary, serialize_bill
from mandimate.billing import BillingError, Rate, Unit, convertible
from mandimate.llm import LLMExtractor
from mandimate.speech import SarvamSpeech, SpeechError
from mandimate.store import Store
from mandimate.stt import Transcriber

# The one UI: the Android app's screens, which bill on the device itself
STATIC = Path(__file__).resolve().parents[1] / "app" / "www"
_VENDOR = re.compile(r"^[A-Za-z0-9_-]{1,40}$")


class CommandIn(BaseModel):
    text: str = Field(min_length=1, max_length=500)


class ConfirmIn(BaseModel):
    payment_mode: str = Field(default="cash", pattern="^(cash|upi|credit)$")


class SpeakIn(BaseModel):
    text: str = Field(min_length=1, max_length=600)
    lang: str = Field(default="te", pattern="^(te|en)$")


class LineEdit(BaseModel):
    qty: str | None = None
    rate: str | None = None


def vendor_id(x_vendor_id: Annotated[str | None, Header()] = None) -> str:
    vendor = x_vendor_id or "demo"
    if not _VENDOR.match(vendor):
        raise HTTPException(400, "invalid vendor id")
    return vendor


Vendor = Annotated[str, Depends(vendor_id)]


def create_app(
    store: Store | None = None,
    assistant: Assistant | None = None,
    stt: Any = None,
    tts: Any = None,
) -> FastAPI:
    """stt: object with transcribe(audio, filename, content_type) -> Transcript.
    tts: object with speak(text, lang) -> mp3 bytes. Both default to Sarvam when
    SARVAM_API_KEY is set; without a provider the web app uses the browser's own
    speech recognition and voice."""
    store = store or Store(os.environ.get("MANDIMATE_DB", "mandimate.db"))
    assistant = assistant or Assistant(store, LLMExtractor.from_env())
    sarvam = SarvamSpeech.from_env() if stt is None or tts is None else None
    stt = stt or sarvam or Transcriber.from_env()
    tts = tts or sarvam
    app = FastAPI(title="MandiMate", version="0.2.0")

    @app.post("/api/command")
    def command(body: CommandIn, vendor: Vendor) -> dict[str, Any]:
        return assistant.handle(body.text, vendor).as_dict()

    @app.post("/api/transcribe")
    def transcribe(vendor: Vendor, audio: Annotated[UploadFile, File()]) -> dict[str, Any]:
        """Push-to-talk clip -> transcript -> the same handling as typed text."""
        if stt is None:
            raise HTTPException(
                501,
                "Server speech-to-text is not configured; the app uses "
                "the browser's speech recognition.",
            )
        data = audio.file.read(10 * 1024 * 1024 + 1)
        if not data or len(data) > 10 * 1024 * 1024:
            raise HTTPException(400, "audio must be between 1 byte and 10 MB")
        try:
            heard = stt.transcribe(
                data, audio.filename or "speech.webm", audio.content_type or "audio/webm"
            )
        except SpeechError as exc:
            raise HTTPException(502, exc.user_message) from exc
        result = assistant.handle(heard.text, vendor).as_dict() if heard.text else None
        return {
            "transcript": heard.text,
            "language": heard.language,
            "provider": heard.provider,
            "stt_ms": heard.elapsed_ms,
            "result": result,
        }

    @app.post("/api/speak")
    def speak(body: SpeakIn) -> Response:
        if tts is None:
            raise HTTPException(501, "Server voice is not configured; the browser voice is used.")
        try:
            audio = tts.speak(body.text, body.lang)
        except SpeechError as exc:
            raise HTTPException(502, exc.user_message) from exc
        return Response(
            audio, media_type="audio/mpeg", headers={"Cache-Control": "private, max-age=3600"}
        )

    @app.get("/api/bill")
    def current_bill(vendor: Vendor) -> dict[str, Any]:
        _, draft = store.load_draft(vendor)
        session = store.get_session(vendor)
        return {
            "bill": serialize_bill(draft) if draft.lines else None,
            "awaiting_rate": session.get("awaiting_rate", []),
        }

    @app.patch("/api/bill/lines/{position}")
    def edit_line(position: int, body: LineEdit, vendor: Vendor) -> dict[str, Any]:
        """Tap-to-edit fallback for when speaking is not practical."""
        _, draft = store.load_draft(vendor)
        if not 0 <= position < len(draft.lines):
            raise HTTPException(404, "no such line")
        line = draft.lines[position]
        try:
            if body.qty is not None:
                line.qty = Decimal(body.qty)
            if body.rate is not None:
                line.rate = Rate(Decimal(body.rate), line.rate.per_unit, line.rate.per_qty)
                line.rate_source = "edited"
            _ = line.amount
        except (InvalidOperation, BillingError) as exc:
            raise HTTPException(422, f"invalid value: {exc}") from exc
        store.save_draft(vendor, draft)
        return {"bill": serialize_bill(draft)}

    @app.delete("/api/bill/lines/{position}")
    def delete_line(position: int, vendor: Vendor) -> dict[str, Any]:
        _, draft = store.load_draft(vendor)
        if not 0 <= position < len(draft.lines):
            raise HTTPException(404, "no such line")
        draft.lines.pop(position)
        store.save_draft(vendor, draft)
        return {"bill": serialize_bill(draft) if draft.lines else None}

    @app.post("/api/bill/confirm")
    def confirm(body: ConfirmIn, vendor: Vendor) -> dict[str, Any]:
        reply = assistant.handle(
            {"cash": "confirm cash", "upi": "confirm upi", "credit": "confirm credit"}[
                body.payment_mode
            ],
            vendor,
        )
        if not reply.ok:
            raise HTTPException(409, reply.en)
        return reply.as_dict()

    @app.post("/api/bill/cancel")
    def cancel(vendor: Vendor) -> dict[str, Any]:
        return assistant.handle("cancel", vendor).as_dict()

    @app.get("/api/sales")
    def sales(vendor: Vendor, day: date | None = None) -> dict[str, Any]:
        return sales_summary(store, vendor, day or store.today())

    @app.get("/api/sales/yesterday")
    def sales_yesterday(vendor: Vendor) -> dict[str, Any]:
        return sales_summary(store, vendor, store.today() - timedelta(days=1))

    @app.get("/api/prices")
    def prices(vendor: Vendor) -> dict[str, Any]:
        return {
            item: {
                "rate_label": p.rate.label(),
                "rate": str(p.rate.amount),
                "unit": p.rate.per_unit.value,
                "updated_at": p.updated_at.isoformat(),
            }
            for item, p in store.prices(vendor).items()
        }

    @app.put("/api/prices/{item}")
    def set_price(item: str, body: LineEdit, vendor: Vendor) -> dict[str, Any]:
        from mandimate.vocab import ITEMS_BY_KEY

        if item not in ITEMS_BY_KEY or body.rate is None:
            raise HTTPException(404 if item not in ITEMS_BY_KEY else 422, "unknown item or rate")
        unit = ITEMS_BY_KEY[item].default_unit
        try:
            rate = Rate(Decimal(body.rate), Unit.KG if convertible(unit, Unit.KG) else unit)
            if rate.amount <= 0:
                raise InvalidOperation
        except InvalidOperation as exc:
            raise HTTPException(422, "invalid rate") from exc
        store.set_price(vendor, item, rate)
        return {"item": item, "rate_label": rate.label()}

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        return {
            "ok": True,
            "llm": assistant.extractor is not None,
            "server_stt": getattr(stt, "name", None) if stt is not None else None,
            "server_tts": getattr(tts, "name", "custom") if tts is not None else None,
        }

    @app.get("/")
    def index() -> FileResponse:
        return FileResponse(STATIC / "index.html")

    # mounted last so /api/* routes win
    app.mount("/", StaticFiles(directory=STATIC), name="app")
    return app
