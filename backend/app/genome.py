"""Block genome: traits every block is born with, derived deterministically from its coordinates.

The same (bx, by) always yields the same genome, whoever owns it. Nothing is stored in the DB.
Bump GENOME_VERSION to reshuffle the whole canvas.
"""
from __future__ import annotations

import hashlib
import random
from functools import lru_cache

GENOME_VERSION = "v1"

ADJECTIVES = [
    "Amber", "Silent", "Drowned", "Velvet", "Hollow", "Gilded", "Paper", "Sleeping", "Crooked", "Burning",
    "Frozen", "Hidden", "Wandering", "Painted", "Lucky", "Forgotten", "Electric", "Quiet", "Copper", "Midnight",
    "Salt", "Ivory", "Emerald", "Rusted", "Glass", "Lunar", "Solar", "Feral", "Tidal", "Woven",
    "Distant", "Bright", "Secret", "Little", "Northern", "Southern", "Restless", "Patient", "Wild", "Tender",
]
NOUNS = [
    "Lantern", "Harbor", "Orchard", "Archive", "Garden", "Observatory", "Chapel", "Workshop", "Atrium", "Den",
    "Lighthouse", "Library", "Greenhouse", "Vault", "Balcony", "Cellar", "Studio", "Market", "Well", "Bell",
    "Kiln", "Hive", "Nest", "Gate", "Mirror", "Compass", "Anchor", "Loom", "Furnace", "Stair",
    "Window", "Fountain", "Tower", "Burrow", "Dock", "Chamber", "Pavilion", "Grotto", "Cabin", "Spire",
]

MATERIALS = ["paper", "brick", "marble", "neon", "glass", "moss", "obsidian", "sandstone"]
LIGHTS = ["dawn", "noon", "dusk", "night", "candle"]
WEATHERS = [("clear", 30), ("dust", 20), ("rain", 14), ("snow", 10), ("fog", 10), ("fireflies", 9), ("petals", 7)]
MODES = {
    "major pentatonic": [0, 2, 4, 7, 9],
    "minor pentatonic": [0, 3, 5, 7, 10],
    "dorian": [0, 2, 3, 5, 7, 9, 10],
    "lydian": [0, 2, 4, 6, 7, 9, 11],
    "phrygian": [0, 1, 3, 5, 7, 8, 10],
}
NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

QUIRKS = {  # uncommon
    "overgrown": "Vines creep down the walls.",
    "lantern-lit": "A lantern that never goes out.",
    "echoing": "Every sound comes back twice.",
    "tilted": "The room leans a little to one side.",
}
RARE_TRAITS = {
    "mirror": "The floor is a perfect mirror.",
    "starfield": "The ceiling opens onto the night sky.",
    "prism": "Light splits into colors at every edge.",
    "floating": "Gravity forgot about this room.",
}
LEGENDARY_TRAITS = {
    "void": "A room carved out of nothing.",
    "aurora": "An aurora that never ends.",
    "golden": "Golden hour, forever.",
}
LANDMARK_TRAITS = {
    "heart": "The heart of the canvas. It beats.",
    "cornerstone": "One of the four stones the canvas rests on.",
}

RARITY_ORDER = ["common", "uncommon", "rare", "legendary"]


def _rng(bx: int, by: int) -> random.Random:
    digest = hashlib.sha256(f"pixel-canvas-genome:{GENOME_VERSION}:{bx}:{by}".encode()).digest()
    return random.Random(int.from_bytes(digest[:8], "big"))


def _landmark(bx: int, by: int, grid: int) -> str | None:
    mid = grid // 2
    if bx in (mid - 1, mid) and by in (mid - 1, mid):
        return "heart"
    if bx in (0, grid - 1) and by in (0, grid - 1):
        return "cornerstone"
    return None


@lru_cache(maxsize=20_000)
def genome(bx: int, by: int, grid: int = 100) -> dict:
    r = _rng(bx, by)
    name = f"The {r.choice(ADJECTIVES)} {r.choice(NOUNS)}"
    material = r.choice(MATERIALS)
    light = r.choice(LIGHTS)
    weather = r.choices([w for w, _ in WEATHERS], weights=[k for _, k in WEATHERS])[0]
    mode = r.choice(list(MODES))
    root = r.randrange(12)
    hue = r.randrange(360)
    tempo = r.choice([60, 72, 84, 96])

    roll = r.random()
    trait: str | None = None
    if roll < 0.002:
        rarity, trait = "legendary", r.choice(list(LEGENDARY_TRAITS))
    elif roll < 0.017:
        rarity, trait = "rare", r.choice(list(RARE_TRAITS))
    elif roll < 0.117:
        rarity, trait = "uncommon", r.choice(list(QUIRKS))
    else:
        rarity = "common"

    lm = _landmark(bx, by, grid)
    if lm:
        rarity, trait = "legendary", lm
        name = "The Heart" if lm == "heart" else "The Cornerstone"
        if lm == "heart":
            material, light, hue = "marble", "candle", 350

    descriptions = {**QUIRKS, **RARE_TRAITS, **LEGENDARY_TRAITS, **LANDMARK_TRAITS}
    return {
        "name": name,
        "material": material,
        "light": light,
        "weather": weather,
        "hue": hue,
        "sound": {
            "root": NOTE_NAMES[root],
            "root_midi": 48 + root,  # C3..B3
            "mode": mode,
            "intervals": MODES[mode],
            "tempo": tempo,
        },
        "rarity": rarity,
        "trait": trait,
        "trait_description": descriptions.get(trait) if trait else None,
    }


@lru_cache(maxsize=4)
def notable_blocks(grid: int = 100) -> list[dict]:
    """Every rare/legendary block on the canvas (they are fixed, so this is cached)."""
    out = []
    for by in range(grid):
        for bx in range(grid):
            g = genome(bx, by, grid)
            if g["rarity"] in ("rare", "legendary"):
                out.append({"bx": bx, "by": by, "name": g["name"], "rarity": g["rarity"], "trait": g["trait"]})
    return out
