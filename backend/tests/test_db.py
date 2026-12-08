"""Postgres support, checked without a Postgres server or psycopg installed."""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import DataError

from app import db as database
from app import main
from app import services as svc


@pytest.mark.parametrize("scheme", ["postgres", "postgresql", "postgresql+psycopg"])
def test_postgres_urls_use_psycopg_3(monkeypatch, scheme):
    calls = []
    monkeypatch.setattr(database, "create_engine", lambda url, **kwargs: calls.append((url, kwargs)))
    database.make_engine(f"{scheme}://ann:p%40ss@host/plotline?sslmode=require")
    [(url, kwargs)] = calls
    assert url == "postgresql+psycopg://ann:p%40ss@host/plotline?sslmode=require"
    assert kwargs["pool_pre_ping"] is True and kwargs["pool_size"] + kwargs["max_overflow"] <= 10
    assert kwargs["connect_args"] == {"prepare_threshold": None}


def test_users_are_locked_in_id_order():
    class FakeSession:
        def execute(self, stmt):
            self.sql = str(stmt.compile(dialect=postgresql.dialect()))
    fake = FakeSession()
    svc.lock_users(fake, 2, 1)
    assert fake.sql.endswith("ORDER BY users.id FOR NO KEY UPDATE")


def test_values_the_database_refuses_are_a_client_error(monkeypatch):
    def refuse(*_args):
        raise DataError("SELECT", {}, Exception("integer out of range"))
    monkeypatch.setattr(svc, "get_block", refuse)
    assert TestClient(main.app).get("/blocks/3000000000/0").status_code == 400
