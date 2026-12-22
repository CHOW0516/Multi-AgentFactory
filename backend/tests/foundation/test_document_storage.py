import uuid

from sqlalchemy import select

from app.agents.order.documents import ensure_document
from app.core.config import settings
from app.document_storage import audit_documents
from app.models import SourceDocument


async def test_backfill_only_valid_missing_originals(db_session, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "document_storage_path", str(tmp_path))
    identifier = uuid.uuid4()
    name = f"{identifier.hex}.pdf"
    row = SourceDocument(id=identifier, file_name="po.pdf", file_path=name, mime_type="application/pdf")
    db_session.add(row)
    await db_session.commit()
    path = tmp_path / name
    query = select(SourceDocument.file_content).where(SourceDocument.id == identifier)
    assert not await audit_documents(apply=True)
    path.write_bytes(b"not a purchase order")
    assert not await audit_documents(apply=True)
    original = b"%PDF-1.4\noriginal"
    path.write_bytes(original)
    assert not await audit_documents()
    assert await db_session.scalar(query) is None
    assert await audit_documents(apply=True)
    path.write_bytes(b"%PDF-1.4\nchanged")
    assert await audit_documents(apply=True)
    assert await db_session.scalar(query) == original
    path.write_bytes(b"%PDF-1.4\ncorrupt!")
    assert (await ensure_document(row)).read_bytes() == original
    assert await db_session.scalar(query) == original
    path.unlink()
    assert (await ensure_document(row)).read_bytes() == original
    db_session.expunge(row)
    path.write_bytes(b"truncated")
    assert (await ensure_document(row)).read_bytes() == original
