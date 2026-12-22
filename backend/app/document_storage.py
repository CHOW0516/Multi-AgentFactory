"""Audit legacy local files, optionally copying validated originals into PostgreSQL."""

import argparse
import asyncio
from hashlib import sha256
from pathlib import Path

from sqlalchemy import select

from app.agents.order.documents import missing_content, persist_original
from app.agents.order.intake import DOCUMENT_TYPES, MAX_DOCUMENT_BYTES, Attachment, document_path
from app.core.db import session_scope
from app.mail.content import signature_ok
from app.models import SourceDocument, WorkflowRun


def read_local(document, expected):
    name = document.file_path
    suffix = Path(name).suffix.lower()
    if name != f"{document.id.hex}{suffix}" or DOCUMENT_TYPES.get(suffix) != document.mime_type:
        raise ValueError("unexpected original path or type")
    path = document_path(name)
    with path.open("rb") as source:
        data = source.read(MAX_DOCUMENT_BYTES + 1)
    if not signature_ok(Attachment(name, data)):
        raise ValueError("invalid local file")
    if expected and sha256(data).hexdigest() != expected:
        raise ValueError("drawing checksum mismatch")
    return data


async def audit_documents(*, apply=False):
    async with session_scope() as session:
        ids = list(await session.scalars(select(SourceDocument.id).where(missing_content())))
        hashes = {}
        if ids:
            for mapping in await session.scalars(select(WorkflowRun.attempts["design_upload_hashes"])):
                if mapping:
                    hashes.update({identifier: digest for digest, identifier in mapping.items()})

    saved = unavailable = 0
    for identifier in ids:
        async with session_scope() as session:
            document = await session.scalar(select(SourceDocument).where(
                SourceDocument.id == identifier, missing_content()
            ))
            if document is None:
                continue
            try:
                data = await asyncio.to_thread(read_local, document, hashes.get(str(identifier)))
            except (ValueError, OSError) as error:
                print(f"Unavailable {identifier} ({type(error).__name__})")
                unavailable += 1
                continue
            if apply and await persist_original(session, document, data):
                saved += 1
    print(f"Missing database copies at start: {len(ids)}, saved: {saved}, unavailable locally: {unavailable}")
    return unavailable == 0 and (apply or not ids)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Import missing originals from a trusted local volume")
    raise SystemExit(0 if asyncio.run(audit_documents(apply=parser.parse_args().apply)) else 1)
