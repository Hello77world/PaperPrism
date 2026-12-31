from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from backend.schemas import (
    PaperBatchFolderRequest,
    PaperBatchFolderResponse,
    PaperFolderCreateRequest,
    PaperFolderItem,
    PaperFolderUpdateRequest,
)
from backend.storage import db

router = APIRouter()


@router.get("/api/folders", response_model=list[PaperFolderItem])
async def list_folders() -> list[PaperFolderItem]:
    return [PaperFolderItem(**f) for f in db.list_folders()]


@router.post("/api/folders", response_model=PaperFolderItem)
async def create_folder(payload: PaperFolderCreateRequest) -> PaperFolderItem:
    try:
        folder = db.create_folder(name=payload.name, color=payload.color)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return PaperFolderItem(**folder)


@router.patch("/api/folders/{folder_id}", response_model=PaperFolderItem)
async def update_folder(
    folder_id: str,
    payload: PaperFolderUpdateRequest,
) -> PaperFolderItem:
    try:
        updated = db.update_folder(
            folder_id,
            name=payload.name,
            color=payload.color,
            sort_order=payload.sort_order,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="文件夹不存在。")
    return PaperFolderItem(**updated)


@router.delete("/api/folders/{folder_id}")
async def delete_folder(folder_id: str) -> dict[str, Any]:
    deleted = db.delete_folder(folder_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="文件夹不存在。")
    return {"deleted": True, "id": folder_id}


@router.post("/api/papers/batch-folder", response_model=PaperBatchFolderResponse)
async def batch_assign_paper_folder(
    payload: PaperBatchFolderRequest,
) -> PaperBatchFolderResponse:
    clean_folder_id = (payload.folder_id or "").strip() or None
    if clean_folder_id is not None and db.get_folder(clean_folder_id) is None:
        raise HTTPException(status_code=404, detail="目标文件夹不存在。")
    updated = db.batch_assign_papers_folder(payload.paper_ids, clean_folder_id)
    return PaperBatchFolderResponse(updated=updated, folder_id=clean_folder_id)
