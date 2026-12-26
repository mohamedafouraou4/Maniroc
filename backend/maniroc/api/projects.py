"""Projects: list, create (blank or imported from LaTeX), read, update (with revision check), delete."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import current_user, get_owned_project, get_viewable_project
from ..config import get_settings
from ..models import Asset, Project, RenderJob, User, utcnow
from ..importer import MAX_SOURCE, ImportFailed, import_latex
from ..schema import Aspect, ProjectDocument, new_document

router = APIRouter(prefix="/api/projects", tags=["projects"])

Title = Annotated[str, Field(min_length=1, max_length=200)]
Visibility = Literal["private", "team", "team_copy"]


class ProjectSummary(BaseModel):
    id: str
    title: str
    visibility: str
    owner_id: int
    owner_name: str
    is_owner: bool
    revision: int
    updated_at: datetime
    aspect: str = "16:9"


class ProjectOut(ProjectSummary):
    document: ProjectDocument


class ProjectCreate(BaseModel):
    title: Title
    aspect: Aspect = "16:9"


class ProjectImport(BaseModel):
    latex: Annotated[str, Field(min_length=1, max_length=MAX_SOURCE)]
    title: Title | None = None  # defaults to the file's \title
    aspect: Aspect | None = None  # defaults to the file's \format, then 16:9


class ProjectUpdate(BaseModel):
    revision: int  # the revision the client edited; must still be current
    title: Title | None = None
    visibility: Visibility | None = None
    document: dict | None = None


def _aspect(document: str) -> str:
    try:
        aspect = json.loads(document).get("settings", {}).get("aspect")
    except (ValueError, AttributeError):
        return "16:9"
    return aspect if aspect in ("16:9", "9:16") else "16:9"


def _summary(p: Project, owner: User, user: User) -> dict:
    return dict(id=p.id, title=p.title, visibility=p.visibility, owner_id=p.owner_id,
                owner_name=owner.display_name, is_owner=p.owner_id == user.id,
                revision=p.revision, updated_at=p.updated_at, aspect=_aspect(p.document))


def _out(p: Project, db: Session, user: User) -> ProjectOut:
    owner = db.get(User, p.owner_id)
    return ProjectOut(**_summary(p, owner, user), document=ProjectDocument.model_validate_json(p.document))


@router.get("", response_model=list[ProjectSummary])
def list_projects(scope: Literal["mine", "team", "all"] = "all", user: User = Depends(current_user),
                  db: Session = Depends(get_db)):
    q = select(Project, User).join(User, User.id == Project.owner_id)
    shared = Project.visibility.in_(("team", "team_copy"))
    if scope == "mine":
        q = q.where(Project.owner_id == user.id)
    elif scope == "team":
        q = q.where(Project.owner_id != user.id, shared)
    else:
        q = q.where(or_(Project.owner_id == user.id, shared))
    rows = db.execute(q.order_by(Project.updated_at.desc()).limit(500)).all()
    return [ProjectSummary(**_summary(p, owner, user)) for p, owner in rows]


@router.post("", response_model=ProjectOut, status_code=status.HTTP_201_CREATED)
def create_project(body: ProjectCreate, user: User = Depends(current_user), db: Session = Depends(get_db)):
    p = Project(owner_id=user.id, title=body.title.strip(),
                document=new_document(body.aspect).model_dump_json())
    db.add(p)
    db.commit()
    return _out(p, db, user)


@router.post("/import", response_model=ProjectOut, status_code=status.HTTP_201_CREATED)
def import_project(body: ProjectImport, user: User = Depends(current_user), db: Session = Depends(get_db)):
    try:
        file_title, doc = import_latex(body.latex, body.aspect)
    except ImportFailed as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                            {"code": "import_failed", "issues": [i.as_dict() for i in e.issues]}) from None
    title = (body.title or file_title or "Présentation importée").strip()[:200]
    p = Project(owner_id=user.id, title=title, document=doc.model_dump_json())
    db.add(p)
    db.commit()
    return _out(p, db, user)


@router.get("/{project_id}", response_model=ProjectOut)
def get_project(project_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return _out(get_viewable_project(project_id, db, user), db, user)


@router.put("/{project_id}", response_model=ProjectOut)
def update_project(project_id: str, body: ProjectUpdate, user: User = Depends(current_user),
                   db: Session = Depends(get_db)):
    p = get_owned_project(project_id, db, user)
    if body.revision != p.revision:
        raise HTTPException(status.HTTP_409_CONFLICT, {"code": "stale_revision", "revision": p.revision})
    if body.document is not None:
        try:
            doc = ProjectDocument.model_validate(body.document)
        except ValidationError as e:
            errors = [{"loc": list(err["loc"]), "type": err["type"],
                       "msg": err["msg"].removeprefix("Value error, ")}
                      for err in e.errors(include_url=False, include_input=False, include_context=False)]
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                                {"code": "invalid_document", "errors": errors[:50]}) from None
        p.document = doc.model_dump_json()
    if body.title is not None:
        p.title = body.title.strip()
    if body.visibility is not None:
        p.visibility = body.visibility
    p.revision += 1
    p.updated_at = utcnow()
    db.commit()
    return _out(p, db, user)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_project(project_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    p = get_owned_project(project_id, db, user)
    asset_files = [a.file_name for a in db.scalars(select(Asset).where(Asset.project_id == p.id))]
    export_ids = db.scalars(select(RenderJob.id).where(RenderJob.project_id == p.id,
                                                       RenderJob.kind == "export")).all()
    db.delete(p)
    db.commit()
    # Rows go with the project (ON DELETE CASCADE); their files are removed here.
    settings = get_settings()
    for name in asset_files:
        (settings.assets_dir / name).unlink(missing_ok=True)
    for job_id in export_ids:
        (settings.exports_dir / f"{job_id}.mp4").unlink(missing_ok=True)
