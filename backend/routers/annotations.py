from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException

from backend.routers.deps import _ensure_fresh_demo_or_get
from backend.schemas import (
    PaperAnnotationCreateRequest,
    PaperAnnotationItem,
    PaperAnnotationUpdateRequest,
)
from backend.storage import db

router = APIRouter()


@router.get("/api/papers/{paper_id}/annotations", response_model=list[PaperAnnotationItem])
async def list_paper_annotations(paper_id: str) -> list[PaperAnnotationItem]:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    annotations = db.list_annotations(paper_id)
    return [PaperAnnotationItem(**a) for a in annotations]


@router.post("/api/papers/{paper_id}/annotations", response_model=PaperAnnotationItem)
async def create_paper_annotation(
    paper_id: str,
    payload: PaperAnnotationCreateRequest,
) -> PaperAnnotationItem:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    created = db.create_annotation(
        paper_id,
        page=payload.page,
        quote=payload.quote,
        note=payload.note,
        color=payload.color,
        kind=payload.kind,
        rects=[r.model_dump() for r in payload.rects],
    )
    return PaperAnnotationItem(**created)


@router.patch("/api/papers/{paper_id}/annotations/{annotation_id}", response_model=PaperAnnotationItem)
async def update_paper_annotation(
    paper_id: str,
    annotation_id: str,
    payload: PaperAnnotationUpdateRequest,
) -> PaperAnnotationItem:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    updated = db.update_annotation(
        paper_id,
        annotation_id,
        quote=payload.quote,
        note=payload.note,
        color=payload.color,
        kind=payload.kind,
        rects=[r.model_dump() for r in payload.rects] if payload.rects is not None else None,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="批注不存在。")
    return PaperAnnotationItem(**updated)


@router.delete("/api/papers/{paper_id}/annotations/{annotation_id}")
async def delete_paper_annotation(paper_id: str, annotation_id: str) -> dict[str, Any]:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    deleted = db.delete_annotation(paper_id, annotation_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="批注不存在。")
    return {"deleted": True, "id": annotation_id}
