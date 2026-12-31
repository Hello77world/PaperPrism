from __future__ import annotations

from backend.routers.analysis import router as analysis_router
from backend.routers.annotations import router as annotations_router
from backend.routers.chats import router as chats_router
from backend.routers.folders import router as folders_router
from backend.routers.papers import router as papers_router
from backend.routers.system import router as system_router

__all__ = [
    "analysis_router",
    "annotations_router",
    "chats_router",
    "folders_router",
    "papers_router",
    "system_router",
]
