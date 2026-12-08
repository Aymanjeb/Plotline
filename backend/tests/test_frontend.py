import sys

import pytest
from fastapi.testclient import TestClient

INDEX = "<!doctype html><title>Plotline</title>"


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    """A fresh import of the app with PC_STATIC_DIR set, started on an empty database."""
    root = tmp_path_factory.mktemp("site")
    dist = root / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(INDEX)
    (dist / "assets" / "app.js").write_text("let a = 1")
    (root / "secret.txt").write_text("secret")
    (root / "dist-old").mkdir()
    (root / "dist-old" / "secret.txt").write_text("secret")
    (dist / "link.txt").symlink_to(root / "secret.txt")
    with pytest.MonkeyPatch.context() as mp:
        mp.setenv("PC_STATIC_DIR", str(dist))
        mp.setenv("PC_DATABASE_URL", f"sqlite:///{root / 'test.db'}")
        # The settings are read on import. The other tests get their own modules back afterwards.
        for name in [m for m in sys.modules if m == "app" or m.startswith("app.")]:
            mp.delitem(sys.modules, name)
        from app.main import app
        with TestClient(app) as c:
            yield c


def test_api_is_under_prefix_and_startup_ran(client):
    assert client.get("/api/config").json()["grid_size"] == 100
    assert client.get("/api/blocks/3/4").json()["bx"] == 3   # blocks are created at startup
    r = client.post("/api/users", json={"username": "ann"})
    assert r.status_code == 201 and r.json()["username"] == "ann"
    assert client.get("/api/pages/nobody").json().keys() == {"detail"}   # GameError handler


@pytest.mark.parametrize("method", ["GET", "POST"])
@pytest.mark.parametrize("path", ["/api/", "/api/nope", "/api/b/3/4", "/api/index.html"])
def test_unknown_api_path_is_a_json_404(client, method, path):
    r = client.request(method, path)
    assert r.status_code == 404 and r.json() == {"detail": "Not Found"}


def test_built_files(client):
    r = client.get("/assets/app.js")
    assert r.status_code == 200 and r.text == "let a = 1"
    assert "javascript" in r.headers["content-type"]


@pytest.mark.parametrize("path", ["/", "/index.html", "/b/3/4", "/u/name", "/u/some.name", "/config", "/assets",
                                  "/u/" + "x" * 300, "/u/%00"])
def test_other_paths_get_index(client, path):
    r = client.get(path, follow_redirects=False)
    assert r.status_code == 200 and r.text == INDEX
    assert r.headers["content-type"].startswith("text/html")
    assert r.headers["cache-control"] == "no-cache"


@pytest.mark.parametrize("path", ["/..%2fsecret.txt", "/%2e%2e%2fsecret.txt", "/assets/..%2f..%2fsecret.txt",
                                  "/..%2fdist-old%2fsecret.txt", "/link.txt"])
def test_files_outside_the_folder_are_not_served(client, path):
    assert client.get(path).text == INDEX


def test_absolute_path_is_not_served(client):
    assert client.get("/%2fetc%2fpasswd").text == INDEX
