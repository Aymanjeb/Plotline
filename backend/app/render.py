"""Canvas PNG rendering with an incremental in-memory cache."""
from __future__ import annotations

import io
import threading

from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import GameConfig, config as default_config
from .models import Block


def _rgb(hex_color: str) -> tuple[int, int, int]:
    h = hex_color.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def paint_block(img: Image.Image, bx: int, by: int, owned: bool, pixels: list | None, cfg: GameConfig) -> None:
    s = cfg.block_size
    x0, y0 = bx * s, by * s
    if not owned:
        img.paste(_rgb(cfg.unowned_color), (x0, y0, x0 + s, y0 + s))
    elif not pixels:
        img.paste(_rgb(cfg.neutral_color), (x0, y0, x0 + s, y0 + s))
    else:
        tile = Image.new("RGB", (s, s))
        tile.putdata([_rgb(p) for p in pixels])
        img.paste(tile, (x0, y0))


class CanvasRenderer:
    """Keeps one image in memory and only repaints blocks whose version changed."""

    def __init__(self, cfg: GameConfig = default_config):
        self.cfg = cfg
        self.img = Image.new("RGB", (cfg.canvas_size, cfg.canvas_size), _rgb(cfg.unowned_color))
        self.versions: dict[int, int] = {}
        self.png: bytes | None = None
        self.etag = ""
        self.lock = threading.Lock()

    def refresh(self, db: Session) -> tuple[bytes, str]:
        with self.lock:
            rows = db.execute(select(Block.id, Block.version)).all()
            changed = [bid for bid, ver in rows if self.versions.get(bid) != ver]
            if changed or self.png is None:
                for i in range(0, len(changed), 500):
                    chunk = changed[i:i + 500]
                    for b in db.execute(select(Block.id, Block.bx, Block.by, Block.owner_id, Block.pixels,
                                               Block.version).where(Block.id.in_(chunk))):
                        paint_block(self.img, b.bx, b.by, b.owner_id is not None, b.pixels, self.cfg)
                        self.versions[b.id] = b.version
                buf = io.BytesIO()
                self.img.save(buf, format="PNG", optimize=False)
                self.png = buf.getvalue()
                self.etag = f'"{sum(self.versions.values())}-{len(self.versions)}"'
            return self.png, self.etag


def render_canvas(db: Session, cfg: GameConfig = default_config) -> Image.Image:
    """One-shot full render (used by the simulation)."""
    r = CanvasRenderer(cfg)
    r.refresh(db)
    return r.img


def render_price_heatmap(db: Session, cfg: GameConfig = default_config, scale: int = 5) -> Image.Image:
    """Log-scaled price heatmap: unowned = dark gray, cheap = blue, expensive = red/yellow."""
    import math
    g = cfg.grid_size
    rows = db.execute(select(Block.bx, Block.by, Block.owner_id, Block.current_price)).all()
    max_p = max([r.current_price for r in rows if r.owner_id] or [cfg.base_price])
    lo, hi = math.log(cfg.base_price), math.log(max(max_p, cfg.base_price + 1))
    img = Image.new("RGB", (g, g), (40, 40, 40))
    px = img.load()
    for r in rows:
        if r.owner_id is None:
            continue
        t = (math.log(r.current_price) - lo) / (hi - lo) if hi > lo else 0
        t = min(max(t, 0.0), 1.0)
        # blue -> magenta -> red -> yellow
        if t < 0.5:
            c = (int(510 * t), 0, int(255 * (1 - 2 * t) + 80 * 2 * t))
        else:
            u = (t - 0.5) * 2
            c = (255, int(255 * u), int(80 * (1 - u)))
        px[r.bx, r.by] = c
    return img.resize((g * scale, g * scale), Image.NEAREST)
