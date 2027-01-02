from __future__ import annotations

import asyncio

from fastapi import APIRouter, Query, Request

from backend.config import has_env_deepseek, has_env_gemini
from backend.schemas import (
    AccountBalanceResponse,
    HealthResponse,
    ModelsListResponse,
    SearchResponse,
    SearchResultItem,
    SearchScope,
    UpdateCheckResponse,
)
from backend.services.diagnostics import AppDiagnosticError, diagnose_llm_exception
from backend.services.update_checker import check_for_updates
from backend.storage import db

router = APIRouter()


@router.get("/api/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        has_env_deepseek=has_env_deepseek(),
        has_env_gemini=has_env_gemini(),
    )


@router.get("/api/system/update-check", response_model=UpdateCheckResponse)
async def system_update_check(
    force: bool = Query(default=False, description="是否绕过服务端缓存强制检查更新"),
) -> UpdateCheckResponse:
    return await check_for_updates(force=force)


@router.post("/api/models", response_model=ModelsListResponse)
async def list_available_models(request: Request) -> ModelsListResponse:
    from backend.services.llm_client import fetch_available_models

    headers = dict(request.headers)
    try:
        return await fetch_available_models(headers)
    except Exception as exc:
        status_code, diagnostic = diagnose_llm_exception(
            exc,
            provider=headers.get("x-llm-provider", ""),
            model=headers.get("x-llm-model", ""),
            api_key=headers.get("x-llm-api-key", ""),
        )
        raise AppDiagnosticError(status_code=status_code, diagnostic=diagnostic) from exc


@router.post("/api/account/balance", response_model=AccountBalanceResponse)
async def get_account_balance(request: Request) -> AccountBalanceResponse:
    from backend.services.llm_client import fetch_account_balance

    headers = dict(request.headers)
    try:
        return await fetch_account_balance(headers)
    except Exception as exc:
        status_code, diagnostic = diagnose_llm_exception(
            exc,
            provider=headers.get("x-llm-provider", ""),
            model=headers.get("x-llm-model", ""),
            api_key=headers.get("x-llm-api-key", ""),
        )
        raise AppDiagnosticError(status_code=status_code, diagnostic=diagnostic) from exc


@router.get("/api/search", response_model=SearchResponse)
async def search_library(
    q: str = Query(default="", description="搜索关键词"),
    scope: SearchScope = Query(default="all", description="检索范围"),
    limit: int = Query(default=30, ge=1, le=200, description="返回条数上限"),
) -> SearchResponse:
    result = await asyncio.to_thread(db.search_papers, query=q, scope=scope, limit=limit)
    return SearchResponse(
        query=result["query"],
        scope=result["scope"],
        total=result["total"],
        counts=result["counts"],
        items=[SearchResultItem(**item) for item in result["items"]],
    )
