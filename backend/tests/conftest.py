import pytest

from app import chess_bot


@pytest.fixture(scope="session", autouse=True)
def _close_chess_engine():
    """Stop the shared Stockfish process after the run so pytest can exit cleanly."""
    yield
    chess_bot.close_engine()
