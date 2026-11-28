"""
Analysis History Service — persistent OCEA analysis history with cookie-based sessions.

Mirrors services/search_history.py but stores analysis runs instead of search
queries. Each browser session is identified by the same session_id cookie, and
every successful analysis submission is recorded against that session. A stored
entry fully reconstructs the three wizard boxes (dataset / omics+genes / clinical),
so the frontend can re-apply it with one click.

Schema:
    analysis_history (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id  TEXT NOT NULL,
        dataset     TEXT NOT NULL,
        omics       TEXT NOT NULL,
        genes       TEXT,          -- JSON array
        clins       TEXT,          -- JSON array
        created_at  TEXT NOT NULL   -- ISO-8601
    )
"""
import json
import sqlite3
import uuid
import asyncio
from datetime import datetime
from typing import Optional, List, Dict, Any
from pathlib import Path

from config import APP_DATA_DB


class AnalysisHistoryService:
    def __init__(self):
        self._db_path: Optional[Path] = None
        self._ready = False

    # ── Initialization ──

    def initialize(self, db_path: Optional[Path] = None) -> None:
        """Create the database and table if they don't exist."""
        self._db_path = db_path or APP_DATA_DB
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(str(self._db_path))
        try:
            con.executescript("""
                CREATE TABLE IF NOT EXISTS analysis_history (
                    id           INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id   TEXT NOT NULL,
                    dataset      TEXT NOT NULL,
                    omics        TEXT NOT NULL,
                    genes        TEXT,
                    clins        TEXT,
                    created_at   TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_analysis_session_created
                    ON analysis_history(session_id, created_at DESC);
            """)
            con.commit()
        finally:
            con.close()
        self._ready = True

    @staticmethod
    def generate_session_id() -> str:
        return str(uuid.uuid4())

    # ── Record ──

    def record(
        self,
        session_id: str,
        dataset: str,
        omics: str,
        genes: List[str],
        clins: List[str],
    ) -> None:
        if not self._ready or not session_id:
            return
        # store sorted JSON so a re-run with the same gene/clinical set (any
        # order — the multi-gene z-score is order-independent) dedupes
        genes_j = json.dumps(sorted(genes or []))
        clins_j = json.dumps(sorted(clins or []))
        con = sqlite3.connect(str(self._db_path))
        try:
            # dedupe: an identical run already recorded for this session is not
            # recorded again (re-applying a history entry and re-running)
            dup = con.execute(
                """SELECT id FROM analysis_history
                   WHERE session_id = ? AND dataset = ? AND omics = ?
                     AND genes = ? AND clins = ?""",
                (session_id, dataset, omics, genes_j, clins_j),
            ).fetchone()
            if dup:
                return
            con.execute(
                """INSERT INTO analysis_history
                   (session_id, dataset, omics, genes, clins, created_at)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (session_id, dataset, omics, genes_j, clins_j,
                 datetime.now().isoformat(timespec="seconds")),
            )
            con.commit()
        finally:
            con.close()

    async def record_async(
        self,
        session_id: str,
        dataset: str,
        omics: str,
        genes: List[str],
        clins: List[str],
    ) -> None:
        """Async wrapper — runs the DB write in a thread executor."""
        loop = asyncio.get_event_loop()
        await loop.run_in_executor(
            None,
            self.record, session_id, dataset, omics, genes, clins,
        )

    # ── Query history ──

    def get_history(
        self,
        session_id: str,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[List[Dict[str, Any]], int]:
        """Return (items, total) for a given session, newest first.
        Each item: {id, session_id, dataset, omics, genes, clins, created_at}"""
        if not self._ready:
            return [], 0
        con = sqlite3.connect(str(self._db_path))
        con.row_factory = sqlite3.Row
        try:
            (total,) = con.execute(
                "SELECT COUNT(*) FROM analysis_history WHERE session_id = ?",
                (session_id,),
            ).fetchone()
            rows = con.execute(
                """SELECT id, session_id, dataset, omics, genes, clins, created_at
                   FROM analysis_history
                   WHERE session_id = ?
                   ORDER BY created_at DESC
                   LIMIT ? OFFSET ?""",
                (session_id, limit, offset),
            ).fetchall()
            items = []
            for r in rows:
                items.append({
                    "id": r["id"],
                    "dataset": r["dataset"],
                    "omics": r["omics"],
                    "genes": json.loads(r["genes"] or "[]"),
                    "clins": json.loads(r["clins"] or "[]"),
                    "created_at": r["created_at"],
                })
            return items, total
        finally:
            con.close()

    async def get_history_async(
        self, session_id: str, limit: int = 50, offset: int = 0
    ) -> tuple[List[Dict[str, Any]], int]:
        loop = asyncio.get_event_loop()
        return await loop.run_in_executor(
            None, self.get_history, session_id, limit, offset
        )

    # ── Delete ──

    def delete_entry(self, entry_id: int, session_id: str) -> bool:
        """Delete a single entry — only if it belongs to this session."""
        if not self._ready:
            return False
        con = sqlite3.connect(str(self._db_path))
        try:
            cur = con.execute(
                "DELETE FROM analysis_history WHERE id = ? AND session_id = ?",
                (entry_id, session_id),
            )
            con.commit()
            return cur.rowcount > 0
        finally:
            con.close()

    async def delete_entry_async(self, entry_id: int, session_id: str) -> bool:
        loop = asyncio.get_event_loop()
        return await loop.run_in_executor(None, self.delete_entry, entry_id, session_id)

    def clear_history(self, session_id: str) -> int:
        """Clear all analysis history for the session."""
        if not self._ready:
            return 0
        con = sqlite3.connect(str(self._db_path))
        try:
            cur = con.execute(
                "DELETE FROM analysis_history WHERE session_id = ?",
                (session_id,),
            )
            con.commit()
            return cur.rowcount
        finally:
            con.close()

    async def clear_history_async(self, session_id: str) -> int:
        loop = asyncio.get_event_loop()
        return await loop.run_in_executor(None, self.clear_history, session_id)


# module-level singleton, initialized in main.py
analysis_history = AnalysisHistoryService()
