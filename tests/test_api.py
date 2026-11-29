from datetime import datetime

from fastapi.testclient import TestClient

from mandimate.api import create_app
from mandimate.assistant import Assistant
from mandimate.store import IST, Store

NOW = datetime(2026, 11, 29, 10, 0, tzinfo=IST)


def client() -> TestClient:
    store = Store(":memory:", clock=lambda: NOW)
    return TestClient(create_app(store, Assistant(store)))


def say(c: TestClient, text: str, vendor: str = "demo") -> dict:
    r = c.post("/api/command", json={"text": text}, headers={"x-vendor-id": vendor})
    assert r.status_code == 200, r.text
    return r.json()


def test_demo_flow_over_http():
    c = client()
    r = say(
        c,
        "Two kilos tomatoes, 40 rupees per kilo. One kilo onions, 35 rupees. "
        "Half kilo potatoes, 30 rupees.",
    )
    assert r["bill"]["payable"] == "130"
    r = say(c, "Change tomatoes to one and a half kilos")
    assert r["bill"]["payable"] == "110"
    r = c.post("/api/bill/confirm", json={"payment_mode": "upi"}).json()
    assert r["saved_bill_id"] == 1
    r = say(c, "How much did I sell today?")
    assert r["query"]["total"] == "110"
    assert "₹110" in r["reply"]["en"]
    sales = c.get("/api/sales").json()
    assert sales["by_payment"] == {"upi": "110"}


def test_tap_edit_and_delete():
    c = client()
    say(c, "tomato 2 kilo 40, onion 1 kilo 35")
    r = c.patch("/api/bill/lines/0", json={"qty": "1.5"}).json()
    assert r["bill"]["payable"] == "95"
    assert c.patch("/api/bill/lines/0", json={"qty": "abc"}).status_code == 422
    assert c.patch("/api/bill/lines/9", json={"qty": "1"}).status_code == 404
    r = c.delete("/api/bill/lines/1").json()
    assert r["bill"]["payable"] == "60"


def test_vendors_are_isolated():
    c = client()
    say(c, "tomato 2 kilo 40", vendor="ravi")
    assert c.get("/api/bill", headers={"x-vendor-id": "lakshmi"}).json()["bill"] is None
    assert c.get("/api/bill", headers={"x-vendor-id": "ravi"}).json()["bill"]["payable"] == "80"
    assert c.get("/api/bill", headers={"x-vendor-id": "bad id!"}).status_code == 400


def test_confirm_without_bill_is_a_conflict():
    assert client().post("/api/bill/confirm", json={"payment_mode": "cash"}).status_code == 409


def test_server_stt_absent_is_explained():
    r = client().post("/api/transcribe", files={"audio": ("a.webm", b"xx", "audio/webm")})
    assert r.status_code == 501


def test_web_app_is_served():
    c = client()
    assert "MandiMate" in c.get("/").text
    assert c.get("/app.js").status_code == 200
    assert c.get("/core/billing.js").status_code == 200
    assert c.get("/api/health").json()["ok"] is True


def test_multi_item_orders_are_read_aloud_briefly():
    c = client()
    r = say(c, "tomato 2 kilo 40, onion 1 kilo 35, potato half kilo 30")
    assert r["speak"]["te"] == "మొత్తం 130 రూపాయలు."
    assert r["speak"]["en"] == "Total ₹130."
    assert "టమాట" in r["reply"]["te"]  # the screen still shows every line
    r = say(c, "tomato okatinnara kilo cheyyi")
    assert r["speak"]["te"].startswith("టమాట")  # a single change is read out with the total
