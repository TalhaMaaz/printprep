"""Background export jobs with progress events and cancellation."""

from __future__ import annotations

import threading
import time
import traceback
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from ..engine.export import Cancelled, export
from ..engine.project import Project


@dataclass
class Job:
    id: str
    book_id: str
    out_path: Path
    status: str = "queued"          # queued | running | done | error | cancelled
    stage: str = ""
    done: int = 0
    total: int = 0
    result: dict | None = None
    error: str | None = None
    started: float = field(default_factory=time.time)
    cancel: threading.Event = field(default_factory=threading.Event)
    version: int = 0                # bumps on every change (SSE polls it)
    cond: threading.Condition = field(default_factory=threading.Condition)

    def snapshot(self) -> dict:
        return {"id": self.id, "book_id": self.book_id, "status": self.status, "stage": self.stage,
                "done": self.done, "total": self.total, "result": self.result, "error": self.error,
                "file": self.out_path.name, "elapsed": round(time.time() - self.started, 2)}

    def _bump(self, **kw) -> None:
        with self.cond:
            for k, v in kw.items():
                setattr(self, k, v)
            self.version += 1
            self.cond.notify_all()

    def wait_change(self, version: int, timeout: float) -> int:
        with self.cond:
            if self.version == version:
                self.cond.wait(timeout)
            return self.version

    @property
    def finished(self) -> bool:
        return self.status in ("done", "error", "cancelled")


class JobManager:
    def __init__(self):
        self.jobs: dict[str, Job] = {}

    def run(self, book_id: str, out_path: Path, work: Callable[[Callable, threading.Event], dict]) -> Job:
        """Run `work(progress, cancel) -> result dict` in a background thread."""
        job = Job(id=uuid.uuid4().hex[:12], book_id=book_id, out_path=out_path)
        self.jobs[job.id] = job

        def progress(stage: str, done: int, total: int) -> None:
            job._bump(stage=stage, done=done, total=total)

        def target() -> None:
            job._bump(status="running")
            try:
                job._bump(status="done", result=work(progress, job.cancel))
            except Cancelled:
                job._bump(status="cancelled")
            except Exception as e:  # surfaced to the UI
                traceback.print_exc()
                job._bump(status="error", error=f"{e.__class__.__name__}: {e}")

        threading.Thread(target=target, name=f"export-{job.id}", daemon=True).start()
        return job

    def start(self, book_id: str, project: Project, out_path: Path, workers: int | None = None) -> Job:
        proj = project.model_copy(deep=True)
        return self.run(book_id, out_path,
                        lambda progress, cancel: export(proj, out_path, workers=workers, progress=progress,
                                                        cancel=cancel).to_dict())

    def get(self, jid: str) -> Job:
        return self.jobs[jid]

    def cancel(self, jid: str) -> Job:
        job = self.jobs[jid]
        job.cancel.set()
        return job
