"""Shared paths and durable writes for first-party uploaded media."""
from __future__ import annotations

import errno
import os
import shutil
import tempfile
from pathlib import Path
from typing import BinaryIO


LEGACY_UPLOADS_DIR = Path(__file__).resolve().parent / "uploads"
UPLOADS_DIR = Path(
    os.environ.get("UPLOADS_DIR") or str(LEGACY_UPLOADS_DIR)
).expanduser()

STORAGE_FULL_MESSAGE = (
    "Le stockage du serveur est plein ou ne dispose pas d’assez d’espace. "
    "Libérez de l’espace, puis réessayez."
)


def configured_uploads_dir() -> Path:
    """Return the upload root selected for this process."""
    return Path(
        os.environ.get("UPLOADS_DIR") or str(LEGACY_UPLOADS_DIR)
    ).expanduser()


def write_upload(
    filename: str,
    data: bytes,
    uploads_dir: Path | None = None,
    *,
    allow_existing_identical: bool = False,
) -> Path:
    """Atomically create an upload without replacing another file.

    Production sets UPLOADS_DIR to the Docker volume. The local fallback is
    retained for previews and development, where no production volume exists.
    """
    if (
        not filename
        or Path(filename).name != filename
        or filename in {".", ".."}
        or "\x00" in filename
    ):
        raise ValueError("Nom de fichier invalide.")

    root = Path(uploads_dir) if uploads_dir is not None else configured_uploads_dir()
    root.mkdir(parents=True, exist_ok=True)
    destination = root / filename
    if destination.exists():
        if allow_existing_identical and destination.is_file():
            with destination.open("rb") as existing:
                if existing.read() == data:
                    return destination
        raise FileExistsError(f"Le fichier {filename} existe déjà.")
    temp_path: str | None = None
    try:
        fd, temp_path = tempfile.mkstemp(
            prefix=f".{filename}.", suffix=".uploading", dir=root,
        )
        with os.fdopen(fd, "wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        # A hard link publishes the complete file atomically and fails rather
        # than overwriting a file if a generated name is ever reused.
        try:
            os.link(temp_path, destination)
        except FileExistsError:
            if allow_existing_identical and destination.is_file():
                with destination.open("rb") as existing:
                    if existing.read() == data:
                        return destination
            raise
        return destination
    finally:
        if temp_path:
            try:
                os.unlink(temp_path)
            except FileNotFoundError:
                pass


def write_upload_stream(
    filename: str,
    source: BinaryIO,
    uploads_dir: Path | None = None,
    *,
    expected_size: int | None = None,
    chunk_size: int = 1024 * 1024,
) -> tuple[Path, int]:
    """Atomically copy an upload stream using available disk space, not a size cap."""
    if (
        not filename
        or Path(filename).name != filename
        or filename in {".", ".."}
        or "\x00" in filename
    ):
        raise ValueError("Nom de fichier invalide.")
    root = Path(uploads_dir) if uploads_dir is not None else configured_uploads_dir()
    root.mkdir(parents=True, exist_ok=True)
    destination = root / filename
    if destination.exists():
        raise FileExistsError(f"Le fichier {filename} existe déjà.")
    try:
        free_at_start = shutil.disk_usage(root).free
    except OSError as error:
        raise OSError(errno.ENOSPC, STORAGE_FULL_MESSAGE) from error
    if expected_size is not None and expected_size > free_at_start:
        raise OSError(errno.ENOSPC, STORAGE_FULL_MESSAGE)

    temp_path: str | None = None
    written = 0
    try:
        fd, temp_path = tempfile.mkstemp(
            prefix=f".{filename}.", suffix=".uploading", dir=root,
        )
        with os.fdopen(fd, "wb") as output:
            while True:
                chunk = source.read(chunk_size)
                if not chunk:
                    break
                if written + len(chunk) > free_at_start:
                    raise OSError(errno.ENOSPC, STORAGE_FULL_MESSAGE)
                output.write(chunk)
                written += len(chunk)
            if expected_size is not None and written != expected_size:
                raise ValueError("Le fichier reçu ne correspond pas à sa taille annoncée.")
            output.flush()
            os.fsync(output.fileno())
        os.link(temp_path, destination)
        return destination, written
    finally:
        if temp_path:
            try:
                os.unlink(temp_path)
            except FileNotFoundError:
                pass
