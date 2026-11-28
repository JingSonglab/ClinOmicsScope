"""
Analysis History API — record and retrieve OCEA analysis history.

Uses the same cookie-based session_id as the search history so a browser
session's analysis runs are isolated per visitor.
"""
from fastapi import APIRouter, Request, Response, HTTPException, Query
from pydantic import BaseModel
from typing import List

from services.analysis.analysis_history import analysis_history
from services.session import get_or_create_session as _get_or_create_session

router = APIRouter(prefix="/api/analysis-history", tags=["Analysis History"])


class AnalysisHistoryEntry(BaseModel):
    dataset: str
    omics: str
    genes: List[str] = []
    clins: List[str] = []


@router.get("")
async def get_analysis_history(
    request: Request,
    response: Response,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    """Retrieve analysis history for the current session, newest-first."""
    session_id = _get_or_create_session(request, response)
    items, total = await analysis_history.get_history_async(
        session_id, limit=limit, offset=offset
    )
    return {"total": total, "items": items}


@router.post("")
async def add_analysis_history(
    entry: AnalysisHistoryEntry,
    request: Request,
    response: Response,
):
    """Record an analysis submission (dataset / omics / genes / clins)."""
    session_id = _get_or_create_session(request, response)
    await analysis_history.record_async(
        session_id, entry.dataset, entry.omics, entry.genes, entry.clins
    )
    return {"status": "recorded"}


@router.delete("/{entry_id}")
async def delete_analysis_entry(entry_id: int, request: Request, response: Response):
    """Delete a single analysis history entry (scoped to the current session)."""
    session_id = _get_or_create_session(request, response)
    deleted = await analysis_history.delete_entry_async(entry_id, session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Entry not found")
    return {"status": "deleted"}


@router.delete("")
async def clear_analysis_history(request: Request, response: Response):
    """Clear all analysis history for the current session."""
    session_id = _get_or_create_session(request, response)
    count = await analysis_history.clear_history_async(session_id)
    return {"status": "cleared", "deleted": count}
