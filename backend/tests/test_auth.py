import re
from datetime import timedelta

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from app import auth, main
from app import services as svc
from app.config import load_config
from app.db import init_db, make_engine
from app.models import LoginSession, User, utcnow
from tests.test_services import CFG, Session, db, mk  # noqa: F401  (fixtures)

PASSWORD = "correct horse"


@pytest.fixture
def browser(Session, monkeypatch):  # noqa: F811
    """Makes clients with separate cookies, in public mode. https, because the session cookie is Secure."""
    def get_db():
        with Session() as s:
            yield s
    monkeypatch.setitem(main.app.dependency_overrides, main.get_db, get_db)
    monkeypatch.setattr(main.config, "public", 1)
    monkeypatch.setattr(main.config, "starting_credits", 1000)
    return lambda: TestClient(main.app, base_url="https://testserver")


def sign_up(client, name):
    r = client.post("/auth/signup", json={"username": name, "password": PASSWORD})
    assert r.status_code == 201, r.text
    return r.json()


# ---------------------------------------------------------------- accounts

def test_sign_up_log_out_log_in(browser):
    c = browser()
    assert c.get("/config").json()["public"] is True
    assert c.get("/auth/me").status_code == 401
    ann = sign_up(c, "ann")
    assert ann["credits"] == 1000
    assert c.get("/auth/me").json() == ann

    token = c.cookies["pc_session"]
    assert c.post("/auth/logout").status_code == 200
    assert "pc_session" not in c.cookies
    # the session is gone on the server too, not only in the browser
    assert browser().get("/auth/me", headers={"Cookie": f"pc_session={token}"}).status_code == 401

    assert c.post("/auth/login", json={"username": "ann", "password": PASSWORD}).json() == ann
    assert c.get("/auth/me").json() == ann


def test_cookie_flags(browser):
    r = browser().post("/auth/signup", json={"username": "ann", "password": PASSWORD})
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "secure" in cookie and "samesite=lax" in cookie


def test_bad_credentials(browser, db):  # noqa: F811
    c = browser()
    sign_up(c, "ann")
    mk(db, "devuser")   # made by the dev switcher: no password
    c = browser()
    for name, password in [("ann", "wrong password"), ("nobody", PASSWORD), ("devuser", ""), ("devuser", PASSWORD)]:
        r = c.post("/auth/login", json={"username": name, "password": password})
        assert r.status_code == 401 and "set-cookie" not in r.headers
    assert c.post("/auth/signup", json={"username": "ann", "password": PASSWORD}).status_code == 409
    assert c.post("/auth/signup", json={"username": "devuser", "password": PASSWORD}).status_code == 409
    assert c.post("/auth/signup", json={"username": "bob", "password": "short"}).status_code == 400
    r = c.post("/auth/signup", json={"password": PASSWORD})
    assert r.status_code == 400 and PASSWORD not in r.text


def test_only_hashes_are_stored_and_nothing_is_returned(browser, db):  # noqa: F811
    c = browser()
    ann, _bob = sign_up(c, "ann"), sign_up(browser(), "bob")
    a, b = db.scalars(select(User).order_by(User.id)).all()
    assert PASSWORD not in a.password_hash
    assert a.password_hash != b.password_hash   # same password, different salt
    token = c.cookies["pc_session"]
    hashes = db.scalars(select(LoginSession.token_hash)).all()
    assert len(hashes) == 2 and token not in hashes
    for path in ["/users", "/auth/me", "/pages/ann", "/config", f"/users/{ann['id']}/notifications"]:
        r = c.get(path)
        assert r.status_code == 200
        assert "password" not in r.text and token not in r.text
        assert not any(h in r.text for h in [*hashes, a.password_hash, b.password_hash])


def test_sessions_expire(db):  # noqa: F811
    u = mk(db, "ann")
    token = auth.start_session(db, u.id)
    later = utcnow() + auth.SESSION_TTL + timedelta(seconds=1)
    assert auth.session_user_id(db, token) == u.id
    assert auth.session_user_id(db, token, now=later) is None
    auth.start_session(db, u.id, now=later)   # clears the expired one
    assert len(db.scalars(select(LoginSession)).all()) == 1


# ---------------------------------------------------------------- identity

DEV_ONLY = {"/users", "/users/{user_id}/topup"}
WRITES = [(m, r.path) for r in main.app.routes if isinstance(r, APIRoute) and not r.path.startswith("/auth/")
          for m in sorted(r.methods - {"GET"})]


@pytest.mark.parametrize("method,path", [*WRITES, ("GET", "/users/{user_id}/notifications")])
def test_header_is_not_an_identity(browser, method, path):
    """Every route that writes, including ones added later, refuses a request that only has X-User-Id."""
    ann = sign_up(browser(), "ann")
    url = re.sub(r"\{\w+\}", str(ann["id"]), path)
    for header in [str(ann["id"]), "garbage"]:
        r = browser().request(method, url, headers={"X-User-Id": header}, json={})
        assert r.status_code == (403 if path in DEV_ONLY else 401), r.text


def test_session_wins_over_header(browser):
    a, b = browser(), browser()
    ann, bob = sign_up(a, "ann"), sign_up(b, "bob")
    r = a.post("/blocks/50/50/buy", headers={"X-User-Id": str(bob["id"])})
    assert r.json()["user"]["id"] == ann["id"]
    as_ann = {"X-User-Id": str(ann["id"])}
    assert a.get("/blocks/50/50/room").json()["is_owner"] is True
    assert b.get("/blocks/50/50/room", headers=as_ann).json()["is_owner"] is False
    assert browser().get("/blocks/50/50/room", headers={"X-User-Id": "garbage"}).json()["is_owner"] is False


def test_other_users_are_off_limits(browser):
    a, b = browser(), browser()
    ann, bob = sign_up(a, "ann"), sign_up(b, "bob")
    for uid, status in [(ann["id"], 200), (bob["id"], 403)]:
        assert a.get(f"/users/{uid}/notifications").status_code == status
        assert a.post(f"/users/{uid}/notifications/read").status_code == status
        assert a.put(f"/users/{uid}/country", json={"country": "FR"}).status_code == status
        assert a.post(f"/users/{uid}/topup", json={}).status_code == 403
    assert a.put("/pages/ann", json={"title": "hi"}).status_code == 200
    assert a.put("/pages/bob", json={"title": "hi"}).status_code == 403


# ---------------------------------------------------------------- dev mode & setup

def test_dev_mode_is_unchanged(browser, monkeypatch):
    monkeypatch.setattr(main.config, "public", 0)
    monkeypatch.setattr(main.config, "starting_credits", 0)
    c = browser()
    assert c.get("/config").json()["public"] is False
    r = c.post("/users", json={"username": "ann"})
    assert r.status_code == 201 and r.json()["credits"] == 0
    uid = r.json()["id"]
    assert c.post(f"/users/{uid}/topup", json={}).json()["credits"] == main.config.dev_topup_amount
    assert c.get(f"/users/{uid}/notifications").json() == []
    assert c.post(f"/users/{uid}/notifications/read").json() == {"ok": True}
    assert c.post("/blocks/50/50/buy").status_code == 401
    assert c.post("/blocks/50/50/buy", headers={"X-User-Id": "garbage"}).status_code == 422
    assert c.post("/blocks/50/50/buy", headers={"X-User-Id": str(uid)}).status_code == 200
    assert c.post("/auth/signup", json={"username": "bob", "password": PASSWORD}).status_code == 404


def test_starting_credits_default(monkeypatch):
    monkeypatch.delenv("PC_PUBLIC", raising=False)
    monkeypatch.delenv("PC_STARTING_CREDITS", raising=False)
    assert (load_config().public, load_config().starting_credits) == (0, 0)
    monkeypatch.setenv("PC_PUBLIC", "1")
    assert (load_config().public, load_config().starting_credits) == (1, 1000)
    monkeypatch.setenv("PC_STARTING_CREDITS", "250")
    assert load_config().starting_credits == 250


def test_older_database_gets_the_password_column(tmp_path):
    engine = make_engine(f"sqlite:///{tmp_path / 'old.db'}")
    init_db(engine)
    with engine.begin() as conn:
        conn.execute(text("ALTER TABLE users DROP COLUMN password_hash"))
        conn.execute(text("DROP TABLE login_sessions"))
    init_db(engine)
    with main.SessionLocal(bind=engine) as s:
        user = svc.create_user(s, "ann", cfg=CFG, password_hash=auth.hash_password(PASSWORD))
        assert auth.log_in(s, "ann", PASSWORD).id == user.id
