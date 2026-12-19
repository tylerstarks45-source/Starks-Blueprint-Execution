#!/usr/bin/env python3
"""Compatibility wrapper for the Node.js Orval export-collision resolver."""

from __future__ import annotations

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RESOLVER = ROOT / "scripts" / "audit" / "phase43_resolve_zod_export_collisions.mjs"

raise SystemExit(subprocess.call(["node", str(RESOLVER)], cwd=ROOT))
