"""
session.py -- cookie-based visitor session for the analysis backend.

The cookie name and lifetime match MetaDataScope's search history
(`mdscope_session`, 1 year, path=/), so one browser carries one session identity
across both sites and analysis history rows stay attributable to the session_id
the corpus site already issued.

Before the split this helper lived in routers/search_history_router.py, which
dragged the whole search-history router into the analysis service.
"""
import uuid

from fastapi import Request, Response

COOKIE_NAME = "mdscope_session"
COOKIE_MAX_AGE = 365 * 24 * 3600  # 1 year


def get_or_create_session(request: Request, response: Response) -> str:
    """Return the session_id cookie, creating and setting one when absent."""
    session_id = request.cookies.get(COOKIE_NAME)
    if not session_id:
        session_id = str(uuid.uuid4())
        response.set_cookie(
            key=COOKIE_NAME,
            value=session_id,
            max_age=COOKIE_MAX_AGE,
            httponly=True,
            samesite="lax",
        )
    return session_id
