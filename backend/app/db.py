from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from .config import DATABASE_URL


class Base(DeclarativeBase):
    pass


def make_engine(url: str = DATABASE_URL):
    for prefix in ("postgres://", "postgresql://"):   # what hosts hand out; SQLAlchemy would look for psycopg2
        if url.startswith(prefix):
            url = "postgresql+psycopg://" + url[len(prefix):]
    kwargs = {}
    if url.startswith("sqlite"):
        kwargs["connect_args"] = {"check_same_thread": False, "timeout": 30}
    elif url.startswith("postgresql"):
        # Neon closes idle connections, so test each one before use.
        kwargs.update(pool_pre_ping=True, pool_size=5, max_overflow=5)
        if url.startswith("postgresql+psycopg://"):
            # Neon's pooled URLs go through PgBouncer, where psycopg's automatic prepared statements can fail.
            kwargs["connect_args"] = {"prepare_threshold": None}
    engine = create_engine(url, **kwargs)
    if url.startswith("sqlite"):
        @event.listens_for(engine, "connect")
        def _pragmas(dbapi_conn, _):
            cur = dbapi_conn.cursor()
            if ":memory:" not in url:
                cur.execute("PRAGMA journal_mode=WAL")
            cur.execute("PRAGMA foreign_keys=ON")
            cur.close()
    return engine


engine = make_engine()
SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)


def init_db(bind=None):
    from . import models  # noqa: F401  (register tables)
    bind = bind or engine
    Base.metadata.create_all(bind)
    _add_missing_nullable_columns(bind)


def _add_missing_nullable_columns(bind) -> None:
    """Tiny prototype migration: create_all() never alters existing tables, so add any new
    nullable column that an older local DB is missing. (Use Alembic once this goes beyond a prototype.)"""
    from sqlalchemy import inspect, text

    with bind.begin() as conn:
        insp = inspect(conn)   # same connection: on Postgres a second one could wait for our own ALTER TABLE locks
        for table in Base.metadata.sorted_tables:
            if not insp.has_table(table.name):
                continue
            existing = {c["name"] for c in insp.get_columns(table.name)}
            for col in table.columns:
                if col.name not in existing and col.nullable:
                    col_type = col.type.compile(dialect=bind.dialect)
                    conn.execute(text(f'ALTER TABLE {table.name} ADD COLUMN {col.name} {col_type}'))
