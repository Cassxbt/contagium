"""Secondhand exposure in cross-border banking, traced as a Relate graph."""

import os
from pathlib import Path

__version__ = "0.1.0"

DATA = Path(__file__).resolve().parents[2] / "data"
STORE = Path(os.environ.get("CONTAGIUM_STORE", DATA / "contagium.rl"))
