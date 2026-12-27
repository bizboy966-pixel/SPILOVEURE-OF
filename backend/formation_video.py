"""Short-lived, range-enabled delivery for private training videos."""
from __future__ import annotations

import mimetypes
import re
from pathlib import Path
from typing import Iterator

from fastapi import HTTPException, Request
from fastapi.responses import StreamingResponse

from auth import decode_token, JWT_ALGORITHM, JWT_SECRET

VIDEO_TICKET_TTL_SECONDS = 6 * 60 * 60
_SINGLE_RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")


def create_video_ticket(
    *,
    formation_id: str,
    user_id: str,
    asset_id: str = "",
    filename: str = "",
    part: int | None = None,
) -> str:
    import jwt
    from datetime import datetime, timedelta, timezone

    now = datetime.now(timezone.utc)
    return jwt.encode(
        {
            "sub": user_id,
            "purpose": "formation_video",
            "formation_id": formation_id,
            "asset_id": asset_id,
            "filename": filename,
            "part": part,
            "iat": now,
            "exp": now + timedelta(seconds=VIDEO_TICKET_TTL_SECONDS),
        },
        JWT_SECRET,
        algorithm=JWT_ALGORITHM,
    )


def read_video_ticket(token: str, formation_id: str) -> dict:
    try:
        payload = decode_token(token)
    except Exception:
        raise HTTPException(401, "Lien de lecture expiré. Relancez la vidéo.") from None
    if (
        payload.get("purpose") != "formation_video"
        or payload.get("formation_id") != formation_id
        or not payload.get("sub")
    ):
        raise HTTPException(403, "Lien de lecture invalide.")
    return payload


def serve_video_range(path: Path, request: Request, content_type: str | None = None):
    """Stream a file and implement one HTTP byte range for seeking."""
    path = Path(path)
    try:
        file_size = path.stat().st_size
    except OSError:
        raise HTTPException(404, "Vidéo introuvable.") from None
    if not path.is_file():
        raise HTTPException(404, "Vidéo introuvable.")

    media_type = content_type or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
        "Content-Disposition": f'inline; filename="{path.name}"',
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
    }
    range_header = request.headers.get("range")
    start, end = 0, max(0, file_size - 1)
    status_code = 200
    if range_header:
        match = _SINGLE_RANGE.match(range_header.strip())
        if not match or file_size == 0:
            return _range_not_satisfiable(file_size)
        first, last = match.groups()
        if not first:
            suffix_length = int(last or 0)
            if suffix_length <= 0:
                return _range_not_satisfiable(file_size)
            start = max(0, file_size - suffix_length)
        else:
            start = int(first)
            end = int(last) if last else end
        if start >= file_size or end < start:
            return _range_not_satisfiable(file_size)
        end = min(end, file_size - 1)
        status_code = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"

    content_length = max(0, end - start + 1)
    headers["Content-Length"] = str(content_length)

    def stream() -> Iterator[bytes]:
        with path.open("rb") as file:
            file.seek(start)
            remaining = content_length
            while remaining:
                block = file.read(min(1024 * 1024, remaining))
                if not block:
                    break
                remaining -= len(block)
                yield block

    return StreamingResponse(
        stream(),
        status_code=status_code,
        media_type=media_type,
        headers=headers,
    )


def _range_not_satisfiable(file_size: int):
    return StreamingResponse(
        iter(()),
        status_code=416,
        headers={
            "Content-Range": f"bytes */{file_size}",
            "Accept-Ranges": "bytes",
            "Cache-Control": "private, no-store",
        },
    )
