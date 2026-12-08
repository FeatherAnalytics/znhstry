"""Writes an interruption cannot leave half done: to a `.tmp` beside the file, then renamed."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import polars as pl


def _swap(path: Path, write: Callable[[Path], object]) -> None:
    tmp = path.with_name(path.name + ".tmp")
    write(tmp)
    tmp.replace(path)


def write_parquet(df: pl.DataFrame, path: Path) -> None:
    _swap(path, lambda tmp: df.write_parquet(tmp, compression="zstd"))


def write_text(path: Path, text: str) -> None:
    _swap(path, lambda tmp: tmp.write_text(text, encoding="utf-8"))


def write_bytes(path: Path, body: bytes) -> None:
    _swap(path, lambda tmp: tmp.write_bytes(body))
