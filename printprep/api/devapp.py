"""Module-level app for `uvicorn --reload` (dev only)."""

from .app import create_app

app = create_app()
