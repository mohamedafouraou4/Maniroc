"""LaTeX check for live validation in the editor, and the allowlist for the docs page."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from ..deps import current_user
from ..latex import ALLOWED_COMMANDS, ALLOWED_ENVIRONMENTS, MAX_LENGTH, check_latex

router = APIRouter(prefix="/api/latex", tags=["latex"], dependencies=[Depends(current_user)])


class CheckIn(BaseModel):
    latex: Annotated[str, Field(max_length=MAX_LENGTH * 2)]
    mode: Literal["math", "text"] = "math"


@router.post("/check")
def check(body: CheckIn):
    return {"errors": [e.as_dict() for e in check_latex(body.latex, body.mode)]}


@router.get("/allowlist")
def allowlist():
    return {"commands": sorted(ALLOWED_COMMANDS), "environments": sorted(ALLOWED_ENVIRONMENTS),
            "max_length": MAX_LENGTH}
