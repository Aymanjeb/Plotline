"""All game numbers live here. Override any of them with env vars (PC_<NAME>)."""
import os
from dataclasses import dataclass, field


def _env_int(name: str, default: int) -> int:
    return int(os.environ.get(f"PC_{name}", default))


@dataclass
class GameConfig:
    canvas_size: int = 1000                 # pixels per side
    block_size: int = 10                    # pixels per block side
    base_price: int = 100                   # credits for an unowned block
    rebuy_multiplier_pct: int = 110         # rebuy price = ceil(price * 110 / 100)
    protection_seconds: int = 24 * 3600     # protection window after any purchase
    free_block_accounts: int = 500          # first N accounts may claim a free block
    free_paint_deadline_seconds: int = 48 * 3600
    starting_credits: int = 0
    dev_topup_amount: int = 1000
    # Free zone: rectangle of the block grid (inclusive bounds). Default: bottom 20 rows.
    free_zone_x0: int = 0
    free_zone_x1: int = 99
    free_zone_y0: int = 80
    free_zone_y1: int = 99
    neutral_color: str = "#ffffff"
    unowned_color: str = "#eeeeee"
    revert_job_interval_seconds: int = 60
    # Block rooms
    mural_size: int = 32                    # interior mural is mural_size x mural_size
    visitor_wall_w: int = 24                # visitor pixel wall dimensions
    visitor_wall_h: int = 12
    # The music box is a perk of legendary rooms. Set PC_MUSIC_ALL_ROOMS=1 to open it everywhere (testing).
    music_all_rooms: int = 0
    # Public mode (PC_PUBLIC=1): real accounts with passwords instead of the dev user switcher and top-up.
    public: int = 0

    @property
    def grid_size(self) -> int:
        return self.canvas_size // self.block_size

    @property
    def pixels_per_block(self) -> int:
        return self.block_size * self.block_size

    def in_free_zone(self, bx: int, by: int) -> bool:
        return self.free_zone_x0 <= bx <= self.free_zone_x1 and self.free_zone_y0 <= by <= self.free_zone_y1


def load_config() -> GameConfig:
    c = GameConfig()
    for f in c.__dataclass_fields__.values():
        if f.type in (int, "int"):
            setattr(c, f.name, _env_int(f.name.upper(), getattr(c, f.name)))
    if c.public and "PC_STARTING_CREDITS" not in os.environ:
        c.starting_credits = 1000           # there is no top-up in public mode
    return c


config = load_config()

DATABASE_URL = os.environ.get("PC_DATABASE_URL", "sqlite:///./pixel_canvas.db")
STATIC_DIR = os.environ.get("PC_STATIC_DIR")    # built frontend; when set, one server does everything
