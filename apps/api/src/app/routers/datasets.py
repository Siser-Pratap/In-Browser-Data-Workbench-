"""Opt-in raw file storage for datasets.

Flow: `POST upload-url` (quota + type checked, key reserved) -> client PUTs the
bytes straight to S3/MinIO -> `POST upload-complete` verifies what actually
landed and flips `storage_mode` to `uploaded`. The API never sees the bytes.
"""

from fastapi import APIRouter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.deps import CurrentUser, DbSession, Storage, Workspaces
from ..db.models import Dataset, Workspace
from ..schemas.workspace import (
    DatasetResponse,
    DownloadUrlResponse,
    UploadCompleteRequest,
    UploadUrlRequest,
    UploadUrlResponse,
    UsageResponse,
)
from ..services.permissions import NotVisible, require
from ..services.storage_service import ALLOWED_EXTENSIONS, InvalidUpload, extension_of
from ..services.workspace_service import touch
from .serializers import to_dataset_response

router = APIRouter(tags=["storage"])


async def load_dataset(db: AsyncSession, workspace: Workspace, dataset_id: str) -> Dataset:
    import uuid

    try:
        did = uuid.UUID(dataset_id)
    except (ValueError, TypeError) as exc:
        raise NotVisible("Dataset not found") from exc
    row = (
        await db.execute(
            select(Dataset).where(Dataset.id == did, Dataset.workspace_id == workspace.id)
        )
    ).scalar_one_or_none()
    if row is None:
        raise NotVisible("Dataset not found")
    return row


async def load_uploaded_dataset(
    db: AsyncSession, workspace: Workspace, dataset_id: str
) -> Dataset:
    dataset = await load_dataset(db, workspace, dataset_id)
    if dataset.storage_mode != "uploaded" or not dataset.storage_key:
        raise InvalidUpload("This dataset has no uploaded file")
    return dataset


@router.post(
    "/workspaces/{workspace_id}/datasets/{dataset_id}/upload-url",
    response_model=UploadUrlResponse,
    operation_id="createDatasetUploadUrl",
)
async def create_upload_url(
    workspace_id: str,
    dataset_id: str,
    body: UploadUrlRequest,
    user: CurrentUser,
    db: DbSession,
    service: Workspaces,
    storage: Storage,
) -> UploadUrlResponse:
    workspace = await service.get(db, workspace_id)
    require("write", workspace, user)
    dataset = await load_dataset(db, workspace, dataset_id)

    ext = storage.validate(body.filename, body.byte_size)
    await service.check_quota(db, user, body.byte_size)

    key = storage.build_key(workspace.id, dataset.id, ext)
    url = storage.presign_put(key, body.content_type or ALLOWED_EXTENSIONS[ext])

    # The new file is only reserved here; the dataset keeps pointing at its
    # current file until upload-complete confirms the new one landed. An
    # earlier upload that never completed is replaced.
    if dataset.pending_storage_key and dataset.pending_storage_key != key:
        storage.delete(dataset.pending_storage_key)
    dataset.pending_storage_key = key
    if dataset.storage_mode != "uploaded":
        # Nothing stored yet, so nothing to keep consistent with.
        dataset.source_filename = body.filename
    await db.commit()

    return UploadUrlResponse(
        upload_url=url,
        storage_key=key,
        expires_in=storage.presign_ttl_seconds,
        max_bytes=storage.max_file_bytes,
    )


@router.post(
    "/workspaces/{workspace_id}/datasets/{dataset_id}/upload-complete",
    response_model=DatasetResponse,
    operation_id="completeDatasetUpload",
)
async def complete_upload(
    workspace_id: str,
    dataset_id: str,
    body: UploadCompleteRequest,
    user: CurrentUser,
    db: DbSession,
    service: Workspaces,
    storage: Storage,
) -> DatasetResponse:
    workspace = await service.get(db, workspace_id)
    require("write", workspace, user)
    dataset = await load_dataset(db, workspace, dataset_id)
    if not dataset.pending_storage_key:
        if dataset.storage_mode == "uploaded" and dataset.storage_key:
            # A retried upload-complete: the file is already counted, so
            # report it again rather than failing or counting it twice.
            return to_dataset_response(dataset)
        raise InvalidUpload("No upload was started for this dataset")
    key = dataset.pending_storage_key

    def discard(message: str) -> InvalidUpload:
        storage.delete(key)
        dataset.pending_storage_key = None
        return InvalidUpload(message)

    # Trust the object store, not the client, for what actually landed.
    actual = storage.head(key)
    if actual["byte_size"] > storage.max_file_bytes:
        error = discard(f"File exceeds the {storage.max_file_bytes} byte limit")
        await db.commit()
        raise error
    if body.checksum and actual["checksum"] and body.checksum != actual["checksum"]:
        error = discard("Checksum mismatch; the upload was discarded")
        await db.commit()
        raise error

    # The file being replaced stops counting once the new one is in.
    await service.check_quota(db, user, actual["byte_size"], replacing=dataset)

    previous = dataset.storage_key
    dataset.storage_key = key
    dataset.pending_storage_key = None
    dataset.format = extension_of(key)
    if body.filename:
        dataset.source_filename = body.filename
    dataset.byte_size = actual["byte_size"]
    dataset.checksum = actual["checksum"]
    dataset.storage_mode = "uploaded"
    touch(workspace)
    await db.commit()
    if previous and previous != key:
        storage.delete(previous)
    await db.refresh(dataset)
    return to_dataset_response(dataset)


@router.get(
    "/workspaces/{workspace_id}/datasets/{dataset_id}/download-url",
    response_model=DownloadUrlResponse,
    operation_id="getDatasetDownloadUrl",
)
async def get_download_url(
    workspace_id: str,
    dataset_id: str,
    user: CurrentUser,
    db: DbSession,
    service: Workspaces,
    storage: Storage,
) -> DownloadUrlResponse:
    """Re-attach uploaded data on another machine."""
    workspace = await service.get(db, workspace_id)
    require("read_data", workspace, user)
    dataset = await load_uploaded_dataset(db, workspace, dataset_id)
    return DownloadUrlResponse(
        download_url=storage.presign_get(dataset.storage_key or ""),
        expires_in=storage.presign_ttl_seconds,
    )


@router.get("/users/me/usage", response_model=UsageResponse, operation_id="getStorageUsage")
async def get_usage(user: CurrentUser, db: DbSession, service: Workspaces) -> UsageResponse:
    used, count = await service.used_bytes(db, user)
    return UsageResponse(
        used_bytes=used, quota_bytes=service.storage_quota_bytes, dataset_count=count
    )
