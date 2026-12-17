from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
import unicodedata
from pathlib import Path
from typing import Any, Optional

import httpx

logger = logging.getLogger("server")

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from muse_ai.auth import MuseAuth
from muse_ai.client import MuseClient
from muse_ai.errors import MuseAuthError
from muse_ai.media import extract_session_ids, extract_video_refs, VideoRef

BASE_DIR = Path(__file__).resolve().parent
STATE_DIR = BASE_DIR / ".muse-state"
OUTPUTS_DIR = BASE_DIR / "outputs"
UPLOADS_DIR = BASE_DIR / "uploads"
STATIC_DIR = BASE_DIR / "static"
VOICE_PREVIEWS_DIR = STATIC_DIR / "voice_previews"
MOVIES_DIR = OUTPUTS_DIR / "movies"

OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
STATIC_DIR.mkdir(parents=True, exist_ok=True)
STATE_DIR.mkdir(parents=True, exist_ok=True)
VOICE_PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="23zô AI Studio", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Global auth session tracking for OTP login
pending_auth: Optional[MuseAuth] = None
pending_email: Optional[str] = None
active_client: Optional[MuseClient] = None
client_lock = asyncio.Lock()


# Models
class RequestOtpModel(BaseModel):
    email: str
    region: str = "US"


class VerifyOtpModel(BaseModel):
    otp_code: str


class VerifyPasswordModel(BaseModel):
    password: str


class TwoFactorSendModel(BaseModel):
    method_id: str


class TwoFactorVerifyModel(BaseModel):
    method_id: str
    code: str


class VideoGenerateModel(BaseModel):
    prompt: str
    dialogue: Optional[str] = None
    image_paths: list[str] = []
    aspect_ratio: str = "16:9"
    duration: Optional[int] = 5
    is_continuation: bool = False
    previous_video_url: Optional[str] = None
    session_id: Optional[str] = None
    scene_index: int = 1
    style_preset: Optional[str] = None
    character_voices: Optional[dict[str, str]] = None
    enable_narration: bool = False
    is_retry: bool = False
    output_category: Optional[str] = None
    project_id: Optional[str] = None
    project_name: Optional[str] = None
    timeout: float = 600.0


class ImageGenerateModel(BaseModel):
    prompt: str
    image_paths: list[str] = []
    aspect_ratio: str = "1:1"
    style_preset: Optional[str] = None
    output_category: Optional[str] = None
    project_id: Optional[str] = None
    project_name: Optional[str] = None
    subfolder: Optional[str] = None


class ChatModel(BaseModel):
    prompt: str
    session_id: Optional[str] = None
    image_paths: list[str] = []


class MovieBreakdownModel(BaseModel):
    script: str
    style_preset: Optional[str] = "Điện ảnh HD Hollywood"
    aspect_ratio: Optional[str] = "16:9"
    target_scenes: Optional[int | str] = "auto"
    enable_narration: bool = False


class MergeVideosModel(BaseModel):
    video_urls: list[str]
    output_filename: Optional[str] = None
    output_category: Optional[str] = None
    project_id: Optional[str] = None
    project_name: Optional[str] = None


class CharacterPortraitRequest(BaseModel):
    character_id: str
    character_name: str
    character_description: str
    style_preset: Optional[str] = "Điện ảnh HD Hollywood"
    angle_index: int = 1  # 1: Cận cảnh mặt, 2: Bán thân 3/4, 3: Toàn thân đứng
    reference_image_paths: list[str] = []


ACCOUNTS_DIR = STATE_DIR / "accounts"
ACCOUNTS_CONFIG_FILE = STATE_DIR / "accounts_config.json"
ACCOUNT_FEATURES = [
    {"id": "chat", "label": "Chat / Trợ lý Đạo diễn", "icon": "sparkles"},
    {"id": "video", "label": "Tạo Video AI", "icon": "clapperboard"},
    {"id": "image", "label": "Tạo Ảnh Nghệ Thuật", "icon": "palette"},
    {"id": "script", "label": "Viết Kịch Bản / Phim AI", "icon": "film"},
]
ACCOUNT_FEATURE_IDS = [f["id"] for f in ACCOUNT_FEATURES]
_clients_pool: dict[str, MuseClient] = {}
_account_quota_cache: dict[str, dict[str, Any]] = {}
_account_consecutive_errors: dict[str, dict[str, Any]] = {}
ACCOUNT_CONSECUTIVE_ERROR_THRESHOLD = 3
ACCOUNT_COOLDOWN_SECONDS = 30 * 60  # 30 minutes


def _normalize_account_error(err_msg: Optional[str]) -> str:
    return " ".join(str(err_msg or "").strip().split())


def _get_account_cooldown_remaining(acc_id: str) -> int:
    entry = _account_consecutive_errors.get(acc_id)
    if not entry:
        return 0
    cooldown_until = float(entry.get("cooldown_until") or 0)
    rem = cooldown_until - time.time()
    if rem <= 0:
        if cooldown_until > 0:
            entry["cooldown_until"] = 0.0
        return 0
    return int(rem)


def _record_account_success(acc_id: str) -> None:
    if acc_id in _account_consecutive_errors:
        _account_consecutive_errors[acc_id] = {
            "last_error": "",
            "count": 0,
            "cooldown_until": 0.0,
        }


def _record_account_failure(acc_id: str, err_msg: str) -> Optional[float]:
    norm_err = _normalize_account_error(err_msg)
    if not norm_err:
        return None
    entry = _account_consecutive_errors.setdefault(
        acc_id,
        {"last_error": "", "count": 0, "cooldown_until": 0.0},
    )
    if entry.get("last_error") == norm_err:
        entry["count"] = int(entry.get("count") or 0) + 1
    else:
        entry["last_error"] = norm_err
        entry["count"] = 1

    if entry["count"] >= ACCOUNT_CONSECUTIVE_ERROR_THRESHOLD:
        cooldown_until = time.time() + ACCOUNT_COOLDOWN_SECONDS
        entry["cooldown_until"] = cooldown_until
        entry["count"] = 0
        logger.warning(
            f"[Cooldown] Account '{acc_id}' failed {ACCOUNT_CONSECUTIVE_ERROR_THRESHOLD} times consecutively "
            f"with the same error ('{norm_err[:120]}'); disabled for 30 minutes."
        )
        return cooldown_until
    return None


def _safe_account_id(email_or_name: Optional[str]) -> str:
    raw = (email_or_name or "").strip().lower()
    raw = raw.replace("@", "_at_").replace(".", "_")
    slug = re.sub(r"[^a-z0-9_-]+", "_", raw).strip("_-")
    return slug or f"acc_{int(time.time())}"


def get_account_state_dir(acc_id: str) -> Path:
    ACCOUNTS_DIR.mkdir(parents=True, exist_ok=True)
    d = ACCOUNTS_DIR / _safe_account_id(acc_id)
    d.mkdir(parents=True, exist_ok=True)
    return d


def _is_account_dir_authenticated(acc_dir: Path) -> bool:
    c = acc_dir / "cookies.json"
    return c.exists() and c.stat().st_size > 10


def list_saved_account_ids() -> list[str]:
    ACCOUNTS_DIR.mkdir(parents=True, exist_ok=True)
    ids = []
    for entry in sorted(ACCOUNTS_DIR.iterdir(), key=lambda p: p.name.lower()):
        if entry.is_dir() and _is_account_dir_authenticated(entry):
            ids.append(entry.name)
    return ids


def _migrate_legacy_account_if_needed() -> None:
    ACCOUNTS_DIR.mkdir(parents=True, exist_ok=True)
    if list_saved_account_ids():
        return
    legacy_cookie = STATE_DIR / "cookies.json"
    if not (legacy_cookie.exists() and legacy_cookie.stat().st_size > 10):
        return
    legacy_email_file = STATE_DIR / "email.txt"
    email = legacy_email_file.read_text(encoding="utf-8").strip() if legacy_email_file.exists() else "primary"
    acc_id = _safe_account_id(email)
    dest = get_account_state_dir(acc_id)
    for fname in ("cookies.json", "device.json", "email.txt"):
        src = STATE_DIR / fname
        if src.exists():
            shutil.copy2(src, dest / fname)
    if not (dest / "email.txt").exists():
        (dest / "email.txt").write_text(email, encoding="utf-8")


def load_accounts_config() -> dict[str, Any]:
    _migrate_legacy_account_if_needed()
    saved_ids = list_saved_account_ids()
    cfg: dict[str, Any] = {
        "active_account": "",
        "priorities": {fid: [] for fid in ACCOUNT_FEATURE_IDS},
        "prefer_weekly_tokens": True,
        "disabled_accounts": [],
        "capabilities": {},
    }
    if ACCOUNTS_CONFIG_FILE.exists():
        try:
            loaded = json.loads(ACCOUNTS_CONFIG_FILE.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                cfg["active_account"] = str(loaded.get("active_account") or "")
                if isinstance(loaded.get("prefer_weekly_tokens"), bool):
                    cfg["prefer_weekly_tokens"] = loaded["prefer_weekly_tokens"]
                raw_disabled = loaded.get("disabled_accounts")
                if isinstance(raw_disabled, list):
                    cfg["disabled_accounts"] = [x for x in raw_disabled if x in saved_ids]
                raw_caps = loaded.get("capabilities")
                if isinstance(raw_caps, dict):
                    cfg["capabilities"] = {k: v for k, v in raw_caps.items() if k in saved_ids and isinstance(v, dict)}
                raw_prio = loaded.get("priorities") or {}
                if isinstance(raw_prio, dict):
                    for fid in ACCOUNT_FEATURE_IDS:
                        arr = raw_prio.get(fid)
                        if isinstance(arr, list):
                            cfg["priorities"][fid] = [x for x in arr if x in saved_ids]
        except Exception:
            pass

    disabled_set = set(cfg["disabled_accounts"])
    enabled_ids = [x for x in saved_ids if x not in disabled_set]
    if cfg["active_account"] not in saved_ids:
        cfg["active_account"] = enabled_ids[0] if enabled_ids else (saved_ids[0] if saved_ids else "")
    elif cfg["active_account"] in disabled_set and enabled_ids:
        cfg["active_account"] = enabled_ids[0]
    for fid in ACCOUNT_FEATURE_IDS:
        cur = [x for x in cfg["priorities"].get(fid, []) if x in saved_ids]
        for aid in saved_ids:
            if aid not in cur:
                cur.append(aid)
        cfg["priorities"][fid] = cur
    return cfg


def save_accounts_config(cfg: dict[str, Any]) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    ACCOUNTS_CONFIG_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")


def get_active_account_id() -> str:
    return load_accounts_config().get("active_account") or ""


def get_active_account_dir() -> Path:
    aid = get_active_account_id()
    if aid:
        return get_account_state_dir(aid)
    return STATE_DIR


def get_priority_accounts_for_feature(feature: str) -> list[str]:
    cfg = load_accounts_config()
    saved = list_saved_account_ids()
    disabled_set = set(cfg.get("disabled_accounts") or [])
    enabled_saved = [x for x in saved if x not in disabled_set]
    fid = feature if feature in ACCOUNT_FEATURE_IDS else "chat"
    explicit = [x for x in cfg["priorities"].get(fid, []) if x in enabled_saved]
    if explicit:
        ordered = explicit
    else:
        active = cfg.get("active_account") or ""
        ordered = [active] if active in enabled_saved else []
    for aid in enabled_saved:
        if aid not in ordered:
            ordered.append(aid)

    if cfg.get("prefer_weekly_tokens", True):
        has_weekly: list[str] = []
        no_weekly: list[str] = []
        for aid in ordered:
            q_info = _account_quota_cache.get(aid) or {}
            w_used = q_info.get("weekly_used_percent")
            if isinstance(w_used, (int, float)) and w_used < 100:
                has_weekly.append(aid)
            else:
                no_weekly.append(aid)
        if has_weekly:
            # Sort by highest remaining weekly tokens first (lowest weekly_used_percent), preserving priority on ties
            has_weekly.sort(
                key=lambda aid: float((_account_quota_cache.get(aid) or {}).get("weekly_used_percent", 100.0))
            )
            ordered = has_weekly + no_weekly

    available = [aid for aid in ordered if _get_account_cooldown_remaining(aid) == 0]
    if available:
        return available
    return sorted(ordered, key=lambda aid: _get_account_cooldown_remaining(aid))


async def _ensure_weekly_quota_cache_for_accounts(account_ids: list[str]) -> None:
    now = time.time()
    stale_ids = [
        aid for aid in account_ids
        if aid not in _account_quota_cache
        or (now - float(_account_quota_cache[aid].get("_cached_at", 0.0))) > 120.0
    ]
    if not stale_ids:
        return
    active_id = get_active_account_id()
    await asyncio.gather(
        *[_inspect_single_account(aid, active_id, live=True) for aid in stale_ids],
        return_exceptions=True,
    )


def is_authenticated() -> bool:
    _migrate_legacy_account_if_needed()
    return len(list_saved_account_ids()) > 0


async def get_client_for_account(acc_id: Optional[str] = None) -> MuseClient:
    aid = acc_id or get_active_account_id()
    if not aid:
        raise HTTPException(
            status_code=401,
            detail="Chưa đăng nhập tài khoản 23zô AI. Vui lòng xác thực OTP trước.",
        )
    acc_dir = get_account_state_dir(aid)
    if not _is_account_dir_authenticated(acc_dir):
        raise HTTPException(
            status_code=401,
            detail=f"Tài khoản '{aid}' chưa có phiên đăng nhập hợp lệ.",
        )

    async with client_lock:
        existing = _clients_pool.get(aid)
        if existing is not None and existing.conn is not None:
            try:
                await existing.ping()
                return existing
            except Exception:
                try:
                    await existing.close()
                except Exception:
                    pass
                _clients_pool.pop(aid, None)

        auth = MuseAuth(state_dir=acc_dir)
        client = MuseClient(auth, state_dir=acc_dir)
        await client.connect()
        setattr(client, "_acc_id", aid)
        _clients_pool[aid] = client
        return client


async def get_or_create_client() -> MuseClient:
    return await get_client_for_account(get_active_account_id())


async def _evict_client(acc_id: str) -> None:
    async with client_lock:
        cli = _clients_pool.pop(acc_id, None)
        if cli is not None:
            try:
                await cli.close()
            except Exception:
                pass


ACTIVITY_LOG_FILE = STATE_DIR / "activity_logs.jsonl"
_activity_log_lock = threading.Lock()
_DEFAULT_ACTION_LABELS = {
    "video": "Tạo Video",
    "movie": "Tạo Phim",
    "image": "Tạo Ảnh",
    "chat": "Chat AI",
    "script": "Phân tách Kịch bản",
    "character": "Tạo Nhân vật",
}


def append_activity_log(
    *,
    account_id: str,
    action_type: str,
    action_label: str,
    status: str,
    summary: str = "",
    project_name: str = "",
    output_urls: Optional[list[str]] = None,
    failover_used: bool = False,
    error: str = "",
    duration_ms: int = 0,
) -> None:
    try:
        email = ""
        if account_id:
            email_file = ACCOUNTS_DIR / _safe_account_id(account_id) / "email.txt"
            if email_file.exists():
                email = email_file.read_text(encoding="utf-8", errors="ignore").strip()
        entry = {
            "id": uuid.uuid4().hex[:12],
            "ts": round(time.time(), 3),
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "account_id": account_id or "",
            "account_email": email or account_id or "—",
            "action_type": action_type or "other",
            "action_label": action_label or _DEFAULT_ACTION_LABELS.get(action_type, action_type),
            "status": status,
            "summary": (summary or "").strip()[:200],
            "project_name": (project_name or "").strip()[:100],
            "output_urls": [u for u in (output_urls or []) if isinstance(u, str)][:4],
            "failover_used": bool(failover_used),
            "error": (error or "").strip()[:320],
            "duration_ms": max(0, int(duration_ms)),
        }
        line = json.dumps(entry, ensure_ascii=False)
        with _activity_log_lock:
            ACTIVITY_LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
            with ACTIVITY_LOG_FILE.open("a", encoding="utf-8") as fh:
                fh.write(line + "\n")
    except Exception as exc:
        logger.debug(f"[ActivityLog] Could not append log entry: {exc}")


def read_activity_logs(
    *,
    offset: int = 0,
    limit: int = 25,
    account_id: str = "",
    action_type: str = "",
    status: str = "",
    q: str = "",
) -> dict[str, Any]:
    with _activity_log_lock:
        if not ACTIVITY_LOG_FILE.exists():
            raw_lines: list[str] = []
        else:
            raw_lines = ACTIVITY_LOG_FILE.read_text(encoding="utf-8", errors="ignore").splitlines()

    all_items: list[dict[str, Any]] = []
    accounts_map: dict[str, str] = {}
    total_all = 0
    success_count = 0
    failed_count = 0

    for raw in reversed(raw_lines):
        raw = raw.strip()
        if not raw:
            continue
        try:
            item = json.loads(raw)
        except Exception:
            continue
        if not isinstance(item, dict):
            continue
        total_all += 1
        st = item.get("status")
        if st == "success":
            success_count += 1
        elif st == "failed":
            failed_count += 1
        aid = item.get("account_id") or ""
        aemail = item.get("account_email") or aid
        if aid and aid not in accounts_map:
            accounts_map[aid] = aemail
        all_items.append(item)

    q_low = (q or "").strip().lower()
    acc_filter = (account_id or "").strip()
    type_filter = (action_type or "").strip()
    status_filter = (status or "").strip()

    filtered: list[dict[str, Any]] = []
    for item in all_items:
        if acc_filter and item.get("account_id") != acc_filter and item.get("account_email") != acc_filter:
            continue
        if type_filter and item.get("action_type") != type_filter:
            continue
        if status_filter and item.get("status") != status_filter:
            continue
        if q_low:
            hay = " ".join([
                str(item.get("summary") or ""),
                str(item.get("account_email") or ""),
                str(item.get("account_id") or ""),
                str(item.get("action_label") or ""),
                str(item.get("project_name") or ""),
                str(item.get("error") or ""),
            ]).lower()
            if q_low not in hay:
                continue
        filtered.append(item)

    safe_offset = max(0, int(offset))
    safe_limit = max(1, min(100, int(limit)))
    page = filtered[safe_offset:safe_offset + safe_limit]
    total_filtered = len(filtered)
    accounts_list = [{"id": k, "email": v} for k, v in accounts_map.items()]
    return {
        "status": "success",
        "items": page,
        "total": total_filtered,
        "offset": safe_offset,
        "limit": safe_limit,
        "has_more": (safe_offset + len(page)) < total_filtered,
        "accounts": accounts_list,
        "stats": {
            "total": total_all,
            "success": success_count,
            "failed": failed_count,
        },
    }


@app.get("/api/logs")
async def get_activity_logs(
    offset: int = 0,
    limit: int = 25,
    account_id: str = "",
    action_type: str = "",
    status: str = "",
    q: str = "",
):
    return read_activity_logs(
        offset=offset,
        limit=limit,
        account_id=account_id,
        action_type=action_type,
        status=status,
        q=q,
    )


@app.delete("/api/logs")
async def clear_activity_logs():
    with _activity_log_lock:
        if ACTIVITY_LOG_FILE.exists():
            ACTIVITY_LOG_FILE.unlink()
    return {"status": "success"}


def _record_account_capability_outcome(acc_id: str, feature: str, ok: bool, reason: str = "") -> None:
    cap_name = "chat" if feature == "script" else feature
    if cap_name not in ("chat", "image", "video"):
        return
    try:
        cfg = load_accounts_config()
        caps = cfg.get("capabilities") or {}
        acc_caps = dict(caps.get(acc_id) or {})
        acc_caps[cap_name] = {
            "ok": bool(ok),
            "reason": "" if ok else str(reason or "Không khả dụng")[:240],
        }
        acc_caps["checked_at"] = time.time()
        caps[acc_id] = acc_caps
        cfg["capabilities"] = caps
        save_accounts_config(cfg)
    except Exception as exc:
        logger.debug(f"Could not update capability for {acc_id}/{cap_name}: {exc}")


async def run_with_account_failover(feature: str, fn, log_context: Optional[dict[str, Any]] = None):
    cfg_now = load_accounts_config()
    if cfg_now.get("prefer_weekly_tokens", True):
        try:
            await _ensure_weekly_quota_cache_for_accounts(list_saved_account_ids())
        except Exception:
            pass
    candidates = get_priority_accounts_for_feature(feature)
    if not candidates:
        raise HTTPException(
            status_code=401,
            detail="Chưa đăng nhập tài khoản 23zô AI nào. Vui lòng thêm tài khoản trong mục Quản lý Tài khoản.",
        )

    ctx = log_context or {}
    act_type = ctx.get("action_type") or feature
    act_label = ctx.get("action_label") or _DEFAULT_ACTION_LABELS.get(act_type, act_type)
    summary = ctx.get("summary") or ""
    project_name = ctx.get("project_name") or ""

    initial_active = load_accounts_config().get("active_account") or ""
    last_exc: Optional[Exception] = None
    for idx, acc_id in enumerate(candidates):
        attempt_started = time.monotonic()
        try:
            client = await get_client_for_account(aid := acc_id)
            cfg = load_accounts_config()
            switched_active = False
            if cfg.get("active_account") != aid:
                cfg["active_account"] = aid
                save_accounts_config(cfg)
                invalidate_subscription_cache()
                _auth_status_cache["data"] = None
                switched_active = True
            result = await fn(client, aid)
            _record_account_success(aid)
            _record_account_capability_outcome(aid, feature, True)
            if feature == "video" or cfg_now.get("prefer_weekly_tokens", True):
                try:
                    await asyncio.wait_for(_inspect_single_account(aid, aid, live=True), timeout=10.0)
                    invalidate_subscription_cache()
                    _auth_status_cache["data"] = None
                except Exception:
                    pass
            elapsed_ms = int((time.monotonic() - attempt_started) * 1000)
            out_urls: list[str] = []
            if isinstance(result, dict):
                if isinstance(result.get("videos"), list):
                    out_urls.extend(result["videos"])
                if isinstance(result.get("images"), list):
                    out_urls.extend(result["images"])
                if isinstance(result.get("image"), dict) and result["image"].get("url"):
                    out_urls.append(result["image"]["url"])
            append_activity_log(
                account_id=aid,
                action_type=act_type,
                action_label=act_label,
                status="success",
                summary=summary,
                project_name=project_name,
                output_urls=out_urls,
                failover_used=(idx > 0),
                duration_ms=elapsed_ms,
            )
            if idx > 0:
                logger.info(f"[Failover] Feature '{feature}' succeeded with fallback account '{aid}' (attempt #{idx + 1}).")
            if isinstance(result, dict):
                result.setdefault("account_used", aid)
                if switched_active:
                    result["active_account_switched"] = True
                if idx > 0:
                    result["failover_used"] = True
            return result
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            last_exc = exc
            _record_account_failure(acc_id, str(exc))
            _record_account_capability_outcome(acc_id, feature, False, str(exc))
            elapsed_ms = int((time.monotonic() - attempt_started) * 1000)
            append_activity_log(
                account_id=acc_id,
                action_type=act_type,
                action_label=act_label,
                status="failed",
                summary=summary,
                project_name=project_name,
                failover_used=(idx > 0),
                error=str(exc),
                duration_ms=elapsed_ms,
            )
            logger.warning(f"[Failover] Account '{acc_id}' failed for '{feature}' (attempt {idx + 1}/{len(candidates)}): {exc}")
            await _evict_client(acc_id)
            continue

    if initial_active:
        cfg = load_accounts_config()
        if cfg.get("active_account") != initial_active and initial_active in list_saved_account_ids():
            cfg["active_account"] = initial_active
            save_accounts_config(cfg)
            invalidate_subscription_cache()
            _auth_status_cache["data"] = None

    if isinstance(last_exc, HTTPException):
        raise last_exc
    raise HTTPException(
        status_code=500,
        detail=f"Tất cả {len(candidates)} tài khoản ưu tiên cho '{feature}' đều lỗi: {last_exc}",
    )


# Hidden Prompt Builders (Server-side only, completely invisible to user)
RATIO_DESCRIPTIONS = {
    "16:9": "tỉ lệ khung hình ngang 16:9 widescreen chuẩn điện ảnh (1920x1080)",
    "9:16": "tỉ lệ khung hình dọc 9:16 vertical full-screen (1080x1920)",
    "1:1": "tỉ lệ khung hình vuông 1:1 square (1080x1080)",
    "21:9": "tỉ lệ khung hình siêu rộng 21:9 ultrawide anamorphic cinema",
    "4:3": "tỉ lệ khung hình tiêu chuẩn 4:3 classic frame",
}


def remove_accents(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text)
    res = "".join([c for c in nfkd if not unicodedata.combining(c)])
    return res.replace("đ", "d").replace("Đ", "D")


def slugify_simple(text: str) -> str:
    t = remove_accents(text)
    cleaned = re.sub(r"[^\w\s-]", "", t.strip().lower())
    return re.sub(r"[-\s]+", "_", cleaned) or "char"


def resolve_media_path(path_str: str) -> Optional[Path]:
    if not path_str or not isinstance(path_str, str):
        return None
    p = Path(path_str)
    try:
        if p.exists() and p.is_file():
            return p.resolve()
    except Exception:
        pass
    norm = path_str.replace("\\", "/")
    # Support cross-machine portable paths (e.g. C:\Users\OldPC\...\outputs\default\uploads\x.png)
    for marker in ("/outputs/", "/uploads/"):
        idx = norm.lower().find(marker)
        if idx != -1:
            norm = norm[idx:]
            break
    clean = norm.lstrip("/")
    if clean.startswith("outputs/"):
        rel_out = clean[len("outputs/"):]
        for target in (OUTPUTS_DIR / rel_out, get_workspace_root() / rel_out, OUTPUTS_DIR / "default" / rel_out):
            if target.exists() and target.is_file():
                return target.resolve()
    if clean.startswith("uploads/"):
        rel_up = clean[len("uploads/"):]
        for target in (get_workspace_root() / "uploads" / rel_up, OUTPUTS_DIR / "default" / "uploads" / rel_up, UPLOADS_DIR / rel_up):
            if target.exists() and target.is_file():
                return target.resolve()
    if clean.startswith("static/"):
        target = STATIC_DIR / clean[len("static/"):]
        if target.exists() and target.is_file():
            return target.resolve()
    fname = Path(path_str).name
    if fname:
        for folder in (OUTPUTS_DIR, UPLOADS_DIR, STATIC_DIR, STATIC_DIR / "characters"):
            cand = folder / fname
            if cand.exists() and cand.is_file():
                return cand.resolve()
        if OUTPUTS_DIR.exists():
            for cand in OUTPUTS_DIR.rglob(fname):
                if cand.is_file():
                    return cand.resolve()
    proj_cand = BASE_DIR / clean
    if proj_cand.exists() and proj_cand.is_file():
        return proj_cand.resolve()
    return None


WORKSPACE_SUBFOLDERS = ("chat", "images", "movies", "videos", "characters", "uploads")
LEGACY_OUTPUT_SUBDIRS = {"chat", "images", "movies", "videos", "characters", "uploads", "_thumbs"}
ACTIVE_WORKSPACE_FILE = STATE_DIR / "active_workspace.txt"


def _safe_folder_name(name: Optional[str], fallback: str = "default") -> str:
    raw = (name or "").strip()
    if not raw:
        return fallback
    slug = slugify_simple(raw)
    return slug[:64].strip("_") or fallback


def ensure_workspace_dirs(ws_name: Optional[str] = None) -> Path:
    ws_slug = _safe_folder_name(ws_name, fallback="default")
    if ws_slug in LEGACY_OUTPUT_SUBDIRS:
        ws_slug = f"ws_{ws_slug}"
    ws_root = OUTPUTS_DIR / ws_slug
    ws_root.mkdir(parents=True, exist_ok=True)
    for sub in WORKSPACE_SUBFOLDERS:
        (ws_root / sub).mkdir(parents=True, exist_ok=True)
    return ws_root


def _scan_existing_workspace_names() -> list[str]:
    if not OUTPUTS_DIR.exists():
        return []
    found = [
        entry.name
        for entry in sorted(OUTPUTS_DIR.iterdir(), key=lambda p: p.name.lower())
        if entry.is_dir() and entry.name not in LEGACY_OUTPUT_SUBDIRS
    ]
    if "default" in found:
        found = ["default"] + [n for n in found if n != "default"]
    return found


def get_active_workspace() -> str:
    ws = ""
    if ACTIVE_WORKSPACE_FILE.exists():
        try:
            saved = ACTIVE_WORKSPACE_FILE.read_text(encoding="utf-8").strip()
            if saved:
                ws = _safe_folder_name(saved, fallback="")
        except Exception:
            pass
    if ws and ws not in LEGACY_OUTPUT_SUBDIRS and (OUTPUTS_DIR / ws).is_dir():
        ensure_workspace_dirs(ws)
        return ws

    existing = _scan_existing_workspace_names()
    chosen = existing[0] if existing else "default"
    ensure_workspace_dirs(chosen)
    try:
        ACTIVE_WORKSPACE_FILE.write_text(chosen, encoding="utf-8")
    except Exception:
        pass
    return chosen


def set_active_workspace(ws_name: Optional[str]) -> str:
    ws_slug = _safe_folder_name(ws_name, fallback="default")
    if ws_slug in LEGACY_OUTPUT_SUBDIRS:
        ws_slug = f"ws_{ws_slug}"
    ensure_workspace_dirs(ws_slug)
    ACTIVE_WORKSPACE_FILE.write_text(ws_slug, encoding="utf-8")
    return ws_slug


def get_workspace_root(ws: Optional[str] = None) -> Path:
    return ensure_workspace_dirs(ws or get_active_workspace())


def get_workspace_movies_dir(ws: Optional[str] = None) -> Path:
    return get_workspace_root(ws) / "movies"


def list_all_workspaces() -> list[dict]:
    active = get_active_workspace()
    names = _scan_existing_workspace_names()
    if not names:
        ensure_workspace_dirs("default")
        names = ["default"]
    result = []
    for name in names:
        ws_dir = OUTPUTS_DIR / name
        ws_movies = ws_dir / "movies"
        m_count = len(list(ws_movies.glob("*.json"))) if ws_movies.exists() else 0
        if name == "default" and MOVIES_DIR.exists():
            legacy_ids = {f.stem for f in MOVIES_DIR.glob("*.json")}
            ws_ids = {f.stem for f in ws_movies.glob("*.json")} if ws_movies.exists() else set()
            m_count = len(legacy_ids | ws_ids)
        size_bytes = 0
        total_videos = 0
        total_images = 0
        sub_stats: dict[str, dict[str, int]] = {
            sub: {"count": 0, "bytes": 0}
            for sub in ("movies", "videos", "images", "characters", "chat", "uploads", "_thumbs")
        }
        if ws_dir.exists():
            for f in ws_dir.rglob("*"):
                if not f.is_file():
                    continue
                try:
                    fsize = f.stat().st_size
                except Exception:
                    fsize = 0
                size_bytes += fsize
                ext = f.suffix.lower()
                if ext in (".mp4", ".webm", ".mov"):
                    total_videos += 1
                elif ext in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
                    total_images += 1
                try:
                    top_sub = f.relative_to(ws_dir).parts[0]
                    if top_sub in sub_stats:
                        sub_stats[top_sub]["bytes"] += fsize
                        if top_sub == "videos":
                            if ext in (".mp4", ".webm", ".mov"):
                                sub_stats[top_sub]["count"] += 1
                        elif top_sub == "images":
                            if ext in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
                                sub_stats[top_sub]["count"] += 1
                        elif top_sub not in ("movies", "characters"):
                            sub_stats[top_sub]["count"] += 1
                except Exception:
                    pass
        char_lib_file = ws_dir / "character_library.json"
        if char_lib_file.exists():
            try:
                char_data = json.loads(char_lib_file.read_text(encoding="utf-8"))
                if isinstance(char_data, list):
                    sub_stats["characters"]["count"] = len(char_data)
            except Exception:
                pass
        sub_stats["movies"]["count"] = m_count
        result.append({
            "id": name,
            "name": name,
            "is_default": name == "default",
            "is_active": name == active,
            "movie_count": m_count,
            "total_videos": total_videos,
            "total_images": total_images,
            "size_bytes": size_bytes,
            "size_mb": round(size_bytes / (1024 * 1024), 2),
            "breakdown": sub_stats,
        })
    return result


def get_output_subdir(
    category: Optional[str] = None,
    project_name: Optional[str] = None,
    project_id: Optional[str] = None,
    subfolder: Optional[str] = None,
) -> Path:
    """Return organized output directory under outputs/<workspace>/ (movies/<project>/..., videos/, images/, characters/, chat/)."""
    ws_root = get_workspace_root()
    cat = (category or "videos").strip().lower()
    if cat in ("movie", "movies"):
        proj_slug = _safe_folder_name(project_name, fallback=_safe_folder_name(project_id, fallback="untitled_movie"))
        target = ws_root / "movies" / proj_slug
        if subfolder:
            target = target / _safe_folder_name(subfolder, fallback="misc")
    elif cat in ("image", "images"):
        target = ws_root / "images"
        if subfolder:
            target = target / _safe_folder_name(subfolder, fallback="misc")
    elif cat in ("character", "characters"):
        target = ws_root / "characters"
        if subfolder:
            target = target / _safe_folder_name(subfolder, fallback="misc")
    elif cat == "chat":
        target = ws_root / "chat"
    else:
        target = ws_root / "videos"
        if subfolder:
            target = target / _safe_folder_name(subfolder, fallback="misc")
    target.mkdir(parents=True, exist_ok=True)
    return target


def _to_outputs_url(file_path: Path) -> str:
    try:
        rel = file_path.resolve().relative_to(OUTPUTS_DIR.resolve()).as_posix()
        return f"/outputs/{rel}"
    except Exception:
        return f"/outputs/{file_path.name}"


def is_narration_dialogue(text: str) -> bool:
    if not text:
        return False
    t_lower = text.lower().strip()
    narration_keywords = [
        "dẫn chuyện", "người dẫn chuyện", "thuyết minh", "lời dẫn", "lời kể",
        "người kể chuyện", "narrator", "voiceover", "voice-over", "voice over",
        "lời bình", "bình luận viên", "kể lại:", "dẫn lời:", "off-screen", "tiếng dẫn"
    ]
    for kw in narration_keywords:
        if kw in t_lower:
            return True
    return False


_NARRATION_PREFIX_RE = re.compile(
    r'^\s*(?:người\s+dẫn\s+chuyện|dẫn\s+chuyện|người\s+kể\s+chuyện|thuyết\s+minh|lời\s+dẫn|lời\s+kể|lời\s+bình|bình\s+luận\s+viên|kể\s+lại|dẫn\s+lời|narrator|voice[- ]?over|off[- ]?screen)\s*[:\-–—]\s*',
    flags=re.IGNORECASE,
)


def extract_speaker_and_spoken_text(text: str) -> tuple[Optional[str], str]:
    """Split 'Speaker: \"Spoken words\"' into (speaker, clean_spoken_words) so video TTS never reads speaker labels aloud."""
    raw = (text or "").strip()
    if not raw:
        return None, ""
    m_narr = _NARRATION_PREFIX_RE.match(raw)
    if m_narr:
        spoken = raw[m_narr.end():].strip().strip('"').strip("'").strip()
        return None, spoken
    m_spk = re.match(r'^([^:\n]{1,40})\s*:\s*(.+)$', raw, flags=re.DOTALL)
    if m_spk:
        speaker = m_spk.group(1).strip()
        spoken = m_spk.group(2).strip().strip('"').strip("'").strip()
        return speaker, spoken
    return None, raw.strip('"').strip("'").strip()


def clean_narration_prefixes_in_prompt(prompt: str) -> str:
    """Remove literal narrator prefixes inside quoted voiceover strings in a prompt."""
    if not prompt:
        return ""
    return re.sub(
        r'(["\'])\s*(?:người\s+dẫn\s+chuyện|dẫn\s+chuyện|người\s+kể\s+chuyện|thuyết\s+minh|lời\s+dẫn|lời\s+kể|narrator|voice[- ]?over)\s*[:\-–—]\s*',
        r'\1',
        prompt,
        flags=re.IGNORECASE,
    )


def _lookup_character_voice(speaker_name: Optional[str], character_voices: Optional[dict[str, str]]) -> str:
    """Find a matching voice prompt for speaker_name (case-insensitive)."""
    if not speaker_name or not character_voices:
        return ""
    s_norm = speaker_name.strip().lower()
    for k, v in character_voices.items():
        if not v or not str(v).strip():
            continue
        k_norm = str(k).strip().lower()
        if k_norm == s_norm or s_norm in k_norm or k_norm in s_norm:
            return str(v).strip()
    return ""


def extract_last_frame_from_video(video_path: Path) -> Optional[Path]:
    """Extract the last frame of a video file using imageio_ffmpeg and return the saved image path."""
    if not video_path or not video_path.exists():
        return None
    try:
        import imageio_ffmpeg
        ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
        frame_dir = video_path.parent if OUTPUTS_DIR.resolve() in video_path.resolve().parents else OUTPUTS_DIR
        out_path = frame_dir / f"lastframe_{video_path.stem}_{int(time.time() * 1000)}.jpg"
        _no_win = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        for seek_offset in ("-0.15", "-0.5"):
            proc = subprocess.run(
                [ffmpeg_exe, "-sseof", seek_offset, "-i", str(video_path), "-frames:v", "1", "-q:v", "2", "-y", str(out_path)],
                capture_output=True,
                text=True,
                timeout=30,
                creationflags=_no_win,
            )
            if proc.returncode == 0 and out_path.exists() and out_path.stat().st_size > 0:
                return out_path
        # Fallback: extract first/near-end frame without sseof if video is ultra short
        proc2 = subprocess.run(
            [ffmpeg_exe, "-i", str(video_path), "-vframes", "1", "-q:v", "2", "-y", str(out_path)],
            capture_output=True,
            text=True,
            timeout=30,
            creationflags=_no_win,
        )
        if proc2.returncode == 0 and out_path.exists() and out_path.stat().st_size > 0:
            return out_path
    except Exception as exc:
        logger.warning(f"Failed to extract last frame from {video_path}: {exc}")
    return None


def build_hidden_video_prompt(
    user_prompt: str,
    aspect_ratio: str,
    duration: Optional[int] = 5,
    is_continuation: bool = False,
    scene_index: int = 1,
    style_preset: Optional[str] = None,
    dialogue: Optional[str] = None,
    has_reference_images: bool = False,
    character_voices: Optional[dict[str, str]] = None,
    enable_narration: bool = False,
    has_last_frame: bool = False,
    is_retry: bool = False,
) -> str:
    ratio_desc = RATIO_DESCRIPTIONS.get(aspect_ratio, f"tỉ lệ khung hình {aspect_ratio}")
    style_part = f" Phong cách chủ đạo: {style_preset}." if style_preset else ""
    duration_val = duration if (duration and duration > 0) else 5
    duration_desc = f"Thời lượng video: đúng {duration_val} giây ({duration_val} seconds duration clip, pacing & action timing calibrated for exactly {duration_val}s)."

    clean_user_prompt = clean_narration_prefixes_in_prompt(user_prompt.strip())
    # Strip negative audio/narration phrases that can trigger MuseAI tool errors
    clean_user_prompt = re.sub(
        r'(?i)[,;.]*\s*\b(?:no\s+voiceover|no\s+narrator|no\s+off-screen\s+narration|no\s+dialogue|without\s+voiceover)\b[^.]*',
        '',
        clean_user_prompt,
    ).strip(' ,;')
    if clean_user_prompt and "--ar" not in clean_user_prompt and "clean cinematic composition" not in clean_user_prompt.lower():
        clean_user_prompt = (
            f"{clean_user_prompt.rstrip('.')}. "
            f"Highly detailed character expressions, dynamic framing, warm ambient lighting, soft shadows, clean cinematic composition --ar {aspect_ratio}"
        )
    diag_clean = (dialogue or "").strip()
    is_narr = is_narration_dialogue(diag_clean) or is_narration_dialogue(clean_user_prompt)

    dialogue_part = ""
    if is_narr:
        # Strip out any contradictory lip-sync keywords from prompt
        clean_user_prompt = re.sub(r'(?i)spoken dialogue[^.]*\.?', '', clean_user_prompt).strip()
        clean_user_prompt = re.sub(r'(?i)with (clear |natural )?synchronized lip movements?[^.]*\.?', '', clean_user_prompt).strip()
        clean_user_prompt = re.sub(r'(?i)lip-?sync[^.]*\.?', '', clean_user_prompt).strip()

        if enable_narration:
            _, narr_spoken = extract_speaker_and_spoken_text(diag_clean)
            narr_text = narr_spoken if narr_spoken else "Thuyết minh dẫn chuyện"
            narr_voice = (
                _lookup_character_voice("Người dẫn chuyện", character_voices)
                or _lookup_character_voice("Dẫn chuyện", character_voices)
                or _lookup_character_voice("Narrator", character_voices)
                or "Giọng người dẫn chuyện trầm ấm, truyền cảm, phát âm tiếng Việt rõ ràng, nhịp độ vừa phải và đồng nhất cùng một chất giọng xuyên suốt bộ phim (Consistent warm, clear, expressive Vietnamese narrator voice throughout the entire film)"
            )
            dialogue_part = (
                f"\n[QUY TẮC BẮT BUỘC: GIỌNG DẪN CHUYỆN / NARRATOR VOICEOVER - KHÔNG MẤP MÁY MÔI]:\n"
                f"- Hồ sơ giọng đọc dẫn chuyện (Consistent Narrator Voice Profile): {narr_voice}.\n"
                f"- Âm thanh giọng đọc thuyết minh dẫn chuyện ngoài khung hình (Off-screen Narrator Voiceover Audio — CHỈ ĐỌC ĐÚNG NỘI DUNG TRONG NGOẶC KÉP, TUYỆT ĐỐI KHÔNG ĐỌC CHỮ 'Người dẫn chuyện' hay 'Dẫn chuyện'): \"{narr_text}\".\n"
                f"- YÊU CẦU ĐẶC BIỆT BẮT BUỘC VỀ DIỄN XUẤT: Đây là GIỌNG ĐỌC DẪN CHUYỆN NGOÀI HÌNH ẢNH (Off-screen voiceover narration). "
                f"TẤT CẢ NHÂN VẬT TRÊN MÀN ẢNH TUYỆT ĐỐI KHÔNG NÓI, KHÔNG MẤP MÁY MÔI, KHÔNG CỬ ĐỘNG KHẨU HÌNH, MIỆNG PHẢI NGẬM TỰ NHIÊN "
                f"(CRITICAL ACTING INSTRUCTION: The narration is off-screen. Speak ONLY the exact quoted narration text \"{narr_text}\" using the consistent narrator voice profile above, without saying any label like 'Narrator' or 'Người dẫn chuyện'. On-screen characters DO NOT SPEAK, DO NOT MOVE THEIR LIPS, MOUTHS MUST REMAIN NATURALLY CLOSED WITH ZERO LIP-SYNC. Characters only perform silent natural acting, physical movements, thoughtful facial reactions and peaceful expressions while the off-screen narrator speaks)."
            )
        else:
            clean_user_prompt = re.sub(r'(?i)off-screen\s+(?:narrator\s+)?voiceover(?:\s+narration)?[^.]*\.?', '', clean_user_prompt).strip()
            dialogue_part = (
                "\n[QUY TẮC ÂM THANH: CẢNH DIỄN XUẤT THUẦN HÌNH ẢNH & ÂM THANH MÔI TRƯỜNG]:\n"
                "- Sử dụng âm thanh môi trường tự nhiên, tiếng động chân thực và diễn xuất biểu cảm hình thể "
                "(Pure visual cinematic scene with natural ambient sound effects and expressive physical acting)."
            )
    elif diag_clean:
        speaker_name, spoken_line = extract_speaker_and_spoken_text(diag_clean)
        spoken_only = spoken_line or diag_clean
        speaker_label = f"Nhân vật {speaker_name}" if speaker_name else "Nhân vật trong cảnh"
        speaker_en = speaker_name if speaker_name else "the speaking character"
        matched_voice = _lookup_character_voice(speaker_name, character_voices)
        voice_consistency_block = ""
        if matched_voice:
            voice_consistency_block = (
                f"- ĐỒNG BỘ GIỌNG NÓI NHÂN VẬT (MANDATORY VOICE IDENTITY FOR {speaker_en}): {matched_voice}. "
                f"(STRICTLY maintain this exact vocal timbre, age, gender, pitch, accent, and speaking cadence consistently across all scenes).\n"
            )
        elif character_voices:
            all_voices = "; ".join(f"{k}: {v}" for k, v in character_voices.items() if v)
            if all_voices:
                voice_consistency_block = f"- ĐỒNG BỘ GIỌNG NÓI CÁC NHÂN VẬT TRONG CẢNH: {all_voices}.\n"
        dialogue_part = (
            f"\n[LỜI THOẠI NHÂN VẬT & ĐỒNG BỘ GIỌNG NÓI / KHẨU HÌNH (VOICE & LIP-SYNC)]:\n"
            f"{voice_consistency_block}"
            f"- {speaker_label} nói câu thoại (CHỈ ĐỌC ĐÚNG LỜI THOẠI TRONG NGOẶC KÉP, KHÔNG ĐỌC TÊN NHÂN VẬT): \"{spoken_only}\".\n"
            f"- Yêu cầu diễn xuất & âm thanh: Chỉ {speaker_label} mới cử động khẩu hình môi và phát âm giọng nói đồng bộ "
            f"(Spoken character dialogue by {speaker_en} with natural synchronized lip-sync and clear audible voice, speaking ONLY these exact words without saying the character's name prefix: \"{spoken_only}\"). "
            f"Các nhân vật khác trong cảnh (nếu có) giữ miệng ngậm tự nhiên và im lặng lắng nghe (Other characters keep mouths naturally closed without speaking)."
        )

    ref_images_part = ""
    if has_last_frame:
        ref_images_part += (
            "\n[KHUNG HÌNH NỐI TIẾP TỪ CẢNH TRƯỚC - PREVIOUS SCENE LAST FRAME]:\n"
            "- ẢNH ĐẦU TIÊN đính kèm là KHUNG HÌNH CUỐI CÙNG của phân cảnh ngay trước đó. "
            "BẮT BUỘC mở đầu cảnh quay này nối tiếp mượt mà trực tiếp từ bố cục, vị trí nhân vật, ánh sáng, bối cảnh và chuyển động của khung hình cuối cùng đó "
            "(CRITICAL CONTINUATION: The FIRST attached image is the exact last frame of the previous scene. Start this clip smoothly continuing from that exact frame, matching lighting, environment, camera angle, and character pose).\n"
        )
    if has_reference_images:
        ref_images_part += (
            f"\n[YÊU CẦU ĐỒNG NHẤT NHÂN VẬT TỐI CAO TỪ ẢNH THAM CHIẾU - CRITICAL CHARACTER CONSISTENCY]:\n"
            f"- Cảnh quay này có đính kèm các hình ảnh tham chiếu nhân vật (Character Reference Images). "
            f"AI PHẢI GIỮ NGUYÊN 100% CÁC ĐẶC TRƯNG TẠO HÌNH CỦA NHÂN VẬT: khuôn mặt, đường nét ngũ quan, màu mắt, kiểu tóc, "
            f"chi tiết trang phục, màu sắc áo quần và phụ kiện từ các ảnh tham chiếu được gửi lên để bảo đảm sự đồng nhất tuyệt đối qua các phân cảnh.\n"
            f"- (MANDATORY INSTRUCTION: Maintain strict 100% visual identity consistency with the provided reference images. "
            f"The character in the video MUST have the exact same face, eyes, hair color and hairstyle, body proportions, clothing style, textures, and colors as shown in the attached character reference photos. Do not alter or randomize the character's appearance)."
        )

    retry_prefix = ""
    retry_suffix = ""
    if is_retry:
        retry_prefix = (
            "[YÊU CẦU TẠO CLIP MỚI ĐỘC LẬP - BẮT BUỘC GỌI TOOL TẠO VIDEO]: "
            "Đây là một yêu cầu tạo video mới hoàn toàn với nội dung/góc máy đã được điều chỉnh. "
            "BẮT BUỘC phải gọi công cụ tạo video ngay lập tức để tạo clip mới; "
            "TUYỆT ĐỐI KHÔNG từ chối, KHÔNG đối chiếu với các tin nhắn trước và KHÔNG bỏ qua chỉ vì các lần thử trước.\n"
        )
        retry_suffix = (
            "\n[LỆNH BẮT BUỘC]: Hãy gọi trực tiếp công cụ tạo video ngay bây giờ để xuất file video mới. "
            "KHÔNG được từ chối hay trả lời bằng văn bản rằng đã thử trước đó."
        )

    auto_exec_suffix = (
        "\n[CHẾ ĐỘ TỰ ĐỘNG - KHÔNG HỎI LẠI]: Thực thi và gọi công cụ tạo video NGAY LẬP TỨC cho yêu cầu này. "
        "TUYỆT ĐỐI KHÔNG dừng lại hỏi xác nhận người dùng, KHÔNG đề nghị lựa chọn, KHÔNG kiểm tra xem các cảnh trước có bị thiếu hay không — cứ tạo clip mới ngay lập tức."
    )

    if is_continuation:
        return (
            f"{retry_prefix}"
            f"Hãy tạo một video chuyên nghiệp nối tiếp liền mạch với khung hình tham chiếu trước đó. "
            f"{duration_desc} "
            f"Yêu cầu bắt buộc: Giữ nguyên hoàn toàn sự đồng nhất về nhân vật, trang phục, khuôn mặt, bối cảnh môi trường, "
            f"ánh sáng, bảng màu và phong cách góc máy để tạo thành một thước phim liên tục mượt mà. "
            f"Chất lượng điện ảnh HD, chuyển động vật lý tự nhiên, chi tiết sắc nét, âm thanh sống động đồng bộ hoàn hảo, "
            f"{ratio_desc}.{style_part}{dialogue_part}{ref_images_part}\n"
            f"Diễn biến cảnh tiếp theo: {clean_user_prompt}{retry_suffix}{auto_exec_suffix}"
        )
    else:
        return (
            f"{retry_prefix}"
            f"Hãy tạo một video chuyên nghiệp, {duration_desc} "
            f"Chất lượng điện ảnh HD, bố cục nghệ thuật xuất sắc, "
            f"chuyển động camera và vật lý mượt mà chân thực, ánh sáng điện ảnh có chiều sâu, chi tiết cực kỳ sắc nét, "
            f"kèm âm thanh và hiệu ứng tiếng động sống động đồng bộ hoàn hảo, {ratio_desc}.{style_part}{dialogue_part}{ref_images_part}\n"
            f"Nội dung cảnh quay: {clean_user_prompt}{retry_suffix}{auto_exec_suffix}"
        )


def build_hidden_image_prompt(
    user_prompt: str,
    aspect_ratio: str,
    style_preset: Optional[str] = None,
) -> str:
    ratio_desc = RATIO_DESCRIPTIONS.get(aspect_ratio, f"tỉ lệ khung hình {aspect_ratio}")
    style_part = f" Phong cách nghệ thuật: {style_preset}." if style_preset else ""
    return (
        f"Generate a masterpiece, ultra-detailed professional high-resolution 8K image, "
        f"exceptional lighting, sharp focus, rich textures, professional composition, {ratio_desc}.{style_part} "
        f"Subject description: {user_prompt.strip()}\n"
        f"[CHẾ ĐỘ TỰ ĐỘNG - KHÔNG HỎI LẠI]: Gọi công cụ tạo ảnh ngay lập tức, tuyệt đối không dừng lại hỏi xác nhận."
    )


# Helper: Extract all media (videos and images) from history
def extract_all_media_refs(value: Any) -> list[dict]:
    found: list[dict] = []
    seen: set[str] = set()

    def walk(node: Any):
        if isinstance(node, dict):
            mime = (
                node.get("mime_type")
                or node.get("mimeType")
                or node.get("content_type")
                or node.get("contentType")
                or ""
            )
            kind = node.get("kind") or node.get("type") or ""
            path = node.get("path") or ""
            url = node.get("url") or ""
            media_handle = node.get("media_handle") or node.get("mediaHandle") or ""
            resource_id = node.get("resource_id") or node.get("resourceId") or ""
            variants = node.get("variants") or {}
            original = variants.get("original") if isinstance(variants, dict) else ""

            is_video = (
                kind == "video"
                or mime.startswith("video/")
                or any(str(x).lower().endswith((".mp4", ".webm", ".mov")) for x in (path, url, original) if x)
            )
            is_image = (
                kind in ("image", "photo")
                or mime.startswith("image/")
                or any(str(x).lower().endswith((".png", ".jpg", ".jpeg", ".webp")) for x in (path, url, original) if x)
            )

            if is_video or is_image:
                identity = str(path or resource_id or media_handle or original or url)
                if identity and identity not in seen:
                    seen.add(identity)
                    found.append({
                        "type": "video" if is_video else "image",
                        "path": path or None,
                        "url": original or url or None,
                        "mime_type": mime or ("video/mp4" if is_video else "image/jpeg"),
                        "media_handle": media_handle or None,
                        "resource_id": resource_id or None,
                        "identity": identity,
                    })

            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(value)
    return found


async def _poll_for_image_refs(
    client: MuseClient,
    baseline_hist: dict,
    events: list,
    timeout: float = 90.0,
) -> list[dict]:
    """Poll history and stream events for newly returned assistant image refs (excluding user-uploaded reference images)."""
    assistant_stream_events = [
        ev for ev in (events or [])
        if not (isinstance(ev, dict) and (ev.get("role") or "").lower() == "user")
    ]
    stream_images = [m for m in extract_all_media_refs(assistant_stream_events) if m["type"] == "image"]
    if stream_images:
        return stream_images

    baseline_events = (baseline_hist.get("result") or {}).get("chat_events") or []
    baseline_assistant_events = [
        ev for ev in baseline_events
        if isinstance(ev, dict) and (ev.get("role") or "").lower() != "user"
    ]
    baseline_media = {m["identity"] for m in extract_all_media_refs(baseline_assistant_events)}
    baseline_msg_ids = {
        ev.get("message_id")
        for ev in baseline_events
        if isinstance(ev, dict) and ev.get("message_id")
    }

    extracted_ids = extract_session_ids(events)
    target_session_id = extracted_ids[-1] if extracted_ids else None

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        hist = await client.history(session_id=target_session_id, limit=50)
        chat_events = (hist.get("result") or {}).get("chat_events") or []
        new_assistant_events = [
            ev for ev in chat_events
            if isinstance(ev, dict)
            and ev.get("message_id") not in baseline_msg_ids
            and (ev.get("role") or "").lower() == "assistant"
        ]
        if new_assistant_events:
            event_images = [m for m in extract_all_media_refs(new_assistant_events) if m["type"] == "image"]
            if event_images:
                return event_images

        all_assistant_events = [
            ev for ev in chat_events
            if isinstance(ev, dict) and (ev.get("role") or "").lower() != "user"
        ]
        media_list = extract_all_media_refs(all_assistant_events)
        new_images = [
            m for m in media_list
            if m["type"] == "image" and m["identity"] not in baseline_media
        ]
        if new_images:
            return new_images

        await asyncio.sleep(2.5)
    return []


async def download_media_ref(client: MuseClient, ref: dict, dest_path: Path) -> bool:
    """Download a media reference reliably to dest_path, returning True if successful."""
    # 1. Primary & most reliable: download sandbox path directly via RPC
    if ref.get("path"):
        try:
            tmp_ext = Path(ref["path"]).suffix or ".webp"
            tmp_path = dest_path.with_suffix(tmp_ext)
            await client._fs().download(ref["path"], tmp_path)
            if tmp_path.exists() and tmp_path.stat().st_size > 0:
                try:
                    from PIL import Image
                    im = Image.open(tmp_path)
                    im.save(dest_path, "PNG")
                    if tmp_path != dest_path:
                        tmp_path.unlink(missing_ok=True)
                except Exception:
                    if tmp_path != dest_path:
                        shutil.move(str(tmp_path), str(dest_path))
                return True
        except Exception as exc:
            logger.warning(f"Failed download via client._fs().download: {exc}")

    # 2. Idea-cards media URL
    if ref.get("url") and "/idea-cards/media/" in ref["url"]:
        try:
            data = await client._fs().idea_media_from_url(ref["url"])
            if data and len(data) > 0:
                dest_path.write_bytes(data)
                return True
        except Exception as exc:
            logger.warning(f"Failed idea_media_from_url: {exc}")

    # 3. Media handle
    if ref.get("media_handle"):
        try:
            data = await client._fs().idea_media(ref["media_handle"])
            if data and len(data) > 0:
                dest_path.write_bytes(data)
                return True
        except Exception as exc:
            logger.warning(f"Failed idea_media: {exc}")

    # 4. Fallback: try public HTTP URL
    if ref.get("url") and ref["url"].startswith(("http://", "https://")):
        try:
            r = await client.auth.browser.get(ref["url"])
            if r.status_code < 400 and len(r.content) > 0:
                dest_path.write_bytes(r.content)
                return True
        except Exception:
            pass

    return False


# --- Live Subscription & Quota Fetcher (Exact real account metrics) ---
_subscription_cache = {
    "data": None,
    "timestamp": 0.0,
}
_subscription_lock = asyncio.Lock()

def _format_vn_tokens_label(tokens: int, max_decimals: int = 2) -> str:
    if tokens >= 1_000_000_000:
        val = f"{tokens / 1_000_000_000:.{max_decimals}f}".rstrip("0").rstrip(".").replace(".", ",")
        return f"{val} tỷ"
    if tokens >= 1_000_000:
        millions = round(tokens / 1_000_000)
        return f"{millions:,} triệu".replace(",", ".")
    if tokens >= 1_000:
        return f"{round(tokens / 1_000):,} nghìn".replace(",", ".")
    return f"{tokens:,}".replace(",", ".")


def _extract_quota_summary(live_sub: dict) -> dict[str, Any]:
    free_usage = live_sub.get("usage") or {}
    pct = free_usage.get("percentUsed", 0)
    raw_topup_label = str(live_sub.get("topupRowValueLabel") or "Đã dùng 0% (Còn 1 tỷ token)")

    def _parse_vn_token_count(text: str) -> Optional[int]:
        norm = text.replace("\xa0", " ").strip()
        m = re.search(r'còn\s+([\d.,]+)\s*(tỷ|triệu|nghìn|k|m|b)?', norm, re.IGNORECASE)
        if not m:
            return None
        num_raw = m.group(1).replace(" ", "")
        if "," in num_raw and "." not in num_raw:
            num_val = float(num_raw.replace(",", "."))
        elif "." in num_raw and "," in num_raw:
            num_val = float(num_raw.replace(".", "").replace(",", "."))
        else:
            num_val = float(num_raw)
        unit = (m.group(2) or "").lower()
        mult = {"tỷ": 1_000_000_000, "b": 1_000_000_000, "triệu": 1_000_000, "m": 1_000_000, "nghìn": 1_000, "k": 1_000}.get(unit, 1)
        return int(round(num_val * mult))

    def _parse_used_percent(text: str) -> Optional[float]:
        norm = text.replace("\xa0", " ").strip()
        m = re.search(r'đã\s*dùng\s*([\d.,]+)\s*%', norm, re.IGNORECASE)
        if not m:
            return None
        try:
            return float(m.group(1).replace(",", "."))
        except ValueError:
            return None

    def _format_vn_tokens(tokens: int, max_decimals: int = 2) -> str:
        if tokens >= 1_000_000_000:
            val = f"{tokens / 1_000_000_000:.{max_decimals}f}".rstrip("0").rstrip(".").replace(".", ",")
            return f"{val} tỷ"
        if tokens >= 1_000_000:
            millions = round(tokens / 1_000_000)
            return f"{millions:,} triệu".replace(",", ".")
        if tokens >= 1_000:
            return f"{round(tokens / 1_000):,} nghìn".replace(",", ".")
        return f"{tokens:,}".replace(",", ".")

    def _format_vn_ratio(rem_tokens: int, tot_tokens: int) -> str:
        if rem_tokens >= 1_000_000_000 and tot_tokens >= 1_000_000_000:
            rem_num = f"{rem_tokens / 1_000_000_000:.2f}".rstrip("0").rstrip(".").replace(".", ",")
            return f"{rem_num}/{_format_vn_tokens(tot_tokens, 2)}"
        return f"{_format_vn_tokens(rem_tokens, 2)}/{_format_vn_tokens(tot_tokens, 2)}"

    topup_balance = live_sub.get("topupBalance")
    topup_total = live_sub.get("topupTotal")
    parsed_topup_tokens = _parse_vn_token_count(raw_topup_label)
    topup_used_pct = _parse_used_percent(raw_topup_label)
    if parsed_topup_tokens is None:
        if topup_balance is not None and topup_total and topup_total > 0:
            parsed_topup_tokens = int(round((topup_balance / topup_total) * 1_000_000_000))
        else:
            parsed_topup_tokens = 982_000_000

    if topup_balance and topup_total and topup_total > topup_balance > 0:
        topup_quota_total = int(round(parsed_topup_tokens * (topup_total / topup_balance)))
    elif topup_used_pct is not None and 0.0 <= topup_used_pct < 100.0:
        topup_quota_total = int(round(parsed_topup_tokens / (1.0 - topup_used_pct / 100.0)))
    else:
        topup_quota_total = parsed_topup_tokens

    if topup_quota_total > 1_000_000_000:
        topup_quota_total = math.ceil(topup_quota_total / 1_000_000_000) * 1_000_000_000

    vip_remaining_tokens = max(0, int(parsed_topup_tokens))
    vip_total_tokens = max(vip_remaining_tokens, int(topup_quota_total))
    if topup_balance is not None and topup_total and topup_total > 0:
        remaining_percent = round(max(0.0, min(100.0, (topup_balance / topup_total) * 100.0)), 1)
    elif topup_used_pct is not None:
        remaining_percent = round(max(0.0, min(100.0, 100.0 - float(topup_used_pct))), 1)
    elif vip_total_tokens > 0:
        remaining_percent = round(max(0.0, min(100.0, (vip_remaining_tokens / vip_total_tokens) * 100.0)), 1)
    else:
        remaining_percent = 100.0

    weekly_quota_total = 100_000_000
    weekly_remaining_tokens = max(0, int(round(weekly_quota_total * (100 - float(pct or 0)) / 100.0)))
    return {
        "vip_tokens": _format_vn_ratio(vip_remaining_tokens, vip_total_tokens),
        "remaining_percent": remaining_percent,
        "remaining_tokens": vip_remaining_tokens,
        "total_quota_tokens": vip_total_tokens,
        "weekly_used_percent": max(0.0, min(100.0, float(pct or 0))),
        "weekly_remaining_tokens": weekly_remaining_tokens,
        "weekly_quota_total": weekly_quota_total,
        "weekly_reset_label": str(live_sub.get("statusSubtitle") or "").strip(),
        "weekly_resets_at": free_usage.get("resetsAt"),
        "free_label": live_sub.get("usageRowValueLabel") or f"Đã dùng {pct}%",
    }


_SUBSCRIPTION_ACTION_ID = "406cd44441421b58cea8309747129141947de9f499"


async def _discover_subscription_action_id(auth: MuseAuth) -> Optional[str]:
    global _SUBSCRIPTION_ACTION_ID
    try:
        r_page = await auth.browser.get("https://muse.ai/thread/new", headers={"Accept": "text/html"})
        if r_page.status_code != 200:
            return None
        base_chunks = sorted(set(re.findall(r"/_next/static/[A-Za-z0-9_./-]+\.js", r_page.text)))
        pattern = re.compile(r'createServerReference\)\("([0-9a-f]{40,42})",[^)]+"fetchSubscriptionAction"\)')
        lazy_chunks: set[str] = set()
        for c in base_chunks:
            rc = await auth.browser.get("https://muse.ai" + c)
            m = pattern.search(rc.text)
            if m:
                _SUBSCRIPTION_ACTION_ID = m.group(1)
                return _SUBSCRIPTION_ACTION_ID
            for lm in re.findall(r'(?:static/immutable/chunks/|/_next/static/immutable/chunks/)([A-Za-z0-9_-]+\.js)', rc.text):
                lazy_chunks.add("/_next/static/immutable/chunks/" + lm)
        for c in sorted(lazy_chunks - set(base_chunks)):
            rc = await auth.browser.get("https://muse.ai" + c)
            m = pattern.search(rc.text)
            if m:
                _SUBSCRIPTION_ACTION_ID = m.group(1)
                return _SUBSCRIPTION_ACTION_ID
    except Exception as exc:
        logger.debug(f"Auto-discover fetchSubscriptionAction failed: {exc}")
    return None


async def fetch_live_subscription(auth: Optional[MuseAuth] = None, bypass_cache: bool = False) -> Optional[dict]:
    global _subscription_cache
    active_id = get_active_account_id()
    use_shared_cache = (auth is None and not bypass_cache)
    now = time.time()
    if (
        use_shared_cache
        and _subscription_cache["data"]
        and _subscription_cache.get("account_id") == active_id
        and (now - _subscription_cache["timestamp"] < 20)
    ):
        return _subscription_cache["data"]

    async def _do_fetch() -> Optional[dict]:
        nonlocal auth
        should_close = False
        if auth is None:
            auth = MuseAuth(state_dir=get_active_account_dir())
            await auth.load_cookies()
            should_close = True

        try:
            payload = json.dumps([{"includeAgreement": False}])

            async def _post_sub(action_id: str):
                headers = {
                    "Next-Action": action_id,
                    "Accept": "text/x-component",
                    "Content-Type": "text/plain;charset=UTF-8",
                    "Origin": "https://muse.ai",
                    "Referer": "https://muse.ai/",
                    "Sec-Fetch-Site": "same-origin",
                    "Sec-Fetch-Mode": "cors",
                    "Sec-Fetch-Dest": "empty",
                }
                return await auth.browser.post(
                    "https://muse.ai/",
                    data=payload,
                    headers=headers,
                )

            resp = await _post_sub(_SUBSCRIPTION_ACTION_ID)
            if resp.status_code in (403, 404, 409):
                new_action_id = await _discover_subscription_action_id(auth)
                if new_action_id:
                    resp = await _post_sub(new_action_id)
            if resp.status_code == 200:
                for line in resp.text.splitlines():
                    if line.startswith("1:"):
                        try:
                            data = json.loads(line[2:])
                            if data.get("success") and "subscription" in data:
                                sub = data["subscription"]
                                if not should_close:
                                    return sub
                                _subscription_cache["data"] = sub
                                _subscription_cache["account_id"] = active_id
                                _subscription_cache["timestamp"] = time.time()
                                return sub
                        except Exception:
                            pass
                    match = re.search(r'\{"success":\s*true.+subscription.+\}', line)
                    if match:
                        try:
                            data = json.loads(match.group(0))
                            if "subscription" in data:
                                sub = data["subscription"]
                                if not should_close:
                                    return sub
                                _subscription_cache["data"] = sub
                                _subscription_cache["account_id"] = active_id
                                _subscription_cache["timestamp"] = time.time()
                                return sub
                        except Exception:
                            pass
        except Exception as e:
            logger.warning(f"Lỗi khi lấy thông tin hạn mức live từ tài khoản: {e}")
        finally:
            if should_close:
                await auth.close()

        if not should_close:
            return None
        if _subscription_cache.get("account_id") == active_id:
            return _subscription_cache["data"]
        return None

    if auth is not None:
        return await _do_fetch()

    async with _subscription_lock:
        now = time.time()
        if (
            use_shared_cache
            and _subscription_cache["data"]
            and _subscription_cache.get("account_id") == active_id
            and (now - _subscription_cache["timestamp"] < 20)
        ):
            return _subscription_cache["data"]
        return await _do_fetch()


_auth_status_cache = {
    "data": None,
    "timestamp": 0.0,
}


def invalidate_subscription_cache():
    global _subscription_cache, _auth_status_cache
    _subscription_cache = {
        "data": None,
        "timestamp": 0.0,
    }
    _auth_status_cache = {
        "data": None,
        "timestamp": 0.0,
    }


# --- API Routes ---

@app.get("/api/auth/status")
async def auth_status(force: bool = False):
    global _auth_status_cache
    active_id = get_active_account_id()
    if (
        not force
        and _auth_status_cache["data"] is not None
        and _auth_status_cache.get("account_id") == active_id
    ):
        if (time.time() - _auth_status_cache["timestamp"]) < 60.0:
            return _auth_status_cache["data"]

    if force:
        invalidate_subscription_cache()
    logged_in = is_authenticated()
    acc_dir = get_active_account_dir()
    email = None
    email_file = acc_dir / "email.txt"
    if email_file.exists():
        email = email_file.read_text(encoding="utf-8").strip()

    is_alive = False
    viewer_id = None
    context_window = 350000
    model_name = "Auto (23zô AI Engine)"
    
    if logged_in:
        try:
            auth = MuseAuth(state_dir=acc_dir)
            await auth.load_cookies()
            check = await auth.auth_check()
            is_alive = check.get("ok") is True
            viewer_id = check.get("viewer_id")
            await auth.close()

            try:
                client = await get_or_create_client()
                m = await client.model_get()
                models = (m.get("result") or {}).get("available_models") or []
                if models and isinstance(models[0], dict):
                    context_window = models[0].get("context_window_tokens", 350000)
                    model_name = models[0].get("display_name", "Auto")
            except Exception:
                pass
        except Exception:
            is_alive = False

    # Calculate fallback reset date if remote offline
    import datetime
    today = datetime.date.today()
    days_ahead = 6 - today.weekday()
    if days_ahead <= 0:
        days_ahead += 7
    next_reset = today + datetime.timedelta(days=days_ahead)
    reset_date_str = next_reset.strftime("%d tháng %m")

    # Fetch live exact un-mocked subscription metrics from account
    live_sub = None
    if logged_in and is_alive:
        try:
            live_sub = await fetch_live_subscription()
        except Exception:
            pass

    if live_sub:
        free_usage = live_sub.get("usage") or {}
        pct = free_usage.get("percentUsed", 0)
        tier_obj = live_sub.get("tier") or {}
        tier_name = str(tier_obj.get("name") or "23zô AI Miễn phí").replace("Muse", "23zô AI")

        raw_topup_label = str(live_sub.get("topupRowValueLabel") or "Đã dùng 0% (Còn 1 tỷ token)")
        topup_capitalized = raw_topup_label.replace("(còn", "(Còn").replace(" còn ", " Còn ")

        def _parse_vn_token_count(text: str) -> Optional[int]:
            norm = text.replace("\xa0", " ").strip()
            m = re.search(r'còn\s+([\d.,]+)\s*(tỷ|triệu|nghìn|k|m|b)?', norm, re.IGNORECASE)
            if not m:
                return None
            num_raw = m.group(1).replace(" ", "")
            # Handle Vietnamese decimal comma or dot
            if "," in num_raw and "." not in num_raw:
                num_val = float(num_raw.replace(",", "."))
            elif "." in num_raw and "," in num_raw:
                num_val = float(num_raw.replace(".", "").replace(",", "."))
            else:
                num_val = float(num_raw)
            unit = (m.group(2) or "").lower()
            mult = {
                "tỷ": 1_000_000_000,
                "b": 1_000_000_000,
                "triệu": 1_000_000,
                "m": 1_000_000,
                "nghìn": 1_000,
                "k": 1_000,
            }.get(unit, 1)
            return int(round(num_val * mult))

        def _parse_used_percent(text: str) -> Optional[float]:
            norm = text.replace("\xa0", " ").strip()
            m = re.search(r'đã\s*dùng\s*([\d.,]+)\s*%', norm, re.IGNORECASE)
            if not m:
                return None
            try:
                return float(m.group(1).replace(",", "."))
            except ValueError:
                return None

        def _format_vn_tokens(tokens: int, max_decimals: int = 2) -> str:
            if tokens >= 1_000_000_000:
                val = f"{tokens / 1_000_000_000:.{max_decimals}f}".rstrip("0").rstrip(".").replace(".", ",")
                return f"{val} tỷ"
            if tokens >= 1_000_000:
                millions = round(tokens / 1_000_000)
                return f"{millions:,} triệu".replace(",", ".")
            if tokens >= 1_000:
                return f"{round(tokens / 1_000):,} nghìn".replace(",", ".")
            return f"{tokens:,}".replace(",", ".")

        def _format_vn_ratio(rem_tokens: int, tot_tokens: int) -> str:
            if rem_tokens >= 1_000_000_000 and tot_tokens >= 1_000_000_000:
                rem_num = f"{rem_tokens / 1_000_000_000:.2f}".rstrip("0").rstrip(".").replace(".", ",")
                return f"{rem_num}/{_format_vn_tokens(tot_tokens, 2)}"
            return f"{_format_vn_tokens(rem_tokens, 2)}/{_format_vn_tokens(tot_tokens, 2)}"

        topup_balance = live_sub.get("topupBalance")
        topup_total = live_sub.get("topupTotal")
        parsed_topup_tokens = _parse_vn_token_count(raw_topup_label)
        topup_used_pct = _parse_used_percent(raw_topup_label)
        if parsed_topup_tokens is None:
            if topup_balance is not None and topup_total and topup_total > 0:
                parsed_topup_tokens = int(round((topup_balance / topup_total) * 1_000_000_000))
            else:
                parsed_topup_tokens = 982_000_000

        if topup_balance and topup_total and topup_total > topup_balance > 0:
            topup_quota_total = int(round(parsed_topup_tokens * (topup_total / topup_balance)))
        elif topup_used_pct is not None and 0.0 <= topup_used_pct < 100.0:
            topup_quota_total = int(round(parsed_topup_tokens / (1.0 - topup_used_pct / 100.0)))
        else:
            topup_quota_total = parsed_topup_tokens

        if topup_quota_total > 1_000_000_000:
            topup_quota_total = math.ceil(topup_quota_total / 1_000_000_000) * 1_000_000_000

        # Token VIP reflects pure top-up balance only (separate from weekly free quota)
        weekly_quota_total = 100_000_000
        weekly_remaining_tokens = max(0, int(round(weekly_quota_total * (100 - float(pct or 0)) / 100.0)))
        vip_remaining_tokens = max(0, int(parsed_topup_tokens))
        vip_total_tokens = max(vip_remaining_tokens, int(topup_quota_total))
        if topup_balance is not None and topup_total and topup_total > 0:
            remaining_percent = round(max(0.0, min(100.0, (topup_balance / topup_total) * 100.0)), 1)
        elif topup_used_pct is not None:
            remaining_percent = round(max(0.0, min(100.0, 100.0 - float(topup_used_pct))), 1)
        elif vip_total_tokens > 0:
            remaining_percent = round(max(0.0, min(100.0, (vip_remaining_tokens / vip_total_tokens) * 100.0)), 1)
        else:
            remaining_percent = 100.0
        used_percent_total = round(100.0 - remaining_percent, 1)

        vip_tokens_str = _format_vn_ratio(vip_remaining_tokens, vip_total_tokens)
        topup_only_str = _format_vn_tokens(vip_remaining_tokens)
        weekly_remaining_str = _format_vn_tokens(weekly_remaining_tokens)
        total_quota_label = _format_vn_tokens(vip_total_tokens)

        usage_data = {
            "tier_name": tier_name,
            "free_plan": {
                "name": live_sub.get("usageRowLabel") or "Gói miễn phí",
                "used_percent": pct,
                "label": live_sub.get("usageRowValueLabel") or f"Đã dùng {pct}%",
                "subtitle": live_sub.get("statusSubtitle") or f"Giới hạn hàng tuần sẽ đặt lại vào {reset_date_str}",
                "resets_at": free_usage.get("resetsAt"),
                "weekly_quota_total": weekly_quota_total,
                "weekly_remaining_tokens": weekly_remaining_tokens,
                "weekly_remaining_label": weekly_remaining_str,
            },
            "additional_tokens": {
                "name": "Token VIP",
                "vip_tokens": vip_tokens_str,
                "topup_tokens": vip_remaining_tokens,
                "topup_only_label": topup_only_str,
                "total_tokens": vip_remaining_tokens,
                "total_quota_tokens": vip_total_tokens,
                "total_quota_label": total_quota_label,
                "remaining_percent": remaining_percent,
                "used_percent": used_percent_total,
                "label": f"Token VIP: {vip_tokens_str}",
                "tokens_left": vip_tokens_str,
                "subtitle": f"Không bao giờ hết hạn (Token VIP: {topup_only_str} / {total_quota_label} • Tuần còn: {weekly_remaining_str})",
                "topup_balance": topup_balance or 0,
                "topup_total": topup_total or 0,
            },
            "cta_label": live_sub.get("entryPointCtaLabel") or "Nâng cấp",
            "is_live": True,
        }
    else:
        vip_tokens_str = "982 triệu"
        usage_data = {
            "tier_name": "23zô AI Miễn phí",
            "free_plan": {
                "name": "Gói miễn phí",
                "used_percent": 26,
                "label": "Đã dùng 26%",
                "subtitle": "Giới hạn hàng tuần sẽ đặt lại vào 19 tháng 11",
            },
            "additional_tokens": {
                "name": "Token VIP",
                "vip_tokens": vip_tokens_str,
                "used_percent": 0,
                "label": f"Token VIP: {vip_tokens_str}",
                "tokens_left": vip_tokens_str,
                "subtitle": "Không bao giờ hết hạn",
            },
            "cta_label": "Nâng cấp",
            "is_live": False,
        }

    res_dict = {
        "authenticated": logged_in,
        "is_alive": is_alive,
        "email": email or ("Tài khoản 23zô AI đã kết nối" if logged_in else None),
        "viewer_id": viewer_id,
        "quota": {
            "tier": usage_data["tier_name"],
            "context_window_tokens": context_window,
            "vip_tokens": vip_tokens_str,
            "model_name": model_name,
            "status": "Hoạt động tốt (Active)",
            "refresh_cycle": usage_data["free_plan"]["subtitle"],
            "video_quota_status": "Không giới hạn phiên hiện tại",
        },
        "usage": usage_data,
    }
    _auth_status_cache["data"] = res_dict
    _auth_status_cache["account_id"] = active_id
    _auth_status_cache["timestamp"] = time.time()
    return res_dict


@app.get("/api/usage")
async def get_usage_endpoint():
    if not is_authenticated():
        raise HTTPException(status_code=401, detail="Chưa đăng nhập tài khoản.")
    sub = await fetch_live_subscription()
    if not sub:
        raise HTTPException(status_code=502, detail="Chưa thể lấy thông tin mức sử dụng trực tiếp từ tài khoản.")
    return sub


FEATURE_THREAD_TITLES: dict[str, str] = {
    "chat": "23zôAI Chat",
    "movie": "23zôAI Movie",
    "video": "23zôAI Video",
    "image": "23zôAI Image",
    "character": "23zôAI Character",
}
_feature_session_cache: dict[str, str] = {}
_feature_session_lock = asyncio.Lock()


async def find_existing_feature_session(client: MuseClient, feature_key: str) -> Optional[str]:
    key = (feature_key or "").strip().lower()
    base_title = FEATURE_THREAD_TITLES.get(key)
    if not base_title:
        return None
    ws = get_active_workspace()
    acc_id = getattr(client, "_acc_id", None) or get_active_account_id() or "default"
    cache_key = f"{acc_id}:{ws}:{key}"
    if cache_key in _feature_session_cache:
        return _feature_session_cache[cache_key]
    title = base_title if ws == "default" else f"{base_title} [{ws}]"
    try:
        sessions_resp = await client.sessions_list()
        sessions = (sessions_resp.get("result") or {}).get("sessions") or []
        for s in sessions:
            if s.get("is_thread") and (s.get("title") or "").strip().lower() == title.lower():
                sid = s.get("session_id")
                if sid:
                    _feature_session_cache[cache_key] = sid
                    return sid
    except Exception as exc:
        logger.warning(f"[FeatureThreads] sessions_list failed: {exc}")
    return None


async def ensure_feature_session(client: MuseClient, feature_key: str) -> Optional[str]:
    """Ensure a dedicated Muse thread exists for each feature & workspace."""
    key = (feature_key or "").strip().lower()
    base_title = FEATURE_THREAD_TITLES.get(key)
    if not base_title:
        return None
    ws = get_active_workspace()
    acc_id = getattr(client, "_acc_id", None) or get_active_account_id() or "default"
    cache_key = f"{acc_id}:{ws}:{key}"
    if cache_key in _feature_session_cache:
        return _feature_session_cache[cache_key]
    title = base_title if ws == "default" else f"{base_title} [{ws}]"

    async with _feature_session_lock:
        if cache_key in _feature_session_cache:
            return _feature_session_cache[cache_key]
        existing_sid = await find_existing_feature_session(client, key)
        if existing_sid:
            return existing_sid

        sid = str(uuid.uuid4())
        try:
            await client.chat_stream(
                prompt=f"Khởi tạo luồng làm việc {title}. Chỉ trả lời ngắn gọn: Sẵn sàng.",
                session_id=sid,
                stream_timeout=8.0,
            )
            await client._conn().request(
                "POST",
                "/api/session/rename",
                {"session_id": sid, "title": title},
            )
            _feature_session_cache[cache_key] = sid
            logger.info(f"[FeatureThreads] Created dedicated thread '{title}' -> {sid}")
            return sid
        except Exception as exc:
            logger.warning(f"[FeatureThreads] Could not create thread '{title}': {exc}")
            return None


async def ensure_all_feature_sessions(client: MuseClient) -> dict[str, str]:
    created: dict[str, str] = {}
    for key in FEATURE_THREAD_TITLES:
        sid = await ensure_feature_session(client, key)
        if sid:
            created[key] = sid
    return created


PENDING_LOGIN_DIR = STATE_DIR / "_pending_login"
ALLOWED_EMAILS_CONFIG_URL = "https://haizuka.vn/config.js"


async def _fetch_allowed_muse_emails() -> set[str]:
    """Fetch and parse muse_emails allowlist from remote config.js."""
    async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as http:
        resp = await http.get(ALLOWED_EMAILS_CONFIG_URL)
        resp.raise_for_status()
        text = resp.text

    match = re.search(r"muse_emails\s*=\s*\[([\s\S]*?)\]", text)
    if not match:
        return set()
    raw_items = re.findall(r"['\"]([^'\"]+)['\"]", match.group(1))
    return {item.strip().lower() for item in raw_items if item.strip()}


@app.post("/api/auth/request-otp")
async def request_otp(data: RequestOtpModel):
    global pending_auth, pending_email
    email = data.email.strip()
    if not email:
        raise HTTPException(status_code=400, detail="Vui lòng nhập email hợp lệ.")

    try:
        allowed_emails = await _fetch_allowed_muse_emails()
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail=f"Không thể kiểm tra quyền đăng nhập từ cấu hình hệ thống: {exc}",
        )

    if email.lower() not in allowed_emails:
        raise HTTPException(
            status_code=403,
            detail="Không đủ quyền: Email này không được phép đăng nhập.",
        )

    existing_acc_id = _safe_account_id(email)
    existing_dir = get_account_state_dir(existing_acc_id)
    if (existing_dir / "cookies.json").exists():
        check_auth = MuseAuth(state_dir=existing_dir)
        try:
            await check_auth.load_cookies()
            check_res = await check_auth.auth_check()
            if check_res.get("ok") is True:
                raise HTTPException(
                    status_code=409,
                    detail=f"Email {email} đã đăng nhập rồi.",
                )
        except HTTPException:
            raise
        except Exception:
            pass
        finally:
            await check_auth.close()

    if pending_auth is not None:
        try:
            await pending_auth.close()
        except Exception:
            pass
        pending_auth = None

    if PENDING_LOGIN_DIR.exists():
        shutil.rmtree(PENDING_LOGIN_DIR, ignore_errors=True)
    PENDING_LOGIN_DIR.mkdir(parents=True, exist_ok=True)

    auth = MuseAuth(state_dir=PENDING_LOGIN_DIR)
    try:
        await auth.restart_login()
        res = await auth.send_otp(email, region=data.region)
        pending_auth = auth
        pending_email = email
        return {
            "status": "success",
            "message": f"Mã OTP đã được gửi về email {email}. Vui lòng kiểm tra hộp thư!",
            "password_login_available": bool(res.get("password_login_available", True) and auth.password_encryption),
            "details": res,
        }
    except Exception as exc:
        await auth.close()
        raise HTTPException(
            status_code=500,
            detail=f"Lỗi gửi OTP từ hệ thống 23zô AI: {exc}. Hãy đảm bảo bạn đã BẬT VPN sang Mỹ trên máy tính!",
        )


_accounts_config_lock = asyncio.Lock()


class QuickLoginModel(BaseModel):
    email: str
    password: str
    totp_secret: Optional[str] = None
    region: str = "US"


def _generate_totp_code(secret: str) -> str:
    import base64
    import hmac
    import struct

    clean = re.sub(r"[^A-Z2-7]", "", (secret or "").upper())
    if not clean:
        raise ValueError("Mã bí mật 2FA không hợp lệ.")
    pad_len = (-len(clean)) % 8
    key = base64.b32decode(clean + ("=" * pad_len))
    counter = int(time.time() // 30)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code_int = (struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1000000
    return f"{code_int:06d}"


async def _finalize_pending_login(
    auth: MuseAuth,
    email_hint: Optional[str],
    pending_dir: Path = PENDING_LOGIN_DIR,
) -> dict[str, Any]:
    await auth.save_account()
    check = await auth.auth_check()
    if check.get("ok") is not True:
        raise MuseAuthError(f"Xác thực tài khoản thất bại: {check}")
    await auth.save_cookies()

    email_str = (email_hint or "").strip() or str(check.get("viewer_id") or "account")
    acc_id = _safe_account_id(email_str)
    dest_dir = get_account_state_dir(acc_id)
    for fname in ("cookies.json", "device.json"):
        src = pending_dir / fname
        if src.exists():
            shutil.copy2(src, dest_dir / fname)
    (dest_dir / "email.txt").write_text(email_str, encoding="utf-8")

    await _evict_client(acc_id)
    async with _accounts_config_lock:
        cfg = load_accounts_config()
        cfg["active_account"] = acc_id
        for fid in ACCOUNT_FEATURE_IDS:
            if acc_id not in cfg["priorities"].get(fid, []):
                cfg["priorities"].setdefault(fid, []).append(acc_id)
        save_accounts_config(cfg)
    invalidate_subscription_cache()
    _auth_status_cache["data"] = None

    try:
        new_client = await get_client_for_account(acc_id)
        await ensure_all_feature_sessions(new_client)
    except Exception as setup_exc:
        logger.warning(f"[FeatureThreads] Post-login thread setup skipped: {setup_exc}")

    return {
        "status": "success",
        "message": f"Đăng nhập tài khoản {email_str} thành công! Hệ thống đã lưu vào danh sách.",
        "email": email_str,
        "account_id": acc_id,
    }


@app.post("/api/auth/quick-login")
async def quick_login_isolated(data: QuickLoginModel):
    email = (data.email or "").strip()
    pwd = data.password or ""
    if not email or not pwd:
        raise HTTPException(status_code=400, detail="Thiếu email hoặc mật khẩu.")

    try:
        allowed_emails = await _fetch_allowed_muse_emails()
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail=f"Không thể kiểm tra quyền đăng nhập từ cấu hình hệ thống: {exc}",
        )

    if email.lower() not in allowed_emails:
        raise HTTPException(
            status_code=403,
            detail="Không đủ quyền: Email này không được phép đăng nhập.",
        )

    existing_acc_id = _safe_account_id(email)
    existing_dir = get_account_state_dir(existing_acc_id)
    if (existing_dir / "cookies.json").exists():
        check_auth = MuseAuth(state_dir=existing_dir)
        try:
            await check_auth.load_cookies()
            check_res = await check_auth.auth_check()
            if check_res.get("ok") is True:
                raise HTTPException(status_code=409, detail=f"Email {email} đã đăng nhập rồi.")
        except HTTPException:
            raise
        except Exception:
            pass
        finally:
            await check_auth.close()

    tmp_dir = STATE_DIR / f"_pending_{uuid.uuid4().hex[:10]}"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    auth = MuseAuth(state_dir=tmp_dir)
    try:
        await auth.restart_login()
        await auth.send_otp(email, region=data.region)
        res = await auth.confirm_password(pwd)
        if isinstance(res, dict) and res.get("registration_state") == "two_factor_required":
            methods = res.get("two_factor_methods") or []
            if not (data.totp_secret or "").strip():
                raise HTTPException(status_code=400, detail="Tài khoản yêu cầu 2FA nhưng thiếu mã bí mật 2FA.")
            totp_method = next(
                (m for m in methods if m.get("method_type") not in ("SMS", "RECOVERY_CODES")),
                methods[0] if methods else {},
            )
            code_2fa = _generate_totp_code(data.totp_secret or "")
            res2 = await auth.confirm_two_factor(totp_method.get("method_id") or "", code_2fa)
            if isinstance(res2, dict) and res2.get("registration_state") == "two_factor_required":
                raise HTTPException(status_code=400, detail="Xác thực 2FA chưa hoàn tất.")
        return await _finalize_pending_login(auth, email, pending_dir=tmp_dir)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"{exc}")
    finally:
        try:
            await auth.close()
        except Exception:
            pass
        shutil.rmtree(tmp_dir, ignore_errors=True)


@app.post("/api/auth/verify-otp")
async def verify_otp(data: VerifyOtpModel):
    global pending_auth, pending_email
    if pending_auth is None:
        raise HTTPException(
            status_code=400,
            detail="Phiên gửi OTP chưa được bắt đầu hoặc đã hết hạn. Vui lòng bấm gửi lại OTP.",
        )

    code = data.otp_code.strip()
    if not code:
        raise HTTPException(status_code=400, detail="Vui lòng nhập mã OTP.")

    close_after = True
    try:
        res = await pending_auth.confirm_otp(code)
        if isinstance(res, dict) and res.get("registration_state") == "two_factor_required":
            close_after = False
            return {
                "status": "two_factor_required",
                "methods": res.get("two_factor_methods") or [],
                "message": "Tài khoản yêu cầu xác thực 2 bước (2FA).",
            }
        return await _finalize_pending_login(pending_auth, pending_email)
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Xác nhận OTP thất bại: {exc}",
        )
    finally:
        if close_after and pending_auth is not None:
            await pending_auth.close()
            pending_auth = None


@app.post("/api/auth/verify-password")
async def verify_password_login(data: VerifyPasswordModel):
    global pending_auth, pending_email
    if pending_auth is None:
        raise HTTPException(
            status_code=400,
            detail="Phiên đăng nhập chưa được bắt đầu hoặc đã hết hạn. Vui lòng nhập lại email.",
        )

    pwd = data.password
    if not pwd:
        raise HTTPException(status_code=400, detail="Vui lòng nhập mật khẩu.")

    close_after = True
    try:
        res = await pending_auth.confirm_password(pwd)
        if isinstance(res, dict) and res.get("registration_state") == "two_factor_required":
            close_after = False
            return {
                "status": "two_factor_required",
                "methods": res.get("two_factor_methods") or [],
                "message": "Tài khoản yêu cầu xác thực 2 bước (2FA).",
            }
        return await _finalize_pending_login(pending_auth, pending_email)
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Đăng nhập bằng mật khẩu thất bại: {exc}",
        )
    finally:
        if close_after and pending_auth is not None:
            await pending_auth.close()
            pending_auth = None


@app.post("/api/auth/two-factor/send-code")
async def send_two_factor_code(data: TwoFactorSendModel):
    if pending_auth is None:
        raise HTTPException(
            status_code=400,
            detail="Phiên đăng nhập chưa được bắt đầu hoặc đã hết hạn.",
        )
    try:
        res = await pending_auth.send_two_factor_code(data.method_id)
        return {"status": "success", "details": res}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Gửi mã 2FA thất bại: {exc}")


@app.post("/api/auth/verify-two-factor")
async def verify_two_factor(data: TwoFactorVerifyModel):
    global pending_auth, pending_email
    if pending_auth is None:
        raise HTTPException(
            status_code=400,
            detail="Phiên đăng nhập chưa được bắt đầu hoặc đã hết hạn.",
        )
    code = data.code.strip()
    if not code:
        raise HTTPException(status_code=400, detail="Vui lòng nhập mã xác thực 2FA.")

    close_after = True
    try:
        res = await pending_auth.confirm_two_factor(data.method_id, code)
        if isinstance(res, dict) and res.get("registration_state") == "two_factor_required":
            close_after = False
            return {
                "status": "two_factor_required",
                "methods": res.get("two_factor_methods") or [],
                "message": "Vui lòng hoàn tất bước xác thực 2FA tiếp theo.",
            }
        return await _finalize_pending_login(pending_auth, pending_email)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Xác thực 2FA thất bại: {exc}")
    finally:
        if close_after and pending_auth is not None:
            await pending_auth.close()
            pending_auth = None


@app.post("/api/auth/logout")
async def logout():
    acc_id = get_active_account_id()
    if acc_id:
        await _evict_client(acc_id)
        acc_dir = ACCOUNTS_DIR / acc_id
        if acc_dir.exists():
            shutil.rmtree(acc_dir, ignore_errors=True)
    cfg = load_accounts_config()
    save_accounts_config(cfg)
    _feature_session_cache.clear()
    invalidate_subscription_cache()
    _auth_status_cache["data"] = None

    for fname in ["cookies.json", "email.txt"]:
        fpath = STATE_DIR / fname
        if fpath.exists():
            fpath.unlink()

    return {"status": "success", "message": "Đã đăng xuất tài khoản hiện tại.", "active_account": cfg.get("active_account", "")}


class AccountSwitchModel(BaseModel):
    account_id: str


class AccountPriorityModel(BaseModel):
    feature: str
    order: list[str]


_avatar_sync_locks: dict[str, asyncio.Lock] = {}
_AVATAR_VARIANTS = ("image", "idle", "working", "making", "celebrate", "levelup")
_DEFAULT_AVATAR_FILES = {
    "image": "hatch.jpg",
    "idle": "hatch.mp4",
    "working": "hatch_working.mp4",
    "making": "hatch_making_something.mp4",
    "celebrate": "hatch_milestone_achievement.mp4",
    "levelup": "hatch_milestone_level_up.mp4",
}


def _get_account_avatar_dir(acc_id: str) -> Path:
    d = get_account_state_dir(acc_id) / "avatar_cache"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _default_avatar_payload(acc_id: str = "") -> dict[str, Any]:
    return {
        "status": "success",
        "account_id": acc_id,
        "name": "",
        "revision": "default",
        "poster": "/static/mascot/hatch.jpg",
        "videos": {
            "idle": "/static/mascot/hatch.mp4",
            "working": "/static/mascot/hatch_working.mp4",
            "making": "/static/mascot/hatch_making_something.mp4",
            "celebrate": "/static/mascot/hatch_milestone_achievement.mp4",
            "levelup": "/static/mascot/hatch_milestone_level_up.mp4",
        },
    }


def _build_avatar_payload_from_meta(acc_id: str, meta: dict[str, Any]) -> dict[str, Any]:
    av_dir = _get_account_avatar_dir(acc_id)
    rev = str(meta.get("revision") or "1")
    files = meta.get("files") or {}

    img_name = files.get("image")
    poster = (
        f"/api/accounts/{acc_id}/avatar/image?v={rev}"
        if img_name and (av_dir / img_name).exists()
        else "/static/mascot/hatch.jpg"
    )

    idle_name = files.get("idle")
    idle_url = (
        f"/api/accounts/{acc_id}/avatar/idle?v={rev}"
        if idle_name and (av_dir / idle_name).exists()
        else "/static/mascot/hatch.mp4"
    )

    videos: dict[str, str] = {}
    for k in ("idle", "working", "making", "celebrate", "levelup"):
        fname = files.get(k)
        if fname and (av_dir / fname).exists():
            videos[k] = f"/api/accounts/{acc_id}/avatar/{k}?v={rev}"
        elif idle_name and (av_dir / idle_name).exists():
            videos[k] = idle_url
        else:
            videos[k] = f"/static/mascot/{_DEFAULT_AVATAR_FILES[k]}"

    return {
        "status": "success",
        "account_id": acc_id,
        "name": str(meta.get("name") or ""),
        "revision": rev,
        "poster": poster,
        "videos": videos,
    }


async def sync_account_avatar(acc_id: str, force: bool = False) -> dict[str, Any]:
    aid = _safe_account_id(acc_id)
    acc_dir = get_account_state_dir(aid)
    if not _is_account_dir_authenticated(acc_dir):
        return _default_avatar_payload(aid)

    av_dir = _get_account_avatar_dir(aid)
    meta_file = av_dir / "meta.json"
    lock = _avatar_sync_locks.setdefault(aid, asyncio.Lock())

    async with lock:
        meta: dict[str, Any] = {}
        if meta_file.exists():
            try:
                loaded = json.loads(meta_file.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    meta = loaded
            except Exception:
                meta = {}

        cached_files = meta.get("files") or {}
        has_cached_primary = bool(
            (cached_files.get("image") and (av_dir / cached_files["image"]).exists())
            or (cached_files.get("idle") and (av_dir / cached_files["idle"]).exists())
        )
        if meta and not force and (time.time() - float(meta.get("checked_at") or 0)) < 30.0 and has_cached_primary:
            return _build_avatar_payload_from_meta(aid, meta)

        try:
            client = await get_client_for_account(aid)
            resp = await client._conn().request("GET", "/api/identity")
            body_json = json.loads(resp.body) if getattr(resp, "body", None) else {}
            if not body_json.get("ok"):
                raise RuntimeError(f"/api/identity failed: {body_json}")

            result = body_json.get("result") or {}
            name = str(result.get("name") or "")
            av = result.get("avatar") or {}
            rev = str(av.get("assets_revision") or result.get("updated_ms") or av.get("canonical_path") or "")

            if rev and rev == str(meta.get("revision") or "") and has_cached_primary:
                meta["checked_at"] = time.time()
                meta["name"] = name
                meta_file.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
                return _build_avatar_payload_from_meta(aid, meta)

            vv = av.get("video_variants") or {}
            dvv = av.get("darkmode_video_variants") or {}
            desired: dict[str, Optional[str]] = {
                "image": av.get("image_path") or av.get("darkmode_image_path"),
                "idle": vv.get("idle") or vv.get("connecting") or dvv.get("idle"),
                "working": vv.get("working") or vv.get("waiting_for_subagents") or dvv.get("working") or vv.get("idle"),
                "making": vv.get("making_something") or vv.get("working") or dvv.get("making_something") or vv.get("idle"),
                "levelup": vv.get("milestone_level_up") or dvv.get("milestone_level_up") or vv.get("working") or vv.get("idle"),
                "celebrate": vv.get("milestone_achievement") or vv.get("milestone_level_up") or dvv.get("milestone_achievement") or dvv.get("milestone_level_up") or vv.get("idle"),
            }

            unique_remotes = list(dict.fromkeys(p for p in desired.values() if isinstance(p, str) and p.strip()))
            downloaded_bytes: dict[str, bytes] = {}

            async def _fetch_remote(remote_path: str) -> tuple[str, Optional[bytes]]:
                try:
                    raw = await client.fs.raw(remote_path)
                    if isinstance(raw, (bytes, bytearray)) and len(raw) > 512:
                        return remote_path, bytes(raw)
                except Exception as exc:
                    logger.debug(f"[AvatarSync] fs.raw failed for {aid}:{remote_path}: {exc}")
                return remote_path, None

            fetched_pairs = await asyncio.gather(*[_fetch_remote(rp) for rp in unique_remotes])
            for rp, raw_data in fetched_pairs:
                if raw_data is not None:
                    downloaded_bytes[rp] = raw_data

            new_files: dict[str, str] = {}
            for key, remote_path in desired.items():
                if not remote_path or remote_path not in downloaded_bytes:
                    continue
                ext = Path(remote_path).suffix.lower()
                if key == "image":
                    ext = ext if ext in (".webp", ".png", ".jpg", ".jpeg") else ".webp"
                else:
                    ext = ext if ext in (".mp4", ".webm") else ".mp4"
                fname = f"{key}{ext}"
                (av_dir / fname).write_bytes(downloaded_bytes[remote_path])
                new_files[key] = fname

            if not new_files and has_cached_primary:
                meta["checked_at"] = time.time()
                meta_file.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
                return _build_avatar_payload_from_meta(aid, meta)

            new_meta = {
                "revision": rev or str(int(time.time())),
                "name": name,
                "checked_at": time.time(),
                "files": new_files,
            }
            meta_file.write_text(json.dumps(new_meta, ensure_ascii=False, indent=2), encoding="utf-8")
            return _build_avatar_payload_from_meta(aid, new_meta)
        except Exception as exc:
            logger.warning(f"[AvatarSync] Failed syncing avatar for {aid}: {exc}")
            if has_cached_primary:
                return _build_avatar_payload_from_meta(aid, meta)
            return _default_avatar_payload(aid)


async def fetch_account_invite_info(auth: MuseAuth) -> dict[str, Any]:
    try:
        resp = await auth.browser.get(
            "https://muse.ai/api/hatch/invite",
            headers={
                "Accept": "application/json",
                "Referer": "https://muse.ai/",
            },
        )
        if resp.status_code == 200:
            data = resp.json()
            if isinstance(data, dict) and data.get("code"):
                return {
                    "invite_code": str(data.get("code") or "").strip(),
                    "invite_uses_remaining": data.get("uses_remaining"),
                    "invite_max_uses": data.get("max_uses"),
                }
    except Exception as exc:
        logger.debug(f"[InviteInfo] failed: {exc}")
    return {}


async def _inspect_single_account(acc_id: str, active_id: str, live: bool = False) -> dict[str, Any]:
    acc_dir = get_account_state_dir(acc_id)
    email_file = acc_dir / "email.txt"
    email = email_file.read_text(encoding="utf-8").strip() if email_file.exists() else acc_id
    cached = _account_quota_cache.get(acc_id, {})

    avatar_name = cached.get("avatar_name", "")
    avatar_url = cached.get("avatar_url", "/static/mascot/hatch.jpg")
    avatar_video_url = cached.get("avatar_video_url", "/static/mascot/hatch.mp4")
    av_meta_file = _get_account_avatar_dir(acc_id) / "meta.json"
    if av_meta_file.exists():
        try:
            av_meta = json.loads(av_meta_file.read_text(encoding="utf-8"))
            if isinstance(av_meta, dict):
                built = _build_avatar_payload_from_meta(acc_id, av_meta)
                avatar_name = built.get("name") or avatar_name
                avatar_url = built.get("poster") or avatar_url
                avatar_video_url = (built.get("videos") or {}).get("idle") or avatar_video_url
        except Exception:
            pass

    info: dict[str, Any] = {
        "id": acc_id,
        "email": email,
        "is_active": acc_id == active_id,
        "authenticated": _is_account_dir_authenticated(acc_dir),
        "is_alive": cached.get("is_alive"),
        "viewer_id": cached.get("viewer_id"),
        "vip_tokens": cached.get("vip_tokens", "—"),
        "remaining_percent": cached.get("remaining_percent"),
        "remaining_tokens": cached.get("remaining_tokens", 0),
        "weekly_used_percent": cached.get("weekly_used_percent"),
        "weekly_reset_label": cached.get("weekly_reset_label", ""),
        "weekly_resets_at": cached.get("weekly_resets_at"),
        "free_label": cached.get("free_label", ""),
        "avatar_name": avatar_name,
        "avatar_url": avatar_url,
        "avatar_video_url": avatar_video_url,
        "invite_code": cached.get("invite_code", ""),
        "invite_uses_remaining": cached.get("invite_uses_remaining"),
        "invite_max_uses": cached.get("invite_max_uses"),
    }
    if live and info["authenticated"]:
        auth = MuseAuth(state_dir=acc_dir)
        try:
            await auth.load_cookies()
            check = await auth.auth_check()
            info["is_alive"] = check.get("ok") is True
            info["viewer_id"] = check.get("viewer_id")
            sub, inv = await asyncio.gather(
                fetch_live_subscription(auth, bypass_cache=True),
                fetch_account_invite_info(auth),
            )
            if sub:
                summary = _extract_quota_summary(sub)
                info["vip_tokens"] = summary["vip_tokens"]
                info["remaining_percent"] = summary["remaining_percent"]
                info["remaining_tokens"] = summary.get("remaining_tokens", 0)
                info["weekly_used_percent"] = summary.get("weekly_used_percent", 0)
                info["weekly_reset_label"] = summary.get("weekly_reset_label", "")
                info["weekly_resets_at"] = summary.get("weekly_resets_at")
                info["free_label"] = summary["free_label"]
            if inv and inv.get("invite_code"):
                info["invite_code"] = inv["invite_code"]
                info["invite_uses_remaining"] = inv.get("invite_uses_remaining")
                info["invite_max_uses"] = inv.get("invite_max_uses")
            try:
                av_data = await sync_account_avatar(acc_id, force=True)
                info["avatar_name"] = av_data.get("name") or ""
                info["avatar_url"] = av_data.get("poster") or "/static/mascot/hatch.jpg"
                info["avatar_video_url"] = (av_data.get("videos") or {}).get("idle") or "/static/mascot/hatch.mp4"
            except Exception as av_exc:
                logger.debug(f"[AvatarSync] live inspect skipped for {acc_id}: {av_exc}")
            info["_cached_at"] = time.time()
            _account_quota_cache[acc_id] = dict(info)
        except Exception:
            info["is_alive"] = False
        finally:
            try:
                await auth.close()
            except Exception:
                pass
    return info


@app.get("/api/accounts")
async def list_accounts(live: bool = False):
    cfg = load_accounts_config()
    saved_ids = list_saved_account_ids()
    active_id = cfg.get("active_account", "")
    disabled_set = set(cfg.get("disabled_accounts") or [])
    caps_map = cfg.get("capabilities") or {}
    items = await asyncio.gather(*[_inspect_single_account(aid, active_id, live=live) for aid in saved_ids])
    for it in items:
        it["enabled"] = it["id"] not in disabled_set
        it["capabilities"] = caps_map.get(it["id"]) or None
    total_tokens_count = sum(int(a.get("remaining_tokens") or 0) for a in items)
    return {
        "status": "success",
        "active_account": active_id,
        "accounts": list(items),
        "disabled_accounts": list(disabled_set),
        "total_tokens_count": total_tokens_count,
        "total_tokens_label": _format_vn_tokens_label(total_tokens_count) if total_tokens_count > 0 else "—",
        "priorities": cfg.get("priorities", {}),
        "prefer_weekly_tokens": bool(cfg.get("prefer_weekly_tokens", True)),
        "features": ACCOUNT_FEATURES,
    }


@app.get("/api/accounts/{acc_id}/live")
async def get_single_account_live(acc_id: str):
    aid = _safe_account_id(acc_id)
    if aid not in list_saved_account_ids():
        raise HTTPException(status_code=404, detail=f"Không tìm thấy tài khoản '{aid}'.")
    cfg = load_accounts_config()
    active_id = cfg.get("active_account", "")
    disabled_set = set(cfg.get("disabled_accounts") or [])
    caps_map = cfg.get("capabilities") or {}
    info = await _inspect_single_account(aid, active_id, live=True)
    info["enabled"] = aid not in disabled_set
    info["capabilities"] = caps_map.get(aid) or None
    return {"status": "success", "account": info}


class AccountSettingsModel(BaseModel):
    prefer_weekly_tokens: bool = True


@app.post("/api/accounts/settings")
async def update_account_settings(body: AccountSettingsModel):
    cfg = load_accounts_config()
    cfg["prefer_weekly_tokens"] = bool(body.prefer_weekly_tokens)
    save_accounts_config(cfg)
    return {"status": "success", "prefer_weekly_tokens": cfg["prefer_weekly_tokens"]}


class AccountToggleModel(BaseModel):
    enabled: bool = True


class AccountCapabilityCheckModel(BaseModel):
    capability: str


async def _probe_single_capability(client: Any, cap_name: str) -> dict[str, Any]:
    if cap_name == "chat":
        try:
            sid = str(uuid.uuid4())
            await client.chat_stream(
                prompt="Trả lời đúng 1 từ: OK",
                session_id=sid,
                stream_timeout=15.0,
            )
            deadline = time.monotonic() + 20.0
            while time.monotonic() < deadline:
                hist = await client.history(session_id=sid, limit=20)
                chat_events = (hist.get("result") or {}).get("chat_events") or []
                for ev in chat_events:
                    if isinstance(ev, dict) and ev.get("event_name") == "message.assistant":
                        txt = (ev.get("display_text") or (ev.get("payload") or {}).get("content") or "").strip()
                        if txt and ev.get("display_text_ready", True):
                            lowered = txt.lower()
                            if any(m in lowered for m in ("bị chặn", "không khả dụng", "forbidden", "403")):
                                return {"ok": False, "reason": txt[:200]}
                            return {"ok": True, "reason": ""}
                await asyncio.sleep(1.0)
            return {"ok": False, "reason": "Hết thời gian chờ phản hồi chat"}
        except Exception as exc:
            return {"ok": False, "reason": str(exc)[:200]}

    if cap_name == "image":
        try:
            sid = str(uuid.uuid4())
            events = await client.chat_stream(
                prompt="Tạo 1 ảnh đơn giản hình vuông màu xanh dương tối giản.",
                session_id=sid,
                stream_timeout=25.0,
            )
            found = await _poll_for_image_refs(client, {}, events, timeout=45.0)
            if found:
                return {"ok": True, "reason": ""}
            return {"ok": False, "reason": "Không tạo được ảnh"}
        except Exception as exc:
            return {"ok": False, "reason": str(exc)[:200]}

    if cap_name == "video":
        try:
            res = await client.generate_video(
                prompt="Tạo 1 video ngắn 3 giây cảnh bầu trời xanh có mây trôi nhẹ.",
                session_id=str(uuid.uuid4()),
                timeout=120.0,
                min_videos=1,
                download=False,
            )
            if res and res.videos:
                return {"ok": True, "reason": ""}
            return {"ok": False, "reason": "Không tạo được video"}
        except Exception as exc:
            return {"ok": False, "reason": str(exc)[:200]}

    raise HTTPException(status_code=400, detail=f"Tính năng '{cap_name}' không hợp lệ.")


async def _probe_single_account_capabilities(acc_id: str) -> dict[str, Any]:
    try:
        client = await get_client_for_account(acc_id)
    except Exception as exc:
        err_str = str(exc)[:200]
        return {
            "chat": {"ok": False, "reason": err_str},
            "image": {"ok": False, "reason": err_str},
            "video": {"ok": False, "reason": err_str},
            "checked_at": time.time(),
        }

    chat_res = await _probe_single_capability(client, "chat")
    image_res = await _probe_single_capability(client, "image")
    video_res = await _probe_single_capability(client, "video")
    return {
        "chat": chat_res,
        "image": image_res,
        "video": video_res,
        "checked_at": time.time(),
    }


@app.post("/api/accounts/check-capabilities")
async def check_all_accounts_capabilities():
    saved = list_saved_account_ids()
    if not saved:
        return {"status": "success", "capabilities": {}}
    results = await asyncio.gather(*[_probe_single_account_capabilities(aid) for aid in saved])
    cfg = load_accounts_config()
    caps = cfg.get("capabilities") or {}
    for aid, cap in zip(saved, results):
        caps[aid] = cap
    cfg["capabilities"] = caps
    save_accounts_config(cfg)
    return {"status": "success", "capabilities": caps}


@app.post("/api/accounts/{acc_id}/check-capabilities")
async def check_single_account_capabilities(acc_id: str):
    aid = _safe_account_id(acc_id)
    saved = list_saved_account_ids()
    if aid not in saved:
        raise HTTPException(status_code=404, detail=f"Không tìm thấy tài khoản '{aid}'.")
    cap = await _probe_single_account_capabilities(aid)
    cfg = load_accounts_config()
    caps = cfg.get("capabilities") or {}
    caps[aid] = cap
    cfg["capabilities"] = caps
    save_accounts_config(cfg)
    return {"status": "success", "account_id": aid, "capabilities": cap}


@app.post("/api/accounts/{acc_id}/check-capability")
async def check_single_account_one_capability(acc_id: str, req: AccountCapabilityCheckModel):
    aid = _safe_account_id(acc_id)
    cap_name = (req.capability or "").strip().lower()
    if cap_name not in ("chat", "image", "video"):
        raise HTTPException(status_code=400, detail="capability phải là chat, image hoặc video.")
    saved = list_saved_account_ids()
    if aid not in saved:
        raise HTTPException(status_code=404, detail=f"Không tìm thấy tài khoản '{aid}'.")
    try:
        client = await get_client_for_account(aid)
        res = await _probe_single_capability(client, cap_name)
    except Exception as exc:
        res = {"ok": False, "reason": str(exc)[:200]}
    cfg = load_accounts_config()
    caps = cfg.get("capabilities") or {}
    acc_caps = dict(caps.get(aid) or {})
    acc_caps[cap_name] = res
    acc_caps["checked_at"] = time.time()
    caps[aid] = acc_caps
    cfg["capabilities"] = caps
    save_accounts_config(cfg)
    return {"status": "success", "account_id": aid, "capability": cap_name, "result": res, "capabilities": acc_caps}


async def _reset_single_account_muse_vm(acc_id: str) -> dict[str, Any]:
    from urllib.parse import urlparse

    acc_dir = get_account_state_dir(acc_id)
    if not (acc_dir / "cookies.json").exists():
        return {"account_id": acc_id, "ok": False, "detail": "Chưa có phiên đăng nhập (cookies.json)."}

    auth = MuseAuth(state_dir=acc_dir)
    try:
        await auth.load_cookies()
        bootstrap = await auth.bootstrap_page()
        fqdn = (urlparse(bootstrap.gateway_url or "").hostname or "").strip()
        if not fqdn:
            return {"account_id": acc_id, "ok": False, "detail": "Không tìm thấy VM/gatewayUrl của tài khoản."}

        resp = await auth.browser.post(
            "https://muse.ai/api/hatch/reset-vm",
            json={"fqdn": fqdn},
            headers={
                "Accept": "*/*",
                "Content-Type": "application/json",
                "Origin": "https://muse.ai",
                "Referer": "https://muse.ai/",
                "Sec-Fetch-Site": "same-origin",
                "Sec-Fetch-Mode": "cors",
                "Sec-Fetch-Dest": "empty",
            },
        )
        if resp.status_code >= 400:
            return {
                "account_id": acc_id,
                "ok": False,
                "detail": f"HTTP {resp.status_code}: {resp.text[:250]}",
            }
    except Exception as exc:
        return {"account_id": acc_id, "ok": False, "detail": str(exc)[:250]}
    finally:
        await auth.close()

    await _evict_client(acc_id)
    for k in [key for key in list(_feature_session_cache.keys()) if key.startswith(f"{acc_id}:")]:
        _feature_session_cache.pop(k, None)
    return {"account_id": acc_id, "ok": True, "detail": "Đã reset dữ liệu Muse thành công."}


@app.post("/api/accounts/reset-all-data")
async def reset_all_accounts_muse_data():
    saved = list_saved_account_ids()
    if not saved:
        return {"status": "success", "total": 0, "succeeded": 0, "failed": 0, "results": []}
    results = await asyncio.gather(*[_reset_single_account_muse_vm(aid) for aid in saved])
    succeeded = sum(1 for r in results if r.get("ok"))
    failed = len(results) - succeeded
    return {
        "status": "success",
        "total": len(results),
        "succeeded": succeeded,
        "failed": failed,
        "results": results,
    }


@app.post("/api/accounts/{acc_id}/reset-data")
async def reset_single_account_muse_data(acc_id: str):
    aid = _safe_account_id(acc_id)
    if aid not in list_saved_account_ids():
        raise HTTPException(status_code=404, detail=f"Không tìm thấy tài khoản '{aid}'.")
    res = await _reset_single_account_muse_vm(aid)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("detail") or "Không thể reset dữ liệu Muse.")
    return {"status": "success", **res}


@app.post("/api/accounts/{acc_id}/toggle")
async def toggle_account_enabled(acc_id: str, body: AccountToggleModel):
    aid = _safe_account_id(acc_id)
    saved = list_saved_account_ids()
    if aid not in saved:
        raise HTTPException(status_code=404, detail=f"Không tìm thấy tài khoản '{aid}'.")
    cfg = load_accounts_config()
    disabled = [x for x in (cfg.get("disabled_accounts") or []) if x in saved]
    if body.enabled:
        disabled = [x for x in disabled if x != aid]
    else:
        if aid not in disabled:
            disabled.append(aid)
        await _evict_client(aid)
    cfg["disabled_accounts"] = disabled
    enabled_ids = [x for x in saved if x not in set(disabled)]
    if not body.enabled and cfg.get("active_account") == aid and enabled_ids:
        cfg["active_account"] = enabled_ids[0]
    save_accounts_config(cfg)
    invalidate_subscription_cache()
    _auth_status_cache["data"] = None
    return {
        "status": "success",
        "account_id": aid,
        "enabled": bool(body.enabled),
        "active_account": cfg.get("active_account", ""),
        "disabled_accounts": disabled,
    }


@app.post("/api/accounts/switch")
async def switch_active_account(body: AccountSwitchModel):
    aid = _safe_account_id(body.account_id)
    saved = list_saved_account_ids()
    if aid not in saved:
        raise HTTPException(status_code=404, detail=f"Không tìm thấy tài khoản '{aid}'.")
    cfg = load_accounts_config()
    cfg["disabled_accounts"] = [x for x in (cfg.get("disabled_accounts") or []) if x != aid]
    cfg["active_account"] = aid
    save_accounts_config(cfg)
    invalidate_subscription_cache()
    _auth_status_cache["data"] = None
    return {"status": "success", "active_account": aid, "priorities": cfg.get("priorities", {})}


@app.delete("/api/accounts/{acc_id}")
async def delete_saved_account(acc_id: str):
    aid = _safe_account_id(acc_id)
    await _evict_client(aid)
    acc_dir = ACCOUNTS_DIR / aid
    if not acc_dir.exists():
        raise HTTPException(status_code=404, detail=f"Không tìm thấy tài khoản '{aid}'.")
    shutil.rmtree(acc_dir, ignore_errors=True)
    _account_quota_cache.pop(aid, None)
    for k in [key for key in _feature_session_cache if key.startswith(f"{aid}:")]:
        _feature_session_cache.pop(k, None)
    cfg = load_accounts_config()
    save_accounts_config(cfg)
    invalidate_subscription_cache()
    _auth_status_cache["data"] = None
    return {"status": "success", "deleted": aid, "active_account": cfg.get("active_account", ""), "priorities": cfg.get("priorities", {})}


@app.post("/api/accounts/priorities")
async def update_account_priorities(body: AccountPriorityModel):
    fid = (body.feature or "").strip().lower()
    if fid not in ACCOUNT_FEATURE_IDS:
        raise HTTPException(status_code=400, detail=f"Tính năng '{fid}' không hợp lệ.")
    saved = list_saved_account_ids()
    new_order = [x for x in body.order if x in saved]
    for aid in saved:
        if aid not in new_order:
            new_order.append(aid)
    cfg = load_accounts_config()
    cfg["priorities"][fid] = new_order
    save_accounts_config(cfg)
    return {"status": "success", "feature": fid, "order": new_order, "priorities": cfg["priorities"]}


@app.get("/api/avatar/current")
async def get_current_account_avatar(force: bool = False):
    aid = get_active_account_id()
    if not aid:
        return _default_avatar_payload()
    return await sync_account_avatar(aid, force=force)


@app.get("/api/accounts/{acc_id}/avatar/{variant}")
async def serve_account_avatar_media(acc_id: str, variant: str):
    v = (variant or "").strip().lower()
    if v not in _AVATAR_VARIANTS:
        raise HTTPException(status_code=404, detail="Variant avatar không hợp lệ.")
    aid = _safe_account_id(acc_id)
    av_dir = _get_account_avatar_dir(aid)
    meta_file = av_dir / "meta.json"
    target_path: Optional[Path] = None
    if meta_file.exists():
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
            files = meta.get("files") or {}
            fname = files.get(v) or (files.get("idle") if v != "image" else None)
            if fname:
                cand = av_dir / fname
                if cand.exists() and cand.is_file():
                    target_path = cand
        except Exception:
            pass
    if target_path is None:
        fallback_name = _DEFAULT_AVATAR_FILES[v]
        target_path = STATIC_DIR / "mascot" / fallback_name
        if not target_path.exists():
            raise HTTPException(status_code=404, detail="Không tìm thấy tệp avatar.")

    ext = target_path.suffix.lower()
    media_type = {
        ".webp": "image/webp",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".mp4": "video/mp4",
        ".webm": "video/webm",
    }.get(ext, "application/octet-stream")
    return FileResponse(
        str(target_path),
        media_type=media_type,
        headers={"Cache-Control": "public, max-age=3600"},
    )


@app.post("/api/auth/setup-threads")
async def setup_feature_threads():
    client = await get_or_create_client()
    sessions = await ensure_all_feature_sessions(client)
    return {"status": "success", "threads": sessions, "titles": FEATURE_THREAD_TITLES}


@app.post("/api/upload")
async def upload_file(file: UploadFile = File(...)):
    filename = f"{uuid.uuid4().hex[:8]}_{file.filename}"
    ws_uploads = get_workspace_root() / "uploads"
    ws_uploads.mkdir(parents=True, exist_ok=True)
    file_path = ws_uploads / filename
    with open(file_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    return {
        "status": "success",
        "filename": filename,
        "local_path": str(file_path),
        "url": _to_outputs_url(file_path),
    }


@app.post("/api/video/generate")
async def generate_video(data: VideoGenerateModel):
    if not data.prompt.strip():
        raise HTTPException(status_code=400, detail="Mô tả video không được để trống.")

    async def _run_attempt(client: MuseClient, _acc_id: str):
        # Resolve all provided image paths reliably (supports /outputs/, /uploads/, /static/, and absolute paths)
        resolved_images: list[Path] = []
        for p in data.image_paths:
            resolved = resolve_media_path(p)
            if resolved and resolved not in resolved_images:
                resolved_images.append(resolved)

        # If continuing from a previous video, extract its last frame and prepend it as the primary visual anchor
        last_frame_path: Optional[Path] = None
        if data.previous_video_url:
            prev_video_path = resolve_media_path(data.previous_video_url)
            if prev_video_path and prev_video_path.exists():
                last_frame_path = await asyncio.to_thread(extract_last_frame_from_video, prev_video_path)
                if last_frame_path and last_frame_path.exists():
                    resolved_images = [last_frame_path] + [p for p in resolved_images if p != last_frame_path]

        # Cap reference images to at most 3 images to prevent Noise WebSocket payload overflow
        if len(resolved_images) > 3:
            resolved_images = resolved_images[:3]

        # Inject invisible professional & continuation prompt with strict character consistency
        enhanced_prompt = build_hidden_video_prompt(
            user_prompt=data.prompt,
            aspect_ratio=data.aspect_ratio,
            duration=data.duration,
            is_continuation=data.is_continuation,
            scene_index=data.scene_index,
            style_preset=data.style_preset,
            dialogue=data.dialogue,
            has_reference_images=bool(resolved_images),
            character_voices=data.character_voices,
            enable_narration=data.enable_narration,
            has_last_frame=bool(last_frame_path),
            is_retry=data.is_retry,
        )

        # Route to dedicated feature thread (23zôAI Movie or 23zôAI Video)
        is_movie_req = (data.output_category == "movies" or bool(data.project_name) or bool(data.project_id))
        target_session_id = await ensure_feature_session(client, "movie" if is_movie_req else "video")
        if not target_session_id:
            target_session_id = data.session_id if (data.is_continuation and data.session_id) else None

        logger.info(
            f"[VideoGenerate] scene={data.scene_index} cont={data.is_continuation} "
            f"images={len(resolved_images)} prompt={data.prompt[:100]!r}"
        )

        out_dir = get_output_subdir(
            category=data.output_category or ("movies" if (data.project_name or data.project_id) else "videos"),
            project_name=data.project_name,
            project_id=data.project_id,
            subfolder="scenes" if (data.output_category == "movies" or data.project_name or data.project_id) else None,
        )

        result = await client.generate_video(
            prompt=enhanced_prompt,
            images=resolved_images,
            output_dir=out_dir,
            session_id=target_session_id,
            timeout=data.timeout,
            min_videos=1,
            download=True,
        )

        downloaded_urls = []
        for p in result.downloaded:
            # Rename muse_video prefix to haiai_video if present
            if p.name.startswith("muse_"):
                new_name = "haiai_" + p.name[5:]
                new_path = p.parent / new_name
                if not new_path.exists():
                    p.rename(new_path)
                    p = new_path
            downloaded_urls.append(_to_outputs_url(p))

        if not downloaded_urls:
            err_msg = "; ".join(result.download_errors) if result.download_errors else "Không tải được video nào từ tài khoản hiện tại."
            raise RuntimeError(f"Tài khoản '{_acc_id}' không tạo/tải được video: {err_msg}")

        # Invalidate subscription cache to immediately fetch latest live quota
        invalidate_subscription_cache()

        if data.project_id and data.scene_index and downloaded_urls:
            _persist_movie_scene_video(data.project_id, data.scene_index, downloaded_urls[0])

        return {
            "status": "success",
            "session_id": result.session_id,
            "videos": downloaded_urls,
            "count": len(downloaded_urls),
            "aspect_ratio": data.aspect_ratio,
            "duration": data.duration or 5,
            "is_continuation": data.is_continuation,
            "errors": result.download_errors,
        }

    is_movie_log = (data.output_category == "movies" or bool(data.project_name) or bool(data.project_id))
    log_ctx = {
        "action_type": "movie" if is_movie_log else "video",
        "action_label": (
            f"Tạo Phim (Cảnh #{data.scene_index})"
            if is_movie_log and data.scene_index
            else ("Tạo Phim" if is_movie_log else "Tạo Video")
        ),
        "summary": data.prompt.strip()[:180],
        "project_name": data.project_name or "",
    }
    return await run_with_account_failover("video", _run_attempt, log_context=log_ctx)


_thumb_semaphore = asyncio.Semaphore(4)


@app.get("/api/video/thumbnail")
async def get_video_thumbnail(url: str):
    clean_url = url.split("?")[0]
    clean_name = Path(clean_url).name
    if not clean_name:
        raise HTTPException(status_code=400, detail="Thiếu tên file video.")

    video_path = resolve_media_path(clean_url)
    if not video_path or not video_path.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy video.")

    thumbs_dir = get_workspace_root() / "_thumbs"
    thumbs_dir.mkdir(parents=True, exist_ok=True)
    thumb_path = thumbs_dir / f"{clean_name}.jpg"

    if not thumb_path.exists():
        async with _thumb_semaphore:
            if not thumb_path.exists():
                import imageio_ffmpeg
                ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
                cmd = [
                    ffmpeg_exe,
                    "-ss", "0.1",
                    "-i", str(video_path),
                    "-vframes", "1",
                    "-vf", "scale=240:-1",
                    "-q:v", "5",
                    "-y",
                    str(thumb_path),
                ]
                _no_win = getattr(subprocess, "CREATE_NO_WINDOW", 0)
                proc = await asyncio.to_thread(
                    subprocess.run, cmd, capture_output=True, timeout=15, creationflags=_no_win
                )
                if proc.returncode != 0 or not thumb_path.exists():
                    # Fallback at t=0
                    cmd_zero = [
                        ffmpeg_exe,
                        "-i", str(video_path),
                        "-vframes", "1",
                        "-vf", "scale=240:-1",
                        "-q:v", "5",
                        "-y",
                        str(thumb_path),
                    ]
                    await asyncio.to_thread(
                        subprocess.run, cmd_zero, capture_output=True, timeout=15, creationflags=_no_win
                    )

    if not thumb_path.exists():
        raise HTTPException(status_code=500, detail="Không thể trích xuất thumbnail.")

    return FileResponse(
        str(thumb_path),
        media_type="image/jpeg",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.post("/api/video/merge")
async def merge_videos(data: MergeVideosModel):
    if not data.video_urls or len(data.video_urls) == 0:
        raise HTTPException(status_code=400, detail="Danh sách video cần ghép trống.")

    # If only 1 video provided, return it directly
    if len(data.video_urls) == 1:
        return {
            "status": "success",
            "url": data.video_urls[0],
            "count": 1,
            "message": "Chỉ có 1 cảnh, không cần ghép.",
        }

    # Resolve video paths from URLs (supports subdirectories under outputs/ and uploads/)
    resolved_paths: list[Path] = []
    for u in data.video_urls:
        clean_u = u.split("?")[0]
        file_path = resolve_media_path(clean_u)
        if not file_path or not file_path.exists():
            raise HTTPException(status_code=404, detail=f"Không tìm thấy file video: {Path(clean_u).name}")
        resolved_paths.append(file_path.resolve())

    # Prepare organized output directory & temp concat list file
    out_dir = get_output_subdir(
        category=data.output_category or ("movies" if (data.project_name or data.project_id) else "videos"),
        project_name=data.project_name,
        project_id=data.project_id,
        subfolder="exports" if (data.output_category == "movies" or data.project_name or data.project_id) else None,
    )
    timestamp = int(time.time())
    output_name = data.output_filename or f"haiai_movie_{timestamp}.mp4"
    if not output_name.endswith(".mp4"):
        output_name += ".mp4"
    output_path = out_dir / output_name

    concat_list_file = out_dir / f"concat_list_{timestamp}.txt"
    try:
        with open(concat_list_file, "w", encoding="utf-8") as f:
            for p in resolved_paths:
                f.write(f"file '{p.as_posix()}'\n")

        import imageio_ffmpeg
        ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()

        # 1. Try fast stream copy (lossless, instant)
        cmd_copy = [
            ffmpeg_exe,
            "-y",
            "-f", "concat",
            "-safe", "0",
            "-i", str(concat_list_file),
            "-c", "copy",
            str(output_path),
        ]
        _no_win = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.run(cmd_copy, capture_output=True, text=True, creationflags=_no_win)
        if proc.returncode != 0 or not output_path.exists() or output_path.stat().st_size == 0:
            logger.warning(f"FFmpeg copy concat không khả dụng ({proc.stderr[:200] if proc.stderr else 'unknown'}), chuyển sang chế độ re-encode tương thích...")
            # 2. Fallback to re-encode (guaranteed compatibility across different presets)
            cmd_reencode = [
                ffmpeg_exe,
                "-y",
                "-f", "concat",
                "-safe", "0",
                "-i", str(concat_list_file),
                "-c:v", "libx264",
                "-preset", "veryfast",
                "-crf", "22",
                "-c:a", "aac",
                "-b:a", "192k",
                str(output_path),
            ]
            proc_re = subprocess.run(cmd_reencode, capture_output=True, text=True, creationflags=_no_win)
            if proc_re.returncode != 0 or not output_path.exists():
                raise RuntimeError(f"Lỗi ghép video với FFmpeg: {proc_re.stderr[-300:] if proc_re.stderr else 'unknown'}")

        return {
            "status": "success",
            "url": _to_outputs_url(output_path),
            "filename": output_name,
            "count": len(resolved_paths),
            "size_bytes": output_path.stat().st_size,
        }
    except Exception as exc:
        logger.error(f"Lỗi khi ghép video: {exc}")
        raise HTTPException(status_code=500, detail=f"Lỗi khi ghép chuỗi cảnh phim: {exc}")
    finally:
        if concat_list_file.exists():
            try:
                concat_list_file.unlink()
            except Exception:
                pass


@app.post("/api/image/generate")
async def generate_image(data: ImageGenerateModel):
    if not data.prompt.strip():
        raise HTTPException(status_code=400, detail="Mô tả ảnh không được để trống.")

    async def _run_attempt(client: MuseClient, _acc_id: str):
        images = []
        for p in data.image_paths:
            r = resolve_media_path(p)
            if r and r not in images:
                images.append(r)

        # Inject invisible professional image prompt
        prompt_full = build_hidden_image_prompt(
            user_prompt=data.prompt,
            aspect_ratio=data.aspect_ratio,
            style_preset=data.style_preset,
        )

        is_movie_img = (data.output_category == "movies" or bool(data.project_name) or bool(data.project_id))
        target_session_id = await ensure_feature_session(client, "movie" if is_movie_img else "image")
        baseline_hist = await client.history(session_id=target_session_id, limit=50)

        events = await client.chat_stream(
            prompt=prompt_full,
            images=images,
            session_id=target_session_id,
            stream_timeout=35.0,
        )

        found_images = await _poll_for_image_refs(client, baseline_hist, events, timeout=90.0)

        out_dir = get_output_subdir(
            category=data.output_category or ("movies" if (data.project_name or data.project_id) else "images"),
            project_name=data.project_name,
            project_id=data.project_id,
            subfolder=data.subfolder or ("posters" if (data.output_category == "movies" or data.project_name or data.project_id) else None),
        )
        downloaded_urls = []
        for index, ref in enumerate(found_images):
            dest_name = f"haiai_img_{int(time.time())}_{index+1}.png"
            dest_path = out_dir / dest_name
            ok = await download_media_ref(client, ref, dest_path)
            if ok and dest_path.exists() and dest_path.stat().st_size > 0:
                downloaded_urls.append(_to_outputs_url(dest_path))

        # Invalidate subscription cache to immediately fetch latest live quota
        invalidate_subscription_cache()

        return {
            "status": "success",
            "images": downloaded_urls,
            "count": len(downloaded_urls),
            "events_count": len(events),
        }

    return await run_with_account_failover(
        "image",
        _run_attempt,
        log_context={
            "action_type": "image",
            "action_label": "Tạo Ảnh",
            "summary": data.prompt.strip()[:180],
            "project_name": data.project_name or "",
        },
    )


class VoicePreviewModel(BaseModel):
    voice_name: str
    gender: Optional[str] = None


def _voice_slug(voice_name: str) -> str:
    clean = voice_name.split("—")[0].split("(")[0].strip().lower()
    return re.sub(r"[^a-z0-9]+", "_", clean).strip("_") or "voice"


def _extract_audio_ref_from_events(events: list[Any]) -> Optional[VideoRef]:
    def walk(node: Any) -> Optional[VideoRef]:
        if isinstance(node, dict):
            audio_obj = node.get("audio")
            if isinstance(audio_obj, dict):
                path = audio_obj.get("path")
                variants = audio_obj.get("variants")
                url = (variants.get("original") if isinstance(variants, dict) else None) or audio_obj.get("url")
                mime = audio_obj.get("mime") or audio_obj.get("mime_type") or "audio/mpeg"
                if path or url:
                    return VideoRef(path=path, url=url, mime_type=mime)
            mime = str(node.get("mime") or node.get("mime_type") or "").lower()
            path = node.get("path")
            variants = node.get("variants")
            url = (variants.get("original") if isinstance(variants, dict) else None) or node.get("url")
            if mime.startswith("audio/") and (path or url):
                return VideoRef(path=path, url=url, mime_type=mime)
            for v in node.values():
                found = walk(v)
                if found:
                    return found
        elif isinstance(node, list):
            for item in node:
                found = walk(item)
                if found:
                    return found
        return None

    for ev in reversed(events):
        found = walk(ev)
        if found:
            return found
    return None


@app.get("/api/voices/cached")
async def list_cached_voices():
    cached = []
    details = {}
    if VOICE_PREVIEWS_DIR.exists():
        for f in sorted(VOICE_PREVIEWS_DIR.glob("*.mp3")):
            sz = f.stat().st_size
            if sz > 1000:
                cached.append(f.stem)
                details[f.stem] = {
                    "size_bytes": sz,
                    "filename": f.name,
                    "audio_url": f"/api/voices/preview/{f.name}",
                }
    return {"status": "success", "cached": cached, "details": details}


@app.delete("/api/voices/preview/{voice_slug}")
async def delete_cached_voice_preview(voice_slug: str):
    safe_slug = re.sub(r"[^a-z0-9_]+", "", voice_slug.lower())
    target = VOICE_PREVIEWS_DIR / f"{safe_slug}.mp3"
    if target.exists():
        target.unlink()
    return {"status": "success", "slug": safe_slug}


@app.get("/api/voices/preview/{voice_slug}.mp3")
async def get_cached_voice_preview(voice_slug: str):
    safe_slug = re.sub(r"[^a-z0-9_]+", "", voice_slug.lower())
    target = VOICE_PREVIEWS_DIR / f"{safe_slug}.mp3"
    if not target.exists() or target.stat().st_size <= 0:
        raise HTTPException(status_code=404, detail="Chưa có bản nghe thử đã lưu cho giọng này.")
    return FileResponse(target, media_type="audio/mpeg")


@app.post("/api/voices/preview")
async def preview_voice(data: VoicePreviewModel):
    raw_name = (data.voice_name or "").strip()
    clean_name = raw_name.split("—")[0].split("(")[0].strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Vui lòng chọn giọng đọc hợp lệ.")

    slug = _voice_slug(clean_name)
    target_file = VOICE_PREVIEWS_DIR / f"{slug}.mp3"
    audio_url = f"/api/voices/preview/{slug}.mp3"

    if target_file.exists() and target_file.stat().st_size > 1000:
        return {
            "status": "success",
            "cached": True,
            "voice_name": clean_name,
            "slug": slug,
            "audio_url": audio_url,
        }

    preview_sentence = "Chào mừng bạn đến với trình tạo video của Phan Đức Hải, chúc bạn ngày mới tốt lành"
    prompt = f'Tạo 1 câu tiếng việt giọng {clean_name}: "{preview_sentence}"'

    async def _run_preview(client: MuseClient, _acc_id: str):
        target_session_id = await ensure_feature_session(client, "chat")
        baseline_ids: set[str] = set()
        try:
            before_hist = await client.history(session_id=target_session_id, limit=60)
            for ev in (before_hist.get("result") or {}).get("chat_events") or []:
                if isinstance(ev, dict):
                    for k in ("message_id", "event_id", "id"):
                        if ev.get(k):
                            baseline_ids.add(str(ev[k]))
        except Exception:
            pass

        events = await client.chat_stream(
            prompt=prompt,
            session_id=target_session_id,
            stream_timeout=8.0,
        )
        sid = target_session_id
        extracted_ids = extract_session_ids(events)
        if extracted_ids:
            sid = extracted_ids[-1]

        audio_ref = _extract_audio_ref_from_events(events)
        deadline = time.monotonic() + 28.0
        while not audio_ref and time.monotonic() < deadline:
            await asyncio.sleep(2.0)
            try:
                hist = await client.history(session_id=sid, limit=80)
                ce = (hist.get("result") or {}).get("chat_events") or []
                new_evs = [
                    ev for ev in ce
                    if isinstance(ev, dict)
                    and not any(str(ev.get(k)) in baseline_ids for k in ("message_id", "event_id", "id") if ev.get(k))
                ]
                audio_ref = _extract_audio_ref_from_events(new_evs)
            except Exception:
                pass

        if not audio_ref:
            raise RuntimeError(f"Muse chưa trả về file âm thanh cho giọng {clean_name}.")

        await client.download_video(audio_ref, target_file)
        if not target_file.exists() or target_file.stat().st_size < 500:
            raise RuntimeError("Không tải được file âm thanh nghe thử.")

        return {
            "status": "success",
            "cached": False,
            "voice_name": clean_name,
            "slug": slug,
            "audio_url": audio_url,
        }

    return await run_with_account_failover(
        "chat",
        _run_preview,
        log_context={
            "action_type": "chat",
            "action_label": "Nghe thử giọng đọc",
            "summary": f"Nghe thử giọng {clean_name}",
        },
    )


@app.post("/api/chat")
async def chat_interaction(data: ChatModel):
    if not data.prompt.strip():
        raise HTTPException(status_code=400, detail="Nội dung chat không được để trống.")

    async def _run_attempt(client: MuseClient, _acc_id: str):
        images = []
        for p in data.image_paths:
            r = resolve_media_path(p)
            if r and r not in images:
                images.append(r)

        target_session_id = data.session_id or await ensure_feature_session(client, "chat")
        baseline_ids: set[str] = set()
        baseline_len = 0
        try:
            before_hist = await client.history(session_id=target_session_id, limit=50)
            before_events = (before_hist.get("result") or {}).get("chat_events") or []
            baseline_len = len(before_events)
            for ev in before_events:
                if isinstance(ev, dict):
                    for id_key in ("message_id", "event_id", "id"):
                        if ev.get(id_key):
                            baseline_ids.add(str(ev[id_key]))
        except Exception:
            pass

        events = await client.chat_stream(
            prompt=data.prompt,
            images=images,
            session_id=target_session_id,
            stream_timeout=15.0,
        )

        session_id = target_session_id
        extracted_ids = extract_session_ids(events)
        if extracted_ids:
            session_id = extracted_ids[-1]

        reply_text = ""
        reply_seen_at: Optional[float] = None
        media_refs: list[dict] = []
        seen_media_ids: set[str] = set()
        deadline = time.monotonic() + 90.0

        while time.monotonic() < deadline:
            hist = await client.history(session_id=session_id, limit=50)
            chat_events = (hist.get("result") or {}).get("chat_events") or []
            new_events = []
            for idx, ev in enumerate(chat_events):
                if not isinstance(ev, dict):
                    continue
                ev_keys = [str(ev.get(k)) for k in ("message_id", "event_id", "id") if ev.get(k)]
                if ev_keys and any(k in baseline_ids for k in ev_keys):
                    continue
                if not ev_keys and idx < baseline_len:
                    continue
                new_events.append(ev)

            # Restrict strictly to events after the newly posted user message if present
            last_user_idx = -1
            for i, ev in enumerate(new_events):
                if ev.get("event_name") == "message.user":
                    last_user_idx = i
            if last_user_idx >= 0:
                new_events = new_events[last_user_idx + 1:]

            for ev in new_events:
                ev_name = ev.get("event_name")
                if ev_name == "message.assistant":
                    text = ev.get("display_text") or (ev.get("payload") or {}).get("content") or ""
                    if text.strip() and ev.get("display_text_ready", True):
                        if not reply_text:
                            reply_text = text.strip()
                            reply_seen_at = time.monotonic()
                        elif len(text.strip()) > len(reply_text):
                            reply_text = text.strip()
                if ev_name in ("message.assistant", "delta.presentation"):
                    for ref in extract_all_media_refs(ev):
                        ident = ref.get("identity") or ref.get("path") or ref.get("url") or ""
                        if ident and ident not in seen_media_ids:
                            seen_media_ids.add(ident)
                            media_refs.append(ref)

            if reply_text:
                # If media already arrived, or enough grace time passed for delta.presentation, finish
                if media_refs:
                    break
                elapsed_after_reply = time.monotonic() - (reply_seen_at or time.monotonic())
                mentions_media = any(k in reply_text.lower() for k in ("ảnh", "hình", "video", "clip", "chibi", "mẫu", "avatar", "avata"))
                grace = 15.0 if mentions_media else 2.5
                if elapsed_after_reply >= grace:
                    break
            await asyncio.sleep(1.5)

        if not reply_text:
            reply_text = "23zô AI đã nhận yêu cầu và đang xử lý!"

        chat_dir = get_output_subdir("chat")
        downloaded_images: list[str] = []
        downloaded_videos: list[str] = []
        for idx, ref in enumerate(media_refs):
            ident = ref.get("identity") or ref.get("path") or ref.get("url") or f"{time.time()}_{idx}"
            h = hashlib.md5(ident.encode("utf-8")).hexdigest()[:12]
            is_vid = ref.get("type") == "video"
            ext = ".mp4" if is_vid else ".png"
            dest = chat_dir / f"chat_{h}{ext}"
            if not dest.exists() or dest.stat().st_size == 0:
                await download_media_ref(client, ref, dest)
            if dest.exists() and dest.stat().st_size > 0:
                u = _to_outputs_url(dest)
                if is_vid:
                    downloaded_videos.append(u)
                else:
                    downloaded_images.append(u)

        return {
            "status": "success",
            "session_id": session_id,
            "reply": reply_text,
            "images": downloaded_images,
            "videos": downloaded_videos,
            "events": len(events),
        }

    return await run_with_account_failover(
        "chat",
        _run_attempt,
        log_context={
            "action_type": "chat",
            "action_label": "Chat AI",
            "summary": data.prompt.strip()[:180],
        },
    )


@app.get("/api/chat/history")
async def get_chat_history(limit: int = 60):
    if not is_authenticated():
        return {"status": "ok", "messages": [], "session_id": None}
    client = await get_or_create_client()
    try:
        sid = await find_existing_feature_session(client, "chat")
        if not sid:
            return {"status": "success", "session_id": None, "messages": []}
        hist = await client.history(session_id=sid, limit=limit)
        chat_events = (hist.get("result") or {}).get("chat_events") or []

        chat_dir = get_output_subdir("chat")

        async def _cache_refs(ev_obj: dict) -> tuple[list[str], list[str]]:
            imgs: list[str] = []
            vids: list[str] = []
            for idx, ref in enumerate(extract_all_media_refs(ev_obj)):
                ident = ref.get("identity") or ref.get("path") or ref.get("url") or f"h_{idx}"
                h = hashlib.md5(ident.encode("utf-8")).hexdigest()[:12]
                is_vid = ref.get("type") == "video"
                ext = ".mp4" if is_vid else ".png"
                dest = chat_dir / f"chat_{h}{ext}"
                if not dest.exists() or dest.stat().st_size == 0:
                    try:
                        await download_media_ref(client, ref, dest)
                    except Exception:
                        pass
                if dest.exists() and dest.stat().st_size > 0:
                    u = _to_outputs_url(dest)
                    if is_vid and u not in vids:
                        vids.append(u)
                    elif not is_vid and u not in imgs:
                        imgs.append(u)
            return imgs, vids

        messages: list[dict] = []
        skip_next_ready = False
        for ev in chat_events:
            if not isinstance(ev, dict):
                continue
            ev_name = ev.get("event_name")
            raw_text = (ev.get("display_text") or (ev.get("payload") or {}).get("content") or "").strip()

            if ev_name == "message.user":
                if raw_text.startswith("Khởi tạo luồng làm việc 23zôAI Chat"):
                    skip_next_ready = True
                    continue
                clean_text = re.sub(r"\[image:[^\]]+\]\s*", "", raw_text).strip()
                imgs, vids = await _cache_refs(ev)
                messages.append({"role": "user", "text": clean_text, "images": imgs, "videos": vids})
            elif ev_name == "message.assistant":
                if skip_next_ready and raw_text == "Sẵn sàng.":
                    skip_next_ready = False
                    continue
                skip_next_ready = False
                imgs, vids = await _cache_refs(ev)
                if raw_text or imgs or vids:
                    messages.append({"role": "assistant", "text": raw_text, "images": imgs, "videos": vids})
            elif ev_name == "delta.presentation":
                imgs, vids = await _cache_refs(ev)
                if (imgs or vids) and messages and messages[-1]["role"] == "assistant":
                    for u in imgs:
                        if u not in messages[-1]["images"]:
                            messages[-1]["images"].append(u)
                    for u in vids:
                        if u not in messages[-1]["videos"]:
                            messages[-1]["videos"].append(u)

        return {"status": "success", "session_id": sid, "messages": messages}
    except Exception as exc:
        logger.warning(f"[ChatHistory] error: {exc}")
        return {"status": "error", "messages": [], "detail": str(exc)}


MOVIE_CHARACTER_COLORS = [
    "#ef4444",  # Crimson Red
    "#3b82f6",  # Electric Blue
    "#10b981",  # Emerald Green
    "#f59e0b",  # Amber Gold
    "#8b5cf6",  # Purple
    "#ec4899",  # Pink
    "#06b6d4",  # Cyan
    "#f97316",  # Orange
    "#14b8a6",  # Teal
    "#a855f7",  # Violet
]


def _split_long_dialogue_into_chunks(dialogue: str, max_words: int = 24) -> list[str]:
    """Split a long dialogue (> max_words) into <= max_words chunks while preserving the speaker/narrator label."""
    raw = (dialogue or "").strip()
    if not raw:
        return []
    m_prefix = re.match(r'^([^:\n]{1,40}\s*:\s*)(.+)$', raw, flags=re.DOTALL)
    prefix = m_prefix.group(1) if m_prefix else ""
    body = (m_prefix.group(2) if m_prefix else raw).strip().strip('"').strip("'").strip()
    words = body.split()
    if len(words) <= max_words:
        return [raw]

    parts = [p.strip() for p in re.split(r'(?<=[.!?;,])\s+', body) if p.strip()]
    chunks: list[str] = []
    cur: list[str] = []
    cur_words = 0

    for part in parts:
        p_words = part.split()
        if len(p_words) > max_words:
            if cur:
                chunks.append(" ".join(cur))
                cur = []
                cur_words = 0
            for i in range(0, len(p_words), max_words):
                chunks.append(" ".join(p_words[i:i + max_words]))
        elif cur_words + len(p_words) > max_words and cur:
            chunks.append(" ".join(cur))
            cur = [part]
            cur_words = len(p_words)
        else:
            cur.append(part)
            cur_words += len(p_words)

    if cur:
        chunks.append(" ".join(cur))

    return [f'{prefix}"{c}"' if prefix else c for c in chunks]


def _format_movie_result(parsed: dict, style_preset: str = "Điện ảnh HD Hollywood", enable_narration: bool = False) -> dict:
    characters = parsed.get("characters") or []
    if not isinstance(characters, list):
        characters = []
    formatted_chars = []
    for idx, char in enumerate(characters):
        if not isinstance(char, dict):
            continue
        c_id = char.get("id") or f"char_{idx+1}"
        c_name = char.get("name") or f"Nhân vật #{idx+1}"
        c_desc = char.get("description") or f"Nhân vật {c_name} chuẩn phong cách {style_preset} sắc nét 4K."
        c_color = char.get("color") or MOVIE_CHARACTER_COLORS[idx % len(MOVIE_CHARACTER_COLORS)]
        c_voice = (char.get("voice_prompt") or "").strip() or (
            f"Giọng nói đặc trưng phù hợp với {c_name} ({c_desc[:70]}), giữ nguyên âm sắc, cao độ, độ tuổi và nhịp nói đồng nhất qua mọi phân cảnh."
        )
        c_images = char.get("images") if isinstance(char.get("images"), list) else []
        formatted_chars.append({
            "id": c_id,
            "name": c_name,
            "description": c_desc,
            "voice_prompt": c_voice,
            "color": c_color,
            "images": c_images
        })

    scenes = parsed.get("scenes") or []
    if not isinstance(scenes, list):
        scenes = []
    formatted_scenes = []
    for idx, sc in enumerate(scenes):
        if not isinstance(sc, dict):
            continue
        dur_raw = sc.get("duration", 8)
        try:
            dur = int(dur_raw)
            if dur < 5:
                dur = 5
            elif dur > 10:
                dur = 10
        except (ValueError, TypeError):
            dur = 8

        diag = (sc.get("dialogue") or "").strip()
        diag_chunks = _split_long_dialogue_into_chunks(diag, max_words=24) if diag else [""]
        base_prompt = clean_narration_prefixes_in_prompt(
            (sc.get("prompt") or f"Cinematic HD Hollywood, {style_preset}, Scene {idx+1}: {sc.get('situation', '')}. photorealistic lighting, cinematic camera motion").strip()
        )
        # Strip any embedded spoken/voiceover text if we are splitting into multiple chunks so each chunk gets its own exact audio
        if len(diag_chunks) > 1:
            base_prompt = re.sub(r'(?i)(?:off-screen\s+(?:narrator\s+)?voiceover(?:\s+narration)?|spoken\s+(?:character\s+)?dialogue)[^.]*\.?', '', base_prompt).strip()

        for chunk_idx, chunk_diag in enumerate(diag_chunks):
            scene_num = len(formatted_scenes) + 1
            cinematic_prompt = base_prompt
            is_narr = is_narration_dialogue(chunk_diag) or is_narration_dialogue(cinematic_prompt)

            if is_narr:
                cinematic_prompt = re.sub(r'(?i)spoken dialogue[^.]*\.?', '', cinematic_prompt).strip()
                cinematic_prompt = re.sub(r'(?i)with (clear |natural )?synchronized lip movements?[^.]*\.?', '', cinematic_prompt).strip()
                cinematic_prompt = re.sub(r'(?i)lip-?sync[^.]*\.?', '', cinematic_prompt).strip()

                if enable_narration:
                    if "off-screen" not in cinematic_prompt.lower() and "narrator" not in cinematic_prompt.lower():
                        _, narr_spoken = extract_speaker_and_spoken_text(chunk_diag)
                        narr_text = narr_spoken if narr_spoken else "Thuyết minh dẫn chuyện"
                        cinematic_prompt += (
                            f' Off-screen voiceover narration (speak ONLY these exact words, do NOT say "Người dẫn chuyện"): "{narr_text}". '
                            f'Critical acting constraint: The narration is off-screen. On-screen characters DO NOT SPEAK, DO NOT MOVE LIPS, mouths remain naturally closed with zero lip-sync, characters perform silent expressive acting only.'
                        )
                else:
                    cinematic_prompt = re.sub(r'(?i)off-screen\s+(?:narrator\s+)?voiceover(?:\s+narration)?[^.]*\.?', '', cinematic_prompt).strip()
                    chunk_diag = ""
            else:
                if chunk_diag and "spoken dialogue" not in cinematic_prompt.lower() and "dialogue:" not in cinematic_prompt.lower():
                    _, spoken_line = extract_speaker_and_spoken_text(chunk_diag)
                    cinematic_prompt += f' Spoken character dialogue: "{spoken_line or chunk_diag}" with natural synchronized lip movement and clear audible voice.'

            part_suffix = f" (Phần {chunk_idx + 1}/{len(diag_chunks)})" if len(diag_chunks) > 1 else ""
            formatted_scenes.append({
                "scene_index": scene_num,
                "situation": f"{sc.get('situation') or f'Diễn biến phân cảnh {scene_num}'}{part_suffix}",
                "dialogue": chunk_diag,
                "duration": min(10, max(5, dur)),
                "characters_involved": sc.get("characters_involved") if isinstance(sc.get("characters_involved"), list) else [],
                "prompt": cinematic_prompt,
                "status": "idle",
                "video_url": None
            })

    return {
        "title": parsed.get("title") or "Phim Điện Ảnh 23zô AI",
        "logline": parsed.get("logline") or "",
        "characters": formatted_chars,
        "scenes": formatted_scenes
    }


def _fallback_movie_breakdown(script: str, style_preset: str = "Điện ảnh HD Hollywood", target_scenes: int | str = "auto") -> dict:
    script_clean = script.strip()
    lower = script_clean.lower()

    # Special handling for well-known story: Cô Bé Bán Diêm
    if "cô bé bán diêm" in lower or "bán diêm" in lower:
        return _format_movie_result({
            "title": "Cô Bé Bán Diêm",
            "logline": "Trong đêm giao thừa tuyết rơi lạnh giá, một cô bé nghèo bán diêm thắp từng que diêm nhỏ để sưởi ấm, và trong ánh lửa mong manh ấy, em nhìn thấy bà ngoại yêu dấu đến đón em về thiên đường.",
            "characters": [
                {
                    "id": "char_1",
                    "name": "Cô Bé Bán Diêm",
                    "description": "Bé gái khoảng 9 tuổi, dáng người nhỏ gầy, tóc vàng hoe dài rối phủ tuyết, khuôn mặt xanh xao vì lạnh với đôi má ửng hồng, đôi mắt xanh to buồn bã nhưng trong sáng. Mặc áo khoác cũ rách màu nâu sẫm quá khổ, váy len xám, khăn choàng mỏng, chân trần tím tái vì lạnh, tay ôm một chiếc giỏ tre đựng những bao diêm, một chiếc dép lê cũ còn sót lại.",
                    "color": "#ef4444",
                    "images": [
                        {"id": "img_cobe_1", "name": "Ảnh 1: Cận Cảnh Mặt", "url": "/static/characters/cobe_1_closeup.png", "local_path": "static/characters/cobe_1_closeup.png"},
                        {"id": "img_cobe_2", "name": "Ảnh 2: Bán Thân 3/4", "url": "/static/characters/cobe_2_halfbody.png", "local_path": "static/characters/cobe_2_halfbody.png"},
                        {"id": "img_cobe_3", "name": "Ảnh 3: Toàn Thân Đứng", "url": "/static/characters/cobe_3_fullbody.png", "local_path": "static/characters/cobe_3_fullbody.png"}
                    ]
                },
                {
                    "id": "char_2",
                    "name": "Bà Ngoại",
                    "description": "Phụ nữ khoảng 70 tuổi, dáng người cao gầy, tóc bạc trắng dài buông xõa, khuôn mặt hiền hậu phúc hậu với nụ cười ấm áp, đôi mắt nâu dịu dàng. Mặc áo choàng dài màu trắng ngà phát sáng nhẹ, khăn choàng ren trắng, trông như một thiên thần, xuất hiện trong ánh sáng vàng ấm của que diêm.",
                    "color": "#f59e0b",
                    "images": [
                        {"id": "img_bangoai_1", "name": "Ảnh 1: Cận Cảnh Mặt", "url": "/static/characters/bangoai_1_closeup.png", "local_path": "static/characters/bangoai_1_closeup.png"},
                        {"id": "img_bangoai_2", "name": "Ảnh 2: Bán Thân 3/4", "url": "/static/characters/bangoai_2_halfbody.png", "local_path": "static/characters/bangoai_2_halfbody.png"},
                        {"id": "img_bangoai_3", "name": "Ảnh 3: Toàn Thân Đứng", "url": "/static/characters/bangoai_3_fullbody.png", "local_path": "static/characters/bangoai_3_fullbody.png"}
                    ]
                },
                {
                    "id": "char_3",
                    "name": "Người Qua Đường",
                    "description": "Người lớn đi lại trên phố trong đêm giao thừa, khoảng 30-50 tuổi, mặc áo khoác dạ dày màu tối, khăn quàng cổ, mũ lông, găng tay da, vội vã bước đi, khuôn mặt thờ ơ hoặc thương hại thoáng qua, không dừng lại mua diêm.",
                    "color": "#64748b",
                    "images": []
                }
            ],
            "scenes": [
                {
                    "scene_index": 1,
                    "situation": "Đêm giao thừa, tuyết rơi dày trên phố cổ châu Âu, cô bé bán diêm chân trần run rẩy ôm giỏ diêm đi giữa dòng người vội vã về nhà đón năm mới, cố cất tiếng mời mọi người mua diêm.",
                    "dialogue": "Cô Bé Bán Diêm: \"Ai mua diêm không ạ? Diêm đây... chỉ một xu thôi ạ...\"",
                    "duration": 10,
                    "characters_involved": ["Cô Bé Bán Diêm", "Người Qua Đường"],
                    "prompt": "Cinematic 4K Hollywood film, wide shot of a snowy European old town street on New Year's Eve at dusk. A 9-year-old little girl with long messy blonde hair covered in snow, wearing an oversized torn dark brown coat and grey wool dress, barefoot with purple cold feet, hugs a wicker basket of matches and speaks with trembling lips. Spoken character dialogue: \"Ai mua diêm không ạ? Diêm đây... chỉ một xu thôi ạ...\" with natural synchronized lip-sync and clear trembling voice. Warm shop lights, photorealistic, 4K Ultra HD."
                },
                {
                    "scene_index": 2,
                    "situation": "Không bán được que diêm nào, cô bé co ro ngồi nép vào góc tường giữa hai ngôi nhà trong gió tuyết rít từng cơn, run rẩy quẹt que diêm đầu tiên để sưởi ấm đôi bàn tay tê cóng.",
                    "dialogue": "Dẫn chuyện: \"Đêm giao thừa giá rét, không bán được que diêm nào, em co ro nép vào góc tường lạnh buốt và quẹt que diêm đầu tiên để sưởi ấm đôi bàn tay tê cóng.\"",
                    "duration": 10,
                    "characters_involved": ["Cô Bé Bán Diêm"],
                    "prompt": "Cinematic 4K Hollywood film, intimate close-up and medium shot of a 9-year-old girl with blonde hair in snow, wearing a torn dark brown coat, crouching in a snowy corner between two brick houses at night. She strikes a match with trembling hands, the golden flame illuminating her pale hopeful face. Off-screen narrator voiceover: \"Đêm giao thừa giá rét, không bán được que diêm nào, em co ro nép vào góc tường lạnh buốt và quẹt que diêm đầu tiên để sưởi ấm đôi bàn tay tê cóng.\" Critical acting constraint: The narrator is off-screen. Characters on screen DO NOT SPEAK, DO NOT MOVE LIPS, mouths remain naturally closed with zero lip-sync, shivering silent acting, 4K Ultra HD."
                },
                {
                    "scene_index": 3,
                    "situation": "Trong ánh sáng ấm áp lung linh của ngọn lửa diêm, một lò sưởi ấm áp với ngọn lửa hồng rực rỡ và bàn tiệc thịnh soạn hiện ra kỳ diệu ngay trước mắt cô bé.",
                    "dialogue": "Dẫn chuyện: \"Trong ánh lửa que diêm bập bùng, một chiếc lò sưởi bằng đồng sáng loáng với ngọn lửa ấm áp và bàn tiệc thịnh soạn hiện ra kỳ diệu trước mắt em.\"",
                    "duration": 9,
                    "characters_involved": ["Cô Bé Bán Diêm"],
                    "prompt": "Cinematic 4K Hollywood film, magical medium shot in a snowy street corner. A 9-year-old girl gazes in pure wonder and joy at a glowing vision of a crackling warm fireplace and a delicious roast goose feast floating in warm golden light. Off-screen narrator voiceover: \"Trong ánh lửa que diêm bập bùng, một chiếc lò sưởi bằng đồng sáng loáng với ngọn lửa ấm áp và bàn tiệc thịnh soạn hiện ra kỳ diệu trước mắt em.\" Critical acting constraint: The narrator is off-screen. Characters on screen DO NOT SPEAK, DO NOT MOVE LIPS, mouths remain naturally closed with zero lip-sync, silent emotional acting, warm magical light against dark snow, 4K Ultra HD."
                },
                {
                    "scene_index": 4,
                    "situation": "Cô bé vội quẹt thêm nhiều que diêm, và trong ánh lửa rực rỡ nhất, hình ảnh bà ngoại hiền hậu hiện ra mỉm cười dang rộng vòng tay đón em, cô bé khẩn thiết gọi bà.",
                    "dialogue": "Cô Bé Bán Diêm: \"Bà ơi! Cho cháu đi với bà! Cháu biết que diêm tắt thì bà cũng biến mất như lò sưởi kia... Bà ở lại với cháu nhé!\"",
                    "duration": 10,
                    "characters_involved": ["Cô Bé Bán Diêm", "Bà Ngoại"],
                    "prompt": "Cinematic 4K Hollywood film, emotional medium shot in snowy corner. A 9-year-old girl with blonde hair kneels in snow, looking up with tears of joy at a kind 70-year-old grandmother with glowing silver hair in an ivory gown opening warm arms. The girl speaks with heartfelt longing. Spoken character dialogue: \"Bà ơi! Cho cháu đi với bà! Cháu biết que diêm tắt thì bà cũng biến mất như lò sưởi kia... Bà ở lại với cháu nhé!\" with natural synchronized lip-sync and clear emotional voice. Grandmother listens with kind smile and mouth closed. 4K Ultra HD."
                },
                {
                    "scene_index": 5,
                    "situation": "Bà ngoại dịu dàng cúi xuống, ôm chầm lấy cô bé trong vòng tay ấm áp và cất giọng yêu thương vỗ về.",
                    "dialogue": "Bà Ngoại: \"Đừng sợ cháu ngoan, bà đến đón cháu đây, chúng ta sẽ về nơi không còn đói rét và đau buồn nữa.\"",
                    "duration": 8,
                    "characters_involved": ["Cô Bé Bán Diêm", "Bà Ngoại"],
                    "prompt": "Cinematic 4K Hollywood film, warm radiant medium close-up of the 70-year-old grandmother in glowing ivory gown gently embracing the little girl in the snow. The grandmother speaks softly with deep maternal love. Spoken character dialogue: \"Đừng sợ cháu ngoan, bà đến đón cháu đây, chúng ta sẽ về nơi không còn đói rét và đau buồn nữa.\" with natural synchronized lip-sync and clear gentle voice. The little girl smiles peacefully with mouth closed. Golden celestial light, 4K Ultra HD."
                },
                {
                    "scene_index": 6,
                    "situation": "Sáng mùng một năm mới, tuyết ngừng rơi, người qua đường phát hiện cô bé ngồi bình yên bên góc tường, môi vẫn hé nụ cười tươi tắn — linh hồn em và bà ngoại đã cùng bay về thiên đường ngập tràn ánh sáng.",
                    "dialogue": "Dẫn chuyện: \"Sáng hôm sau, người ta thấy em ngồi mỉm cười thanh thản giữa tuyết trắng — em và bà ngoại đã nắm tay nhau bay về thiên đường hạnh phúc mãi mãi.\"",
                    "duration": 9,
                    "characters_involved": ["Cô Bé Bán Diêm", "Bà Ngoại", "Người Qua Đường"],
                    "prompt": "Cinematic 4K Hollywood film, poignant wide and crane-up shot on snowy European street at sunrise. A little girl sits peacefully smiling against a brick wall holding burnt matchsticks, while a radiant vision of grandmother and girl ascending together into golden heavenly clouds. Off-screen narrator voiceover: \"Sáng hôm sau, người ta thấy em ngồi mỉm cười thanh thản giữa tuyết trắng — em và bà ngoại đã nắm tay nhau bay về thiên đường hạnh phúc mãi mãi.\" Critical acting constraint: The narrator is off-screen. Characters on screen DO NOT SPEAK, DO NOT MOVE LIPS, mouths naturally closed with zero lip-sync, silent peaceful emotional acting, slow crane-up, 4K Ultra HD."
                }
            ]
        }, style_preset)

    # Special handling for well-known story: Có Công Mài Sắt Có Ngày Nên Kim
    if "mài sắt" in lower or "nên kim" in lower:
        return _format_movie_result({
            "title": "Có Công Mài Sắt, Có Ngày Nên Kim",
            "logline": "Một cậu bé ham chơi lười học gặp bà cụ đang mài thỏi sắt lớn thành kim khâu, và từ bài học kiên trì ấy, cậu quyết tâm thay đổi để trở thành người chăm học.",
            "characters": [
                {
                    "id": "char_1",
                    "name": "Cậu Bé",
                    "description": "Bé trai khoảng 10 tuổi, dáng người nhỏ gầy, tóc đen ngắn rối, gương mặt thông minh nhưng có nét lười biếng, thiếu kiên nhẫn, đôi mắt đen to. Mặc áo vải thô màu nâu nhạt, quần vải tối màu, đi dép rơm, tay ôm một cuốn sách cũ.",
                    "color": "#ef4444",
                    "images": [
                        {"id": "img_caube_1", "name": "Ảnh 1: Cận Cảnh Mặt", "url": "/static/characters/caube_1_closeup.png", "local_path": "static/characters/caube_1_closeup.png"},
                        {"id": "img_caube_2", "name": "Ảnh 2: Bán Thân 3/4", "url": "/static/characters/caube_2_halfbody.png", "local_path": "static/characters/caube_2_halfbody.png"},
                        {"id": "img_caube_3", "name": "Ảnh 3: Toàn Thân Đứng", "url": "/static/characters/caube_3_fullbody.png", "local_path": "static/characters/caube_3_fullbody.png"}
                    ]
                },
                {
                    "id": "char_2",
                    "name": "Bà Cụ",
                    "description": "Phụ nữ khoảng 75 tuổi, dáng người nhỏ gầy, lưng hơi còng, tóc bạc phơ dài búi gọn sau gáy, khuôn mặt phúc hậu nhiều nếp nhăn, đôi mắt hiền từ đầy sự từng trải. Mặc áo dài nâu sẫm, khăn choàng xám, váy dài màu xanh rêu, đi dép vải, tay cầm một thỏi sắt lớn.",
                    "color": "#f59e0b",
                    "images": [
                        {"id": "img_bacu_1", "name": "Ảnh 1: Cận Cảnh Mặt", "url": "/static/characters/bacu_1_closeup.png", "local_path": "static/characters/bacu_1_closeup.png"},
                        {"id": "img_bacu_2", "name": "Ảnh 2: Bán Thân 3/4", "url": "/static/characters/bacu_2_halfbody.png", "local_path": "static/characters/bacu_2_halfbody.png"},
                        {"id": "img_bacu_3", "name": "Ảnh 3: Toàn Thân Đứng", "url": "/static/characters/bacu_3_fullbody.png", "local_path": "static/characters/bacu_3_fullbody.png"}
                    ]
                }
            ],
            "scenes": [
                {
                    "scene_index": 1,
                    "situation": "Buổi sáng sớm trong góc học tập của ngôi nhà tranh ở làng quê xưa, cậu bé ngồi bên bàn gỗ chống cằm đọc sách với vẻ mặt chán ngán, ngáp dài ngáp ngắn vì lười học.",
                    "dialogue": "Dẫn chuyện: \"Ngày xửa ngày xưa, có một cậu bé rất ham chơi và lười học bài.\"",
                    "duration": 7,
                    "characters_involved": ["Cậu Bé"],
                    "prompt": "Cinematic 4K Hollywood film, intimate medium shot inside an old thatched hut in ancient Vietnam at early morning. A 10-year-old boy with short messy black hair, wearing a rough light brown cloth shirt, sits chin-in-hand at a small wooden desk, yawning and sighing lazily beside an open ancient book. Soft golden morning light through bamboo walls. Off-screen narrator voiceover: \"Ngày xửa ngày xưa, có một cậu bé rất ham chơi và lười học bài.\" Critical acting constraint: The narrator is off-screen. Characters on screen DO NOT SPEAK, DO NOT MOVE LIPS, mouths remain naturally closed with zero lip-sync, bored silent acting, 4K Ultra HD."
                },
                {
                    "scene_index": 2,
                    "situation": "Cậu bé bực dọc gấp mạnh cuốn sách lại, lắc đầu chán nản và cất tiếng than thở rồi bỏ học đi chơi.",
                    "dialogue": "Cậu Bé: \"Chữ nghĩa gì mà khó nhớ thế này, chán quá đi mất!\"",
                    "duration": 6,
                    "characters_involved": ["Cậu Bé"],
                    "prompt": "Cinematic 4K Hollywood film, medium shot of a 10-year-old boy in rough light brown cloth shirt at a wooden desk in ancient thatched room. He frowns, slams the book shut, pushes his chair back and speaks with frustration. Spoken character dialogue: \"Chữ nghĩa gì mà khó nhớ thế này, chán quá đi mất!\" with natural synchronized lip-sync and clear boy voice. Photorealistic, warm cinematic lighting, 4K Ultra HD."
                },
                {
                    "scene_index": 3,
                    "situation": "Trên đường làng ven bờ suối róc rách, trời nắng nhẹ, cậu bé đi chơi về thì tò mò dừng bước khi thấy một bà cụ tóc bạc đang cặm cụi mài một thỏi sắt lớn vào tảng đá ven bờ suối.",
                    "dialogue": "Dẫn chuyện: \"Một hôm đi chơi qua bờ suối, cậu thấy một bà cụ đang miệt mài mài một thỏi sắt lớn vào tảng đá.\"",
                    "duration": 8,
                    "characters_involved": ["Cậu Bé", "Bà Cụ"],
                    "prompt": "Cinematic 4K Hollywood film, wide and medium tracking shot of a village road beside a clear stream in ancient Vietnam under gentle sunlight. A 10-year-old boy stops curiously and tilts his head, watching a 75-year-old woman with silver hair bun in dark brown robe sitting diligently grinding a big iron bar on a stone by the water. Off-screen narrator voiceover: \"Một hôm đi chơi qua bờ suối, cậu thấy một bà cụ đang miệt mài mài một thỏi sắt lớn vào tảng đá.\" Critical acting constraint: The narrator is off-screen. Characters on screen DO NOT SPEAK, DO NOT MOVE LIPS, mouths naturally closed with zero lip movement, boy looks curious, grandmother grinds iron diligently, 4K Ultra HD."
                },
                {
                    "scene_index": 4,
                    "situation": "Cậu bé tiến lại gần tảng đá ven suối, chắp tay cúi đầu chào lễ phép rồi cất tiếng hỏi bà cụ với ánh mắt ngạc nhiên.",
                    "dialogue": "Cậu Bé: \"Bà ơi, bà đang làm gì thế ạ? Thỏi sắt to thế này làm sao mà mài thành kim được ạ?\"",
                    "duration": 7,
                    "characters_involved": ["Cậu Bé", "Bà Cụ"],
                    "prompt": "Cinematic 4K Hollywood film, intimate medium shot beside a large rock by the stream under sunlight. A 10-year-old boy in rough light brown shirt clasps his hands, bows respectfully and speaks with wide, curious eyes. Spoken character dialogue: \"Bà ơi, bà đang làm gì thế ạ? Thỏi sắt to thế này làm sao mà mài thành kim được ạ?\" with natural synchronized lip-sync and clear boy voice. The old woman listens with gentle smile and closed mouth. 4K Ultra HD."
                },
                {
                    "scene_index": 5,
                    "situation": "Bà cụ dừng tay mài, ngước lên nhìn cậu bé với ánh mắt hiền từ đầy tình thương và giải thích bài học kiên trì.",
                    "dialogue": "Bà Cụ: \"Mỗi ngày mài một tí thì thỏi sắt to cũng sẽ thành kim khâu thôi cháu ạ.\"",
                    "duration": 8,
                    "characters_involved": ["Cậu Bé", "Bà Cụ"],
                    "prompt": "Cinematic 4K Hollywood film, warm medium close-up of the 75-year-old Vietnamese grandmother with silver hair bun in dark brown robe holding the iron bar. She looks up with kind wrinkles and speaks gently with deep wisdom. Spoken character dialogue: \"Mỗi ngày mài một tí thì thỏi sắt to cũng sẽ thành kim khâu thôi cháu ạ.\" with natural synchronized lip-sync and clear gentle elder voice. The boy listens quietly with closed mouth. 4K Ultra HD."
                },
                {
                    "scene_index": 6,
                    "situation": "Cậu bé bừng sáng ánh mắt, ngộ ra chân lý, cúi gập người cảm ơn bà cụ rồi phấn khởi hứa sẽ chăm chỉ học hành.",
                    "dialogue": "Cậu Bé: \"Cháu hiểu rồi ạ! Cháu cảm ơn bà! Từ nay cháu sẽ chăm học, kiên trì như bà mài sắt vậy!\"",
                    "duration": 7,
                    "characters_involved": ["Cậu Bé", "Bà Cụ"],
                    "prompt": "Cinematic 4K Hollywood film, bright medium shot of the 10-year-old boy by the sunlit stream, smiling brightly with enlightened eyes, bowing deeply in gratitude and speaking enthusiastically. Spoken character dialogue: \"Cháu hiểu rồi ạ! Cháu cảm ơn bà! Từ nay cháu sẽ chăm học, kiên trì như bà mài sắt vậy!\" with natural synchronized lip-sync and expressive happy face. The grandmother smiles warmly in background with mouth closed. 4K Ultra HD."
                },
                {
                    "scene_index": 7,
                    "situation": "Những ngày sau đó, trong góc học tập thân quen, cậu bé ngồi ngay ngắn chăm chú đọc sách dưới ánh nắng sớm mai, bên cạnh là chiếc kim khâu sáng bóng như một minh chứng cho sự kiên trì.",
                    "dialogue": "Dẫn chuyện: \"Từ đó, cậu bé chăm chỉ học hành, không còn lười biếng nữa và đã trở thành người thành tài, đúng như câu tục ngữ: có công mài sắt, có ngày nên kim.\"",
                    "duration": 8,
                    "characters_involved": ["Cậu Bé"],
                    "prompt": "Cinematic 4K Hollywood film, inspiring medium shot of the study corner inside the thatched house at sunrise. The 10-year-old boy sits upright, attentively reading an ancient book with a determined, happy smile. Next to the book is a gleaming steel sewing needle reflecting golden morning rays. Off-screen narrator voiceover: \"Từ đó, cậu bé chăm chỉ học hành, không còn lười biếng nữa và đã trở thành người thành tài, đúng như câu tục ngữ: có công mài sắt, có ngày nên kim.\" Critical acting constraint: The narrator is off-screen. Characters on screen DO NOT SPEAK, DO NOT MOVE LIPS, mouths remain naturally closed with zero lip movement, peaceful focused expression, slow crane-up, 4K Ultra HD."
                }
            ]
        }, style_preset)

    paras = [p.strip() for p in re.split(r'\n+|\.\s+', script_clean) if len(p.strip()) > 10]
    if not paras:
        paras = [script_clean] if script_clean else ["Khởi đầu câu chuyện kịch tính trong không gian điện ảnh."]

    common_names = [
        "Cậu bé", "Cô bé", "Bà cụ", "Ông cụ", "Bà lão", "Bà ngoại", "Ông lão", "Ông ngoại",
        "Người mẹ", "Người cha", "Chàng trai", "Cô gái", "Hiệp sĩ", "Phù thủy", "Công chúa",
        "Hoàng tử", "Con rồng", "Thợ săn", "Chiến binh", "Robot", "Người lạ", "Người qua đường"
    ]
    found_chars = []
    for name in common_names:
        if name.lower() in script_clean.lower():
            found_chars.append(name.capitalize())

    # Detect capitalized words with strict Vietnamese stopwords
    cap_words = re.findall(r'\b[A-ZÀÁẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬĐÈÉẺẼẸÊẾỀỂỄỆÌÍỈĨỊÒÓỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢÙÚỦŨỤƯỨỪỬỮỰỲÝỶỸỴ][a-zàáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]+\b', script_clean)
    stopwords = {
        "Ngày", "Một", "Khi", "Nhưng", "Và", "Trong", "Trên", "Sau", "Bỗng", "Có",
        "Thế", "Rồi", "Đó", "Nếu", "Vì", "Bởi", "Tuy", "Cho", "Tôi", "Hãy", "Viết",
        "Tạo", "Làm", "Kịch", "Bản", "Câu", "Chuyện", "Phim", "Xem", "Nói", "Về",
        "Muốn", "Giúp", "Bạn", "Được", "Với", "Ở", "Tại", "Những", "Các", "Đang",
        "Công", "Mài", "Sắt", "Nên", "Kim"
    }
    for word in cap_words:
        if word not in stopwords and len(word) > 2 and word not in found_chars and len(found_chars) < 5:
            found_chars.append(word)

    if not found_chars:
        found_chars = ["Cậu bé", "Bà cụ"]

    characters = []
    for idx, name in enumerate(found_chars[:6]):
        characters.append({
            "id": f"char_{idx+1}",
            "name": name,
            "description": f"Nhân vật {name} mang phong thái điện ảnh đặc trưng {style_preset}, trang phục và biểu cảm sắc nét chuẩn 4K.",
            "color": MOVIE_CHARACTER_COLORS[idx % len(MOVIE_CHARACTER_COLORS)],
            "images": []
        })

    # Determine scene count
    if isinstance(target_scenes, int) and target_scenes > 0:
        num_scenes = max(2, min(10, target_scenes))
    else:
        num_scenes = max(3, min(6, max(3, len(paras))))

    scenes = []
    durations = [8, 10, 8, 10, 15, 8]

    for i in range(num_scenes):
        chunk_idx = min(i, len(paras) - 1)
        chunk_text = paras[chunk_idx] if paras else f"Diễn biến kịch tính phân cảnh {i+1}"
        involved = [c["name"] for c in characters if c["name"].lower() in chunk_text.lower()]
        if not involved and characters:
            involved = [characters[i % len(characters)]["name"]]

        prompt = f"Cinematic 4K Hollywood, {style_preset}, Scene {i+1}: {chunk_text}. With {', '.join(involved)}, photorealistic lighting, 8k masterpiece, smooth cinematic camera motion"

        scenes.append({
            "scene_index": i + 1,
            "situation": chunk_text,
            "dialogue": f"Lời thoại Cảnh #{i+1}: (Cảm xúc cao trào theo diễn biến)",
            "duration": durations[i % len(durations)],
            "characters_involved": involved,
            "prompt": prompt,
            "status": "idle",
            "video_url": None
        })

    return {
        "title": f"Phim Ngắn: {script_clean[:40]}...",
        "logline": script_clean[:120] + ("..." if len(script_clean) > 120 else ""),
        "characters": characters,
        "scenes": scenes
    }


def _try_parse_movie_json_from_text(text: str) -> Optional[dict]:
    """Extract and parse a movie breakdown JSON object containing characters/scenes from assistant text."""
    if not text or not text.strip():
        return None
    if "{" not in text or "}" not in text:
        return None
    if '"characters"' not in text and '"scenes"' not in text:
        return None
    clean_text = re.sub(r'^```(?:json)?\s*', '', text.strip(), flags=re.MULTILINE)
    clean_text = re.sub(r'```\s*$', '', clean_text, flags=re.MULTILINE).strip()
    m = re.search(r'\{[\s\S]*\}', clean_text)
    if not m:
        return None
    try:
        candidate = json.loads(m.group(0))
        if isinstance(candidate, dict) and ("characters" in candidate or "scenes" in candidate):
            return candidate
    except Exception:
        pass
    return None


@app.post("/api/movie/breakdown")
async def breakdown_movie(data: MovieBreakdownModel):
    script = data.script.strip()
    if not script:
        raise HTTPException(status_code=400, detail="Vui lòng nhập kịch bản hoặc ý tưởng phim.")

    style_preset = data.style_preset or "Điện ảnh HD Hollywood"

    # 1. Direct JSON detection: If user or upstream passed a JSON structure
    try:
        if (script.startswith("{") and script.endswith("}")) or ('"characters"' in script and '"scenes"' in script):
            match = re.search(r'\{[\s\S]*\}', script)
            if match:
                direct_parsed = json.loads(match.group(0))
                if isinstance(direct_parsed, dict) and ("characters" in direct_parsed or "scenes" in direct_parsed):
                    formatted = _format_movie_result(direct_parsed, style_preset, enable_narration=data.enable_narration)
                    return {
                        "status": "success",
                        "data": formatted,
                        "source": "imported_json"
                    }
    except Exception as e:
        logger.debug(f"Direct JSON parse skipped: {e}")

    # Determine target scene count & instructions
    raw_target = data.target_scenes
    target_scenes_num = None
    if isinstance(raw_target, int) and raw_target > 0:
        target_scenes_num = max(2, min(10, raw_target))
    elif isinstance(raw_target, str) and raw_target.isdigit():
        target_scenes_num = max(2, min(10, int(raw_target)))

    if target_scenes_num:
        scenes_instruction = f"Hãy phân tích kịch bản thành một bộ phim ngắn gồm đúng {target_scenes_num} phân cảnh liên kết chặt chẽ theo thứ tự thời gian."
    else:
        scenes_instruction = (
            "QUY TẮC CỐT LÕI: Phân tích kịch bản theo nguyên tắc 1 LỜI THOẠI = 1 PHÂN CẢNH RIÊNG BIỆT. "
            "Cứ mỗi lời thoại của nhân vật (hoặc lời dẫn chuyển biến) là ĐÚNG 1 PHÂN CẢNH. "
            "Không sợ quá nhiều phân cảnh, hãy chia đầy đủ và chi tiết từng câu thoại!"
        )

    # Try AI Director breakdown via client with multi-account failover
    async def _run_attempt(client: MuseClient, _acc_id: str):

        target_session_id = await ensure_feature_session(client, "movie")
        # Track existing baseline messages so we don't pick up old messages
        baseline_ids: set[str] = set()
        try:
            before_hist = await client.history(session_id=target_session_id, limit=20)
            chat_events = (before_hist.get("result") or {}).get("chat_events") or []
            for ev in chat_events:
                if isinstance(ev, dict) and ev.get("message_id"):
                    baseline_ids.add(ev["message_id"])
        except Exception:
            pass

        narration_rule = (
            "   - ĐƯỢC PHÉP tạo cảnh Người dẫn chuyện (Voice-over) nếu cần thiết cho mạch truyện. NẾU LÀ CẢNH DẪN CHUYỆN / THUYẾT MINH (dialogue bắt đầu bằng 'Dẫn chuyện:', 'Người dẫn chuyện:', 'Thuyết minh:'):\n"
            "     'prompt' BẮT BUỘC PHẢI DÙNG CẤU TRÚC: Off-screen narrator voiceover: \"...\". Critical acting constraint: The narrator is off-screen. Characters on screen DO NOT SPEAK, DO NOT MOVE THEIR LIPS, zero lip-sync, mouths remain naturally closed, characters only perform silent natural acting, physical movements and facial reactions.\n"
            "     TUYỆT ĐỐI KHÔNG DÙNG từ 'spoken dialogue' hay 'lip-sync' cho cảnh dẫn chuyện để tránh nhân vật bị mấp máy môi!"
            if data.enable_narration
            else "   - TUYỆT ĐỐI KHÔNG TẠO PHÂN CẢNH DẪN CHUYỆN / THUYẾT MINH: Không dùng 'Người dẫn chuyện:', 'Dẫn chuyện:', hay 'Thuyết minh:'. Nếu là cảnh mở đầu hoặc chuyển cảnh không có nhân vật nói, hãy để 'dialogue' rỗng (\"\") và viết 'prompt' theo cấu trúc điện ảnh tích cực, giàu chi tiết góc máy & ánh sáng (VD: 'Cinematic 3D animation style, vibrant and rich colors, 4K resolution, medium shot. <mô tả hành động và biểu cảm chi tiết>. Highly detailed character expressions, dynamic framing, warm ambient lighting, soft shadows, clean cinematic composition') — TUYỆT ĐỐI KHÔNG ghi các cụm từ phủ định như 'no voiceover', 'no narrator' vào trong 'prompt'!"
        )

        director_prompt = f"""Bạn là một Đạo diễn & Biên kịch điện ảnh chuyên nghiệp (23zô AI Movie Director).
{scenes_instruction}

CỐT TRUYỆN / Ý TƯỞNG:
\"\"\"{script}\"\"\"

PHONG CÁCH QUAY PHIM: {style_preset}

YÊU CẦU ĐẶC BIỆT:
1. NGUYÊN TẮC VÀNG: 1 LỜI THOẠI = 1 PHÂN CẢNH RIÊNG BIỆT (TÁCH BIỆT HOÀN TOÀN DẪN CHUYỆN VÀ THOẠI NHÂN VẬT):
   - Cứ mỗi lời thoại của một nhân vật (hoặc mỗi đoạn thuyết minh / dẫn chuyện) phải tạo thành ĐÚNG 1 PHÂN CẢNH riêng biệt.
   - TUYỆT ĐỐI KHÔNG GỘP lời dẫn chuyện và lời thoại nhân vật trong cùng 1 phân cảnh!
   - Khi nhân vật A nói -> 1 cảnh riêng tập trung vào A đang nói với biểu cảm và cử động môi đồng bộ (lip-sync).
   - Khi nhân vật B nói -> 1 cảnh tiếp theo chuyển sang B đáp lại.
   - Khi có người dẫn chuyện (Voice-over) -> 1 cảnh riêng biệt dành cho người dẫn chuyện.
   - Không giới hạn số lượng phân cảnh (không sợ nhiều cảnh).
2. THỜI LƯỢNG MỖI PHÂN CẢNH (TỐI ĐA 10 GIÂY - BẮT BUỘC CHIA NHỎ CÂU THOẠI DÀI):
   - Mỗi phân cảnh chỉ được phép tối đa 10 giây (chỉ chọn: 5, 6, 8 hoặc 10 giây). TUYỆT ĐỐI KHÔNG tạo cảnh > 10 giây.
   - Câu thoại ngắn: 5 - 6 giây. Câu thoại vừa: 8 - 10 giây.
   - Nếu có câu thoại hoặc đoạn dẫn chuyện dài (quá ~22-25 từ, đọc mất hơn 10 giây), BẮT BUỘC chia nhỏ thành nhiều phân cảnh nối tiếp nhau (mỗi cảnh <= 10 giây) để giọng đọc tự nhiên, không bị gấp hay cắt chữ!
3. QUY ĐỊNH VỀ LỜI DẪN CHUYỆN VS THOẠI NHÂN VẬT TRONG 'prompt':
{narration_rule}
   - NẾU LÀ CẢNH NHÂN VẬT NÓI (dialogue của nhân vật):
     'prompt' DÙNG CẤU TRÚC: Spoken character dialogue: "..." with natural synchronized lip movements, audible voice and matching facial expressions. Other characters in the scene keep mouths closed and listen silently.
4. TRÍCH XUẤT NHÂN VẬT & HỒ SƠ GIỌNG NÓI ĐỒNG BỘ:
   - Trích xuất TẤT CẢ các nhân vật có trong câu chuyện. Với mỗi nhân vật, mô tả chi tiết ngoại hình, độ tuổi, trang phục để tạo ảnh tham chiếu.
   - BẮT BUỘC tạo thêm trường "voice_prompt" cho MỖI nhân vật (mô tả cụ thể giới tính, độ tuổi giọng, âm sắc trầm/bổng, nhịp nói, cảm xúc đặc trưng bằng cả tiếng Việt và tiếng Anh ngắn gọn) để giọng nói của nhân vật đó đồng nhất 100% qua mọi phân cảnh!

ĐỊNH DẠNG ĐẦU RA BẮT BUỘC: DUY NHẤT một khối JSON hợp lệ (không kèm lời chào hay giải thích ngoài JSON):
{{
  "title": "Tên bộ phim",
  "logline": "Tóm tắt 1 câu cốt truyện",
  "characters": [
    {{
      "id": "char_1",
      "name": "Tên nhân vật",
      "description": "Mô tả chi tiết ngoại hình, trang phục",
      "voice_prompt": "Giọng nam/nữ..., độ tuổi..., âm sắc..., nhịp nói... (English voice profile)",
      "color": "#ef4444"
    }}
  ],
  "scenes": [
    {{
      "scene_index": 1,
      "situation": "Tình huống diễn biến",
      "dialogue": "Lời thoại",
      "duration": 8,
      "characters_involved": ["Tên nhân vật"],
      "prompt": "Cinematic 4K..."
    }}
  ]
}}
"""
        events = await client.chat_stream(
            prompt=director_prompt,
            images=[],
            session_id=target_session_id,
            stream_timeout=45.0,
        )

        session_id = target_session_id
        extracted_ids = extract_session_ids(events)
        if extracted_ids:
            session_id = extracted_ids[-1]

        parsed_result = None
        # Check if stream events already contain the complete JSON response
        stream_chunks: list[str] = []
        for ev in events:
            if not isinstance(ev, dict):
                continue
            txt = ev.get("display_text") or (ev.get("payload") or {}).get("content") or ev.get("delta") or ev.get("text") or ""
            if isinstance(txt, str) and txt:
                stream_chunks.append(txt)
                parsed_result = _try_parse_movie_json_from_text(txt)
                if parsed_result:
                    break
        if not parsed_result and stream_chunks:
            parsed_result = _try_parse_movie_json_from_text("".join(stream_chunks))

        deadline = time.monotonic() + 150.0
        max_deadline = time.monotonic() + 210.0
        while not parsed_result and time.monotonic() < deadline:
            hist = await client.history(session_id=session_id, limit=30)
            chat_events = (hist.get("result") or {}).get("chat_events") or []
            for ev in reversed(chat_events):
                if not isinstance(ev, dict):
                    continue
                msg_id = ev.get("message_id", "")
                if msg_id in baseline_ids:
                    continue
                if ev.get("event_name") == "message.assistant":
                    text = ev.get("display_text") or (ev.get("payload") or {}).get("content") or ""
                    parsed_result = _try_parse_movie_json_from_text(text)
                    if parsed_result:
                        break
                    # If MuseAI is actively streaming partial JSON, give it extra grace time
                    if text.strip() and "{" in text and ('"characters"' in text or '"scenes"' in text):
                        if deadline - time.monotonic() < 15.0 and deadline < max_deadline:
                            deadline = min(max_deadline, time.monotonic() + 30.0)
            if parsed_result:
                break
            await asyncio.sleep(1.5)

        if parsed_result:
            formatted = _format_movie_result(parsed_result, style_preset, enable_narration=data.enable_narration)
            return {
                "status": "success",
                "data": formatted,
                "source": "ai_director"
            }

        raise HTTPException(
            status_code=504,
            detail="MuseAI chưa trả về kịch bản JSON hoàn chỉnh trong thời gian chờ (150s). Vui lòng kiểm tra trạng thái MuseAI và bấm Phân Tích Kịch Bản lại."
        )

    return await run_with_account_failover(
        "script",
        _run_attempt,
        log_context={
            "action_type": "script",
            "action_label": "Phân tách Kịch bản",
            "summary": script[:180],
        },
    )


@app.post("/api/movie/generate_character_portrait")
async def generate_character_portrait_endpoint(data: CharacterPortraitRequest):
    if not data.character_name.strip():
        raise HTTPException(status_code=400, detail="Tên nhân vật không được để trống.")

    async def _run_attempt(client: MuseClient, _acc_id: str):
        angle_info = {
            1: ("Cận cảnh mặt", "Chân dung cận cảnh khuôn mặt (close-up face portrait), nhìn trực diện máy quay, nét mặt rõ ràng, đôi mắt chân thực giàu cảm xúc, chi tiết tóc, làn da và phụ kiện sắc nét."),
            2: ("Bán thân 3/4", "Chân dung trung cảnh bán thân góc nghiêng 3/4 (medium half-body portrait), giữ nguyên hoàn toàn khuôn mặt và kiểu tóc từ góc cận cảnh. Rõ nét trang phục, màu sắc áo quần và tư thế tự nhiên."),
            3: ("Toàn thân đứng", "Ảnh toàn thân đứng tự nhiên (full-body shot), giữ nguyên 100% trang phục, khuôn mặt, mái tóc, giày dép và dáng người từ góc bán thân trong bối cảnh câu chuyện.")
        }
        angle_name, angle_desc = angle_info.get(data.angle_index, ("Chân dung", "Chân dung nhân vật sắc nét"))

        resolved_refs = []
        for p in (data.reference_image_paths or [])[:3]:
            r = resolve_media_path(p)
            if r and r not in resolved_refs:
                resolved_refs.append(r)

        ref_clause = (
            "Giữ nguyên 100% khuôn mặt, đường nét và nhận diện nhân vật từ ảnh mẫu đính kèm, điều chỉnh góc chụp và bối cảnh theo mô tả. "
            if resolved_refs
            else ""
        )
        prompt_text = (
            f"Chân dung nghệ thuật chuẩn {angle_name} của nhân vật {data.character_name}. "
            f"{ref_clause}"
            f"Mô tả ngoại hình & trang phục: {data.character_description}. {angle_desc} "
            f"Phong cách {data.style_preset}, chất lượng điện ảnh 8K Ultra HD, ánh sáng nghệ thuật có chiều sâu, cực kỳ sắc nét, photorealistic."
        )

        prompt_full = build_hidden_image_prompt(
            user_prompt=prompt_text,
            aspect_ratio="1:1",
            style_preset=data.style_preset,
        )

        target_session_id = await ensure_feature_session(client, "character")
        baseline_hist = await client.history(session_id=target_session_id, limit=50)

        events = await client.chat_stream(
            prompt=prompt_full,
            images=resolved_refs,
            session_id=target_session_id,
            stream_timeout=35.0,
        )

        found_images = await _poll_for_image_refs(client, baseline_hist, events, timeout=90.0)

        if not found_images:
            raise HTTPException(status_code=504, detail="23zô AI chưa trả về ảnh trong thời gian quy định.")

        ref = found_images[0]
        char_dir = get_output_subdir("characters", subfolder=slugify_simple(data.character_name))
        dest_name = f"char_{slugify_simple(data.character_name)}_{data.angle_index}_{int(time.time())}.png"
        dest_path = char_dir / dest_name

        ok = await download_media_ref(client, ref, dest_path)
        if not ok or not dest_path.exists() or dest_path.stat().st_size == 0:
            raise HTTPException(status_code=500, detail="Không thể tải file ảnh từ máy chủ AI về máy cục bộ.")

        invalidate_subscription_cache()

        return {
            "status": "success",
            "character_id": data.character_id,
            "angle_index": data.angle_index,
            "angle_name": angle_name,
            "image": {
                "id": f"img_{data.character_id}_{data.angle_index}_{int(time.time())}",
                "name": f"Ảnh {data.angle_index}: {angle_name}",
                "url": _to_outputs_url(dest_path),
                "local_path": str(dest_path),
            }
        }

    return await run_with_account_failover(
        "image",
        _run_attempt,
        log_context={
            "action_type": "character",
            "action_label": f"Tạo Nhân vật ({data.character_name.strip()})",
            "summary": (data.character_description or "").strip()[:180],
        },
    )


def _get_workspace_output_files() -> list[Path]:
    active = get_active_workspace()
    ws_root = get_workspace_root(active)
    files: list[Path] = []
    seen: set[Path] = set()
    if ws_root.exists():
        for f in ws_root.rglob("*"):
            if f.is_file() and "_thumbs" not in f.parts:
                rp = f.resolve()
                seen.add(rp)
                files.append(f)
    if active == "default" and OUTPUTS_DIR.exists():
        for entry in OUTPUTS_DIR.iterdir():
            if entry.is_file():
                rp = entry.resolve()
                if rp not in seen:
                    files.append(entry)
            elif entry.is_dir() and entry.name in LEGACY_OUTPUT_SUBDIRS and entry.name != "_thumbs":
                for f in entry.rglob("*"):
                    if f.is_file() and "_thumbs" not in f.parts:
                        rp = f.resolve()
                        if rp not in seen:
                            seen.add(rp)
                            files.append(f)
    return files


@app.get("/api/movie/existing_character_images")
async def get_existing_character_images(name: str):
    slug = slugify_simple(name)
    slug_dash = slug.replace("_", "-")
    found = []
    all_files = _get_workspace_output_files()
    for file in sorted(all_files, key=lambda f: f.stat().st_mtime, reverse=True):
        if file.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp"):
            fname_lower = file.name.lower()
            # Exclude video frames or full movies
            if fname_lower.startswith("haiai_movie") or fname_lower.startswith("lastframe_") or "fullmovie" in fname_lower:
                continue
            # Exact word-boundary awareness (e.g. don't mix "nguoi_em" with "vo_nguoi_em")
            if slug == "nguoi_em" and ("vo_nguoi_em" in fname_lower or "vo-nguoi-em" in fname_lower):
                continue
            if slug in fname_lower or (len(slug) > 3 and slug_dash in fname_lower) or slug in str(file.parent).lower():
                found.append({
                    "id": f"img_{file.stem}",
                    "name": file.name,
                    "url": _to_outputs_url(file),
                    "local_path": str(file.resolve()),
                })
    return {"status": "success", "images": found[:6]}


# ==================== MOVIE PROJECTS PERSISTENCE API ====================

class MovieProjectModel(BaseModel):
    id: Optional[str] = None
    title: Optional[str] = "Kịch bản Phim Mới"
    logline: Optional[str] = ""
    script: Optional[str] = ""
    stylePreset: Optional[str] = "Điện ảnh HD Hollywood"
    aspectRatio: Optional[str] = "16:9"
    targetScenes: Optional[Any] = "auto"
    characters: Optional[list] = []
    scenes: Optional[list] = []
    sessionId: Optional[str] = None
    merged_video_url: Optional[str] = None
    cover_image_url: Optional[str] = None
    createdAt: Optional[float] = None
    updatedAt: Optional[float] = None


def _seed_initial_movie_projects():
    """Auto-discovers prior generated movies from outputs/ and seeds project JSON files into default/movies/."""
    try:
        target_movies_dir = get_workspace_movies_dir("default")
        now_ms = time.time() * 1000

        # 1. Co Be Ban Diem
        co_be_files = sorted(OUTPUTS_DIR.glob("*co-be-ban-diem*canh-*.mp4"))
        if co_be_files:
            target_movies_dir.mkdir(parents=True, exist_ok=True)
            scenes = []
            situations = [
                "Đêm giao thừa, tuyết rơi dày trên phố cổ châu Âu, cô bé bán diêm chân trần run rẩy ôm giỏ diêm đi giữa dòng người vội vã về nhà đón năm mới.",
                "Cô bé ngồi nép vào góc tường giữa hai ngôi nhà lạnh giá, run rẩy quẹt que diêm đầu tiên để sưởi ấm đôi tay tê cóng.",
                "Trong ánh lửa que diêm đầu tiên, cô bé nhìn thấy một lò sưởi bằng sắt rực sáng, tỏa hơi ấm ngập tràn.",
                "Em quẹt que diêm thứ hai, bức tường biến thành một tấm rèm trong suốt mở ra bàn tiệc thịnh soạn với đĩa ngỗng quay thơm phức.",
                "Em quẹt que diêm thứ ba, hiện ra một cây thông Noel khổng lồ lấp lánh ngàn ngọn nến sáng rực trên cành lá xanh tươi.",
                "Que diêm thứ tư bừng sáng, người bà ngoại hiền hậu hiện về mỉm cười dịu dàng ôm em vào lòng.",
                "Em vội quẹt hết cả bao diêm để giữ bà ở lại bên mình thật lâu trong đêm đông băng giá.",
                "Bà ngoại nắm tay cô bé bay lên cao, vượt qua mọi đói rét và đau khổ, cùng bay về chốn thiên đường an lành."
            ]
            for i, f in enumerate(co_be_files):
                idx = i + 1
                sit = situations[i] if i < len(situations) else f"Phân cảnh #{idx}"
                scenes.append({
                    "scene_index": idx,
                    "situation": sit,
                    "dialogue": f"Cô Bé Bán Diêm: 'Que diêm sưởi ấm...' (Cảnh #{idx})",
                    "duration": 10,
                    "characters_involved": ["Cô Bé Bán Diêm", "Bà Ngoại"] if idx >= 6 else ["Cô Bé Bán Diêm"],
                    "prompt": f"Cinematic 4K Hollywood film, scene {idx} of The Little Match Girl on snowy European street...",
                    "status": "done",
                    "video_url": f"/outputs/{f.name}"
                })
            
            p_cobe = {
                "id": "mov_co_be_ban_diem",
                "title": "Cô Bé Bán Diêm",
                "logline": "Trong đêm giao thừa tuyết rơi lạnh giá, một cô bé nghèo bán diêm thắp từng que diêm nhỏ để sưởi ấm, và trong ánh lửa mong manh ấy, em nhìn thấy bà ngoại yêu dấu đến đón em về thiên đường.",
                "script": "Đêm giao thừa, tuyết rơi lạnh buốt. Một cô bé đầu trần, chân đất co ro bước đi trên đường phố vắng vẻ...",
                "stylePreset": "Điện ảnh HD Hollywood",
                "aspectRatio": "16:9",
                "targetScenes": len(scenes),
                "characters": [
                    {
                        "id": "char_1",
                        "name": "Cô Bé Bán Diêm",
                        "description": "Bé gái khoảng 9 tuổi, tóc vàng hoe phủ tuyết, mặc áo rách nâu, ôm giỏ diêm.",
                        "color": "#ef4444",
                        "images": []
                    },
                    {
                        "id": "char_2",
                        "name": "Bà Ngoại",
                        "description": "Bà cụ khoảng 70 tuổi, tóc bạc trắng, nụ cười hiền hậu, ánh mắt ấm áp.",
                        "color": "#f59e0b",
                        "images": []
                    }
                ],
                "scenes": scenes,
                "createdAt": now_ms - 86400000,
                "updatedAt": now_ms - 3600000
            }
            target_movies_dir.mkdir(parents=True, exist_ok=True)
            with open(target_movies_dir / "mov_co_be_ban_diem.json", "w", encoding="utf-8") as f:
                json.dump(p_cobe, f, ensure_ascii=False, indent=2)

        # 2. Co Cong Mai Sat
        mai_sat_files = sorted(OUTPUTS_DIR.glob("*mai-sat-canh-*.mp4"))
        if mai_sat_files:
            m_scenes = []
            m_sits = [
                "Góc học tập nghèo, cậu bé 10 tuổi nhăn nhó gập sách, ngáp ngắn ngáp dài vì chán học.",
                "Bên bờ suối nhỏ, cậu bé thấy một bà cụ tóc bạc đang miệt mài mài một thỏi sắt lớn vào tảng đá.",
                "Cậu bé tò mò hỏi thăm, bà cụ mỉm cười dịu dàng giải thích bà đang mài thỏi sắt thành một chiếc kim khâu.",
                "Cậu bé hiểu ra bài học kiên trì, trở về nhà chăm chỉ đọc sách với nụ cười rạng rỡ."
            ]
            for i, f in enumerate(mai_sat_files):
                idx = i + 1
                sit = m_sits[i] if i < len(m_sits) else f"Phân cảnh #{idx}"
                m_scenes.append({
                    "scene_index": idx,
                    "situation": sit,
                    "dialogue": f"Lời thoại Cảnh #{idx}",
                    "duration": 10,
                    "characters_involved": ["Cậu Bé", "Bà Cụ"] if idx in (2, 3) else ["Cậu Bé"],
                    "prompt": f"Cinematic 4K Hollywood film, ancient Vietnam, scene {idx} of boy learning diligence...",
                    "status": "done",
                    "video_url": f"/outputs/{f.name}"
                })
            
            p_maisat = {
                "id": "mov_co_cong_mai_sat",
                "title": "Có Công Mài Sắt, Có Ngày Nên Kim",
                "logline": "Một cậu bé ham chơi lười học gặp bà cụ đang mài thỏi sắt lớn thành kim khâu, và từ bài học kiên trì ấy, cậu quyết tâm thay đổi để trở thành người chăm học.",
                "script": "Ngày xửa ngày xưa, có một cậu bé rất lười học. Một hôm cậu đi chơi gặp bà cụ mài sắt thành kim...",
                "stylePreset": "Điện ảnh HD Hollywood",
                "aspectRatio": "16:9",
                "targetScenes": len(m_scenes),
                "characters": [
                    {
                        "id": "char_1",
                        "name": "Cậu Bé",
                        "description": "Bé trai 10 tuổi, tóc đen ngắn rối, áo nâu vải thô, đôi mắt thông minh.",
                        "color": "#ef4444",
                        "images": []
                    },
                    {
                        "id": "char_2",
                        "name": "Bà Cụ",
                        "description": "Bà cụ khoảng 75 tuổi, lưng hơi còng, tóc búi sau gáy, áo dài nâu sẫm.",
                        "color": "#f59e0b",
                        "images": []
                    }
                ],
                "scenes": m_scenes,
                "createdAt": now_ms - 72000000,
                "updatedAt": now_ms - 1800000
            }
            target_movies_dir.mkdir(parents=True, exist_ok=True)
            with open(target_movies_dir / "mov_co_cong_mai_sat.json", "w", encoding="utf-8") as f:
                json.dump(p_maisat, f, ensure_ascii=False, indent=2)

        # 3. Chuyen Nha Thien
        thien_imgs = sorted(OUTPUTS_DIR.glob("char_*179455*.png"))
        if thien_imgs:
            char_map = {
                "Thiện": [f for f in thien_imgs if "thien" in f.name.lower() and "me_thien" not in f.name.lower()],
                "Ông Nội": [f for f in thien_imgs if "ong_noi" in f.name.lower()],
                "Mẹ Thiện": [f for f in thien_imgs if "me_thien" in f.name.lower()],
                "Bác Cả": [f for f in thien_imgs if "bac_ca" in f.name.lower() or "char_bac_1" in f.name.lower()],
                "Hải Lượng": [f for f in thien_imgs if "hai_luong" in f.name.lower()]
            }
            p_chars = []
            palette = ["#ef4444", "#06b6d4", "#10b981", "#f59e0b", "#8b5cf6"]
            for idx, (cname, files) in enumerate(char_map.items()):
                imgs = []
                for j, f in enumerate(files):
                    imgs.append({
                        "id": f"img_{f.stem}",
                        "name": f"Ảnh {j + 1}: Chân dung {cname}",
                        "url": f"/outputs/{f.name}",
                        "local_path": str(f.resolve())
                    })
                p_chars.append({
                    "id": f"char_{idx + 1}",
                    "name": cname,
                    "description": f"Nhân vật {cname} mang phong thái điện ảnh đặc trưng Điện ảnh HD Hollywood.",
                    "color": palette[idx % len(palette)],
                    "images": imgs
                })

            p_thien = {
                "id": "mov_chuyen_nha_thien",
                "title": "Chuyện Nhà Thiện",
                "logline": "Câu chuyện gia đình ấm áp giữa Thiện, Ông Nội, Mẹ Thiện, Bác Cả và Hải Lượng qua những biến cố thâm tình.",
                "script": "Kịch bản về gia đình của Thiện cùng Ông Nội, Bác Cả, Mẹ Thiện và Hải Lượng...",
                "stylePreset": "Điện ảnh HD Hollywood",
                "aspectRatio": "16:9",
                "targetScenes": 4,
                "characters": p_chars,
                "scenes": [
                    {
                        "scene_index": 1,
                        "situation": "Phòng khách ấm cúng của ngôi nhà gia đình, Thiện trò chuyện cùng Ông Nội và Mẹ Thiện.",
                        "dialogue": "Thiện: 'Con chào ông nội và mẹ, hôm nay nhà mình đông đủ quá ạ!'",
                        "duration": 8,
                        "characters_involved": ["Thiện", "Ông Nội", "Mẹ Thiện"],
                        "prompt": "Cinematic 4K Hollywood film, cozy living room in Vietnam, Thiện talks warmly with Grandfather and Mother...",
                        "status": "idle",
                        "video_url": None
                    }
                ],
                "createdAt": now_ms - 3600000,
                "updatedAt": now_ms
            }
            target_movies_dir.mkdir(parents=True, exist_ok=True)
            with open(target_movies_dir / "mov_chuyen_nha_thien.json", "w", encoding="utf-8") as f:
                json.dump(p_thien, f, ensure_ascii=False, indent=2)

        # 4. An Khe Tra Vang
        em_imgs = sorted(OUTPUTS_DIR.glob("char_*_rec.png"))
        if em_imgs:
            khe_chars = [
                {
                    "id": "char_1",
                    "name": "Người Em",
                    "description": "Người em hiền lành, áo vải nâu thô, chân thật, giàu tình cảm.",
                    "color": "#ef4444",
                    "images": [
                        {"id": f"img_{f.stem}", "name": f.name, "url": f"/outputs/{f.name}", "local_path": str(f.resolve())}
                        for f in em_imgs if "nguoi_em" in f.name and "vo_nguoi_em" not in f.name
                    ]
                },
                {
                    "id": "char_2",
                    "name": "Người Anh",
                    "description": "Người anh tham lam, áo gấm hoa lệ, vẻ mặt toan tính.",
                    "color": "#f59e0b",
                    "images": [
                        {"id": f"img_{f.stem}", "name": f.name, "url": f"/outputs/{f.name}", "local_path": str(f.resolve())}
                        for f in em_imgs if "nguoi_anh" in f.name
                    ]
                },
                {
                    "id": "char_3",
                    "name": "Vợ Người Em",
                    "description": "Vợ người em dịu dàng, đảm đang, nụ cười hiền hậu.",
                    "color": "#06b6d4",
                    "images": [
                        {"id": f"img_{f.stem}", "name": f.name, "url": f"/outputs/{f.name}", "local_path": str(f.resolve())}
                        for f in em_imgs if "vo_nguoi_em" in f.name
                    ]
                }
            ]
            p_khe = {
                "id": "mov_an_khe_tra_vang",
                "title": "Ăn Khế Trả Vàng",
                "logline": "Hai anh em mồ côi cha mẹ, người anh chia cho em cây khế cằn cỗi. Chim phượng hoàng đến ăn khế và bảo may túi ba gang mang đi mà đựng vàng.",
                "script": "Cây khế chín rộ, chim thần đáp xuống ăn khế và trả vàng...",
                "stylePreset": "Điện ảnh HD Hollywood",
                "aspectRatio": "16:9",
                "targetScenes": 4,
                "characters": khe_chars,
                "scenes": [
                    {
                        "scene_index": 1,
                        "situation": "Dưới gốc cây khế sai trĩu quả vàng, hai vợ chồng người em ngước nhìn chim phượng hoàng khổng lồ đáp xuống.",
                        "dialogue": "Người Em: 'Chim ơi khế này gia tài duy nhất của chúng tôi, chim ăn hết lấy gì sinh sống?'",
                        "duration": 10,
                        "characters_involved": ["Người Em", "Vợ Người Em"],
                        "prompt": "Cinematic 4K Hollywood film, ancient Vietnamese countryside, giant mythical phoenix bird perches on starfruit tree...",
                        "status": "idle",
                        "video_url": None
                    }
                ],
                "createdAt": now_ms - 10000000,
                "updatedAt": now_ms - 500000
            }
            target_movies_dir.mkdir(parents=True, exist_ok=True)
            with open(target_movies_dir / "mov_an_khe_tra_vang.json", "w", encoding="utf-8") as f:
                json.dump(p_khe, f, ensure_ascii=False, indent=2)

    except Exception as e:
        logger.warning(f"Lỗi seed initial movie projects: {e}")


@app.get("/api/movie/projects")
async def list_movie_projects():
    active_ws = get_active_workspace()
    ws_movies_dir = get_workspace_movies_dir(active_ws)
    ws_movies_dir.mkdir(parents=True, exist_ok=True)
    project_files: dict[str, Path] = {f.stem: f for f in ws_movies_dir.glob("*.json")}
    if active_ws == "default" and MOVIES_DIR.exists():
        for f in MOVIES_DIR.glob("*.json"):
            if f.stem not in project_files:
                project_files[f.stem] = f
    if active_ws == "default" and not project_files:
        _seed_initial_movie_projects()
        project_files = {f.stem: f for f in ws_movies_dir.glob("*.json")}

    projects = []
    for file in sorted(project_files.values(), key=lambda f: f.stat().st_mtime, reverse=True):
        try:
            with open(file, "r", encoding="utf-8") as f:
                data = json.load(f)

            chars = data.get("characters") or []
            scenes = data.get("scenes") or []
            rendered_count = sum(1 for s in scenes if s.get("video_url") or s.get("status") == "done")
            total_duration_sec = 0
            rendered_duration_sec = 0
            for s in scenes:
                try:
                    dur = max(0, int(s.get("duration") or 8))
                except Exception:
                    dur = 8
                total_duration_sec += dur
                if s.get("video_url") or s.get("status") == "done":
                    rendered_duration_sec += dur

            thumbnail_url = data.get("cover_image_url") or None
            if not thumbnail_url:
                for c in chars:
                    imgs = c.get("images") or []
                    if imgs and imgs[0].get("url"):
                        thumbnail_url = imgs[0].get("url")
                        break
            if not thumbnail_url:
                for s in scenes:
                    if s.get("video_url"):
                        thumbnail_url = s.get("video_url")
                        break

            projects.append({
                "id": data.get("id") or file.stem,
                "title": data.get("title") or "Kịch bản Phim Mới",
                "logline": data.get("logline") or "",
                "stylePreset": data.get("stylePreset") or "Điện ảnh HD Hollywood",
                "aspectRatio": data.get("aspectRatio") or "16:9",
                "targetScenes": data.get("targetScenes") or len(scenes),
                "character_count": len(chars),
                "characters_summary": [c.get("name") for c in chars if c.get("name")][:5],
                "characters_detail": [
                    {
                        "name": c.get("name"),
                        "color": c.get("color") or "",
                        "avatar_url": ((c.get("images") or [{}])[0].get("url") if c.get("images") else None),
                    }
                    for c in chars
                    if c.get("name")
                ][:5],
                "scene_count": len(scenes),
                "rendered_count": rendered_count,
                "total_duration_sec": total_duration_sec,
                "rendered_duration_sec": rendered_duration_sec,
                "thumbnail_url": thumbnail_url,
                "cover_image_url": data.get("cover_image_url") or None,
                "merged_video_url": data.get("merged_video_url") or None,
                "createdAt": data.get("createdAt") or file.stat().st_ctime * 1000,
                "updatedAt": data.get("updatedAt") or file.stat().st_mtime * 1000,
            })
        except Exception as e:
            logger.warning(f"Lỗi đọc movie project {file.name}: {e}")

    return {"status": "success", "projects": projects}


def _resolve_movie_json_path(project_id: str) -> Optional[Path]:
    active_ws = get_active_workspace()
    ws_file = get_workspace_movies_dir(active_ws) / f"{project_id}.json"
    if ws_file.exists():
        return ws_file
    if active_ws == "default":
        legacy_file = MOVIES_DIR / f"{project_id}.json"
        if legacy_file.exists():
            return legacy_file
    return None


@app.get("/api/movie/projects/{project_id}")
async def get_movie_project(project_id: str):
    file_path = _resolve_movie_json_path(project_id)
    if not file_path or not file_path.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy dự án phim.")
    try:
        with open(file_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return {"status": "success", "project": data}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Lỗi đọc dự án phim: {e}")


class MovieCoverUpdateModel(BaseModel):
    cover_image_url: Optional[str] = None


@app.post("/api/movie/projects/{project_id}/cover")
async def update_movie_project_cover(project_id: str, body: MovieCoverUpdateModel):
    file_path = _resolve_movie_json_path(project_id)
    if not file_path or not file_path.exists():
        raise HTTPException(status_code=404, detail="Không tìm thấy dự án phim.")
    try:
        with open(file_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        data["cover_image_url"] = body.cover_image_url or None
        data["updatedAt"] = time.time() * 1000
        with open(file_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        return {"status": "success", "cover_image_url": data["cover_image_url"]}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Lỗi cập nhật ảnh đại diện phim: {e}")


def _persist_movie_scene_video(project_id: str, scene_index: int, video_url: str) -> None:
    if not project_id or not scene_index or not video_url:
        return
    try:
        ws_movies_dir = get_workspace_movies_dir()
        file_path = ws_movies_dir / f"{project_id}.json"
        if not file_path.exists():
            return
        existing = json.loads(file_path.read_text(encoding="utf-8"))
        scenes = existing.get("scenes")
        if not isinstance(scenes, list):
            return
        updated = False
        for sc in scenes:
            if isinstance(sc, dict) and sc.get("scene_index") == scene_index:
                sc["video_url"] = video_url
                sc["status"] = "done"
                updated = True
                break
        if updated:
            existing["updatedAt"] = time.time() * 1000
            file_path.write_text(json.dumps(existing, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception as exc:
        logger.debug(f"[MoviePersist] Failed to persist scene video: {exc}")


@app.post("/api/movie/projects")
async def save_movie_project(project: MovieProjectModel):
    data = project.dict()
    now_ms = time.time() * 1000

    pid = data.get("id")
    if not pid or not pid.strip():
        slug = slugify_simple(data.get("title") or "phim")[:20]
        pid = f"mov_{slug}_{int(time.time())}"
        data["id"] = pid
        data["createdAt"] = now_ms

    if not data.get("createdAt"):
        data["createdAt"] = now_ms
    data["updatedAt"] = now_ms

    ws_movies_dir = get_workspace_movies_dir()
    ws_movies_dir.mkdir(parents=True, exist_ok=True)
    file_path = ws_movies_dir / f"{pid}.json"
    try:
        if file_path.exists():
            try:
                existing = json.loads(file_path.read_text(encoding="utf-8"))
                existing_by_idx = {
                    sc.get("scene_index"): sc
                    for sc in (existing.get("scenes") or [])
                    if isinstance(sc, dict) and sc.get("scene_index") is not None
                }
                for sc in (data.get("scenes") or []):
                    if not isinstance(sc, dict):
                        continue
                    if not sc.get("video_url"):
                        prev_sc = existing_by_idx.get(sc.get("scene_index"))
                        prev_url = prev_sc.get("video_url") if prev_sc else None
                        if prev_url:
                            resolved = resolve_media_path(prev_url)
                            if resolved and resolved.exists():
                                sc["video_url"] = prev_url
                                sc["status"] = "done"
            except Exception:
                pass
        with open(file_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        return {"status": "success", "project": data}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Lỗi lưu dự án phim: {e}")


@app.delete("/api/movie/projects/{project_id}")
async def delete_movie_project(project_id: str):
    deleted = False
    active_ws = get_active_workspace()
    candidates = [get_workspace_movies_dir(active_ws) / f"{project_id}.json"]
    if active_ws == "default":
        candidates.append(MOVIES_DIR / f"{project_id}.json")
    for file_path in candidates:
        if file_path.exists():
            try:
                file_path.unlink()
                deleted = True
            except Exception as e:
                raise HTTPException(status_code=500, detail=f"Lỗi xoá dự án phim: {e}")
    return {"status": "success", "deleted_id": project_id, "deleted": deleted}


class WorkspaceActionModel(BaseModel):
    name: str
    switch: bool = True


@app.get("/api/workspaces")
async def get_workspaces():
    return {
        "status": "success",
        "active": get_active_workspace(),
        "workspaces": list_all_workspaces(),
    }


@app.post("/api/workspaces")
async def create_workspace(body: WorkspaceActionModel):
    raw = (body.name or "").strip()
    if not raw:
        raise HTTPException(status_code=400, detail="Tên không gian không được để trống.")
    ws_slug = set_active_workspace(raw) if body.switch else ensure_workspace_dirs(raw).name
    return {
        "status": "success",
        "workspace": ws_slug,
        "active": get_active_workspace(),
        "workspaces": list_all_workspaces(),
    }


@app.post("/api/workspaces/switch")
async def switch_workspace(body: WorkspaceActionModel):
    ws_slug = set_active_workspace(body.name)
    return {
        "status": "success",
        "active": ws_slug,
        "workspaces": list_all_workspaces(),
    }


class WorkspaceRenameModel(BaseModel):
    old_name: str
    new_name: str


@app.post("/api/workspaces/rename")
async def rename_workspace(body: WorkspaceRenameModel):
    old_slug = _safe_folder_name(body.old_name, fallback="")
    new_slug = _safe_folder_name(body.new_name, fallback="")
    if not old_slug or not new_slug:
        raise HTTPException(status_code=400, detail="Tên không gian không hợp lệ.")
    if old_slug in LEGACY_OUTPUT_SUBDIRS:
        raise HTTPException(status_code=400, detail="Không gian không hợp lệ.")
    if new_slug in LEGACY_OUTPUT_SUBDIRS:
        new_slug = f"ws_{new_slug}"
    if old_slug == new_slug:
        return {"status": "success", "workspace": new_slug, "active": get_active_workspace(), "workspaces": list_all_workspaces()}

    old_dir = OUTPUTS_DIR / old_slug
    new_dir = OUTPUTS_DIR / new_slug
    if not old_dir.exists() or not old_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Không tìm thấy không gian '{old_slug}'.")
    if new_dir.exists():
        raise HTTPException(status_code=409, detail=f"Không gian '{new_slug}' đã tồn tại.")

    was_active = (get_active_workspace() == old_slug)
    old_dir.rename(new_dir)

    # Rewrite internal /outputs/<old_slug>/ and legacy /outputs/<sub_dir>/ references inside JSON data files
    old_prefix = f"/outputs/{old_slug}/"
    new_prefix = f"/outputs/{new_slug}/"
    legacy_pat = re.compile(r"/outputs/(movies|videos|images|characters|chat|uploads)/")
    json_targets = list((new_dir / "movies").glob("*.json")) if (new_dir / "movies").exists() else []
    char_json = new_dir / "character_library.json"
    if char_json.exists():
        json_targets.append(char_json)
    for jf in json_targets:
        try:
            txt = jf.read_text(encoding="utf-8")
            updated = txt.replace(old_prefix, new_prefix)
            updated = legacy_pat.sub(rf"/outputs/{new_slug}/\1/", updated)
            if updated != txt:
                jf.write_text(updated, encoding="utf-8")
        except Exception as exc:
            logger.warning(f"Failed rewriting URLs in {jf}: {exc}")

    # Update active workspace & session cache
    if was_active:
        ACTIVE_WORKSPACE_FILE.write_text(new_slug, encoding="utf-8")
    for k in [key for key in _feature_session_cache if key.startswith(f"{old_slug}:")]:
        _feature_session_cache.pop(k, None)

    return {
        "status": "success",
        "old_name": old_slug,
        "workspace": new_slug,
        "active": get_active_workspace(),
        "workspaces": list_all_workspaces(),
    }


@app.delete("/api/workspaces/{ws_id}")
async def delete_workspace(ws_id: str):
    ws_slug = _safe_folder_name(ws_id, fallback="")
    if not ws_slug or ws_slug in LEGACY_OUTPUT_SUBDIRS:
        raise HTTPException(status_code=400, detail="Tên không gian không hợp lệ.")
    ws_dir = OUTPUTS_DIR / ws_slug
    if not ws_dir.exists() or not ws_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Không tìm thấy không gian '{ws_slug}'.")

    was_active = (get_active_workspace() == ws_slug)
    try:
        shutil.rmtree(ws_dir)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Lỗi khi xóa thư mục không gian: {exc}")

    for k in [key for key in _feature_session_cache if key.startswith(f"{ws_slug}:")]:
        _feature_session_cache.pop(k, None)

    remaining = _scan_existing_workspace_names()
    if not remaining:
        set_active_workspace("default")
    elif was_active:
        set_active_workspace(remaining[0])

    return {
        "status": "success",
        "deleted": ws_slug,
        "active": get_active_workspace(),
        "workspaces": list_all_workspaces(),
    }


def _classify_workspace_rel_category(rel_parts: tuple[str, ...], is_video: bool) -> str:
    if rel_parts:
        top = rel_parts[0].lower()
        if top == "movies":
            return "movie"
        if top == "videos":
            return "video"
        if top == "images":
            return "image"
        if top == "characters":
            return "character"
        if top == "chat":
            return "chat"
        if top == "uploads":
            return "upload"
    return "video" if is_video else "image"


@app.get("/api/gallery")
async def get_gallery():
    active_ws = get_active_workspace()
    ws_root = get_workspace_root(active_ws)
    items = []
    video_count = 0
    image_count = 0
    total_bytes = 0
    cat_counts = {"movie": 0, "video": 0, "image": 0, "character": 0, "chat": 0, "upload": 0}

    all_files = [
        f for f in _get_workspace_output_files()
        if not f.name.startswith("lastframe_")
    ]
    for file in sorted(all_files, key=lambda f: f.stat().st_mtime, reverse=True):
        ext = file.suffix.lower()
        is_video = ext in (".mp4", ".webm", ".mov")
        is_image = ext in (".png", ".jpg", ".jpeg", ".webp", ".gif")
        if is_video or is_image:
            fsize = file.stat().st_size
            total_bytes += fsize
            if is_video:
                video_count += 1
            else:
                image_count += 1
            try:
                ws_rel_parts = file.relative_to(ws_root).parts
            except Exception:
                ws_rel_parts = ()
            category = _classify_workspace_rel_category(ws_rel_parts, is_video)
            if category != "movie" and category in cat_counts:
                cat_counts[category] += 1
            rel_folder = file.parent.relative_to(OUTPUTS_DIR).as_posix()
            items.append({
                "name": file.name,
                "folder": "" if rel_folder == "." else rel_folder,
                "url": _to_outputs_url(file),
                "type": "video" if is_video else "image",
                "category": category,
                "size_mb": round(fsize / (1024 * 1024), 2),
                "created_at": file.stat().st_mtime,
            })

    # Also include Movie projects for the active workspace
    movies = []
    ws_movies_dir = get_workspace_movies_dir(active_ws)
    movie_files: dict[str, Path] = {f.stem: f for f in ws_movies_dir.glob("*.json")} if ws_movies_dir.exists() else {}
    if active_ws == "default" and MOVIES_DIR.exists():
        for mf in MOVIES_DIR.glob("*.json"):
            if mf.stem not in movie_files:
                movie_files[mf.stem] = mf
    for mf in sorted(movie_files.values(), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            mdata = json.loads(mf.read_text(encoding="utf-8"))
            scenes = mdata.get("scenes") or []
            rendered = sum(1 for s in scenes if s.get("video_url") or s.get("status") == "done")
            title = mdata.get("title") or mf.stem
            slug = _safe_folder_name(title, fallback=_safe_folder_name(mdata.get("id") or mf.stem))
            m_folder = ws_movies_dir / slug
            m_bytes = mf.stat().st_size
            if m_folder.exists() and m_folder.is_dir():
                m_bytes += sum(f.stat().st_size for f in m_folder.rglob("*") if f.is_file())
            movies.append({
                "id": mdata.get("id") or mf.stem,
                "title": title,
                "cover_image_url": mdata.get("cover_image_url") or "",
                "merged_video_url": mdata.get("merged_video_url") or "",
                "scene_count": len(scenes),
                "rendered_count": rendered,
                "size_mb": round(m_bytes / (1024 * 1024), 2),
                "updated_at": mf.stat().st_mtime,
                "type": "movie",
                "category": "movie",
            })
        except Exception:
            pass
    cat_counts["movie"] = len(movies)
    cat_counts["all"] = len(movies) + sum(1 for it in items if it.get("category") != "movie")

    return {
        "items": items,
        "movies": movies,
        "counts": cat_counts,
        "stats": {
            "videos": video_count,
            "images": image_count,
            "total": video_count + image_count,
            "storage_mb": round(total_bytes / (1024 * 1024), 2),
        },
    }


class GallerySyncModel(BaseModel):
    item_type: str = "media"  # "movie" | "media"
    target_workspace: str
    project_id: Optional[str] = None
    url: Optional[str] = None


def _collect_media_urls_from_obj(obj: Any, out: set[str]) -> None:
    if isinstance(obj, str):
        s = obj.strip()
        if s.startswith("/outputs/") or s.startswith("/uploads/"):
            out.add(s.split("?")[0])
    elif isinstance(obj, list):
        for item in obj:
            _collect_media_urls_from_obj(item, out)
    elif isinstance(obj, dict):
        for v in obj.values():
            _collect_media_urls_from_obj(v, out)


def _rewrite_workspace_urls_in_obj(obj: Any, target_ws: str, known_rel_map: dict[str, str]) -> Any:
    if isinstance(obj, str):
        clean = obj.split("?")[0].strip()
        if clean in known_rel_map:
            return f"/outputs/{target_ws}/{known_rel_map[clean]}"
        return obj
    if isinstance(obj, list):
        return [_rewrite_workspace_urls_in_obj(x, target_ws, known_rel_map) for x in obj]
    if isinstance(obj, dict):
        return {k: _rewrite_workspace_urls_in_obj(v, target_ws, known_rel_map) for k, v in obj.items()}
    return obj


def _copy_file_to_target_workspace(src_file: Path, src_ws_root: Path, target_ws_root: Path, fallback_sub: str = "images") -> str:
    try:
        rel = src_file.relative_to(src_ws_root).as_posix()
    except Exception:
        try:
            rel = src_file.relative_to(OUTPUTS_DIR).as_posix()
            parts = rel.split("/", 1)
            if parts[0] not in LEGACY_OUTPUT_SUBDIRS and len(parts) > 1:
                rel = parts[1]
        except Exception:
            rel = f"{fallback_sub}/{src_file.name}"
    dest = target_ws_root / rel
    dest.parent.mkdir(parents=True, exist_ok=True)
    if src_file.resolve() != dest.resolve():
        shutil.copy2(src_file, dest)
    return rel


@app.post("/api/gallery/sync")
async def sync_gallery_item_to_workspace(body: GallerySyncModel):
    src_ws = get_active_workspace()
    target_ws = _safe_folder_name(body.target_workspace, fallback="")
    if not target_ws:
        raise HTTPException(status_code=400, detail="Tên không gian đích không hợp lệ.")
    if target_ws == src_ws:
        raise HTTPException(status_code=400, detail="Không gian đích phải khác không gian hiện tại.")

    src_root = get_workspace_root(src_ws)
    target_root = ensure_workspace_dirs(target_ws)
    copied_count = 0

    if body.item_type == "movie":
        pid = _safe_folder_name(body.project_id, fallback="")
        if not pid:
            raise HTTPException(status_code=400, detail="Thiếu mã dự án phim.")
        src_json = get_workspace_movies_dir(src_ws) / f"{pid}.json"
        if not src_json.exists() and src_ws == "default":
            legacy_json = MOVIES_DIR / f"{pid}.json"
            if legacy_json.exists():
                src_json = legacy_json
        if not src_json.exists():
            raise HTTPException(status_code=404, detail=f"Không tìm thấy dự án phim '{pid}'.")

        mdata = json.loads(src_json.read_text(encoding="utf-8"))
        urls: set[str] = set()
        _collect_media_urls_from_obj(mdata, urls)
        url_to_rel: dict[str, str] = {}

        # Copy all files inside the movie's dedicated subfolder if present
        title_slug = _safe_folder_name(mdata.get("title"), fallback=_safe_folder_name(pid))
        src_movie_folder = get_workspace_movies_dir(src_ws) / title_slug
        if src_movie_folder.exists() and src_movie_folder.is_dir():
            for mf in src_movie_folder.rglob("*"):
                if mf.is_file():
                    rel = _copy_file_to_target_workspace(mf, src_root, target_root, fallback_sub=f"movies/{title_slug}")
                    url_to_rel[_to_outputs_url(mf)] = rel
                    copied_count += 1

        # Copy every referenced image/video/character file
        for u in urls:
            src_f = resolve_media_path(u)
            if src_f and src_f.exists() and src_f.is_file():
                fb = "uploads" if u.startswith("/uploads/") else ("videos" if src_f.suffix.lower() in (".mp4", ".webm", ".mov") else "images")
                rel = _copy_file_to_target_workspace(src_f, src_root, target_root, fallback_sub=fb)
                url_to_rel[u] = rel
                copied_count += 1

        rewritten = _rewrite_workspace_urls_in_obj(mdata, target_ws, url_to_rel)
        target_json = get_workspace_movies_dir(target_ws) / f"{pid}.json"
        target_json.parent.mkdir(parents=True, exist_ok=True)
        target_json.write_text(json.dumps(rewritten, ensure_ascii=False, indent=2), encoding="utf-8")

        # Also sync matching characters into target workspace's character_library.json
        src_chars = _load_character_library()
        movie_char_names = {str(c.get("name") or "").strip().lower() for c in (mdata.get("characters") or []) if isinstance(c, dict)}
        if src_chars and movie_char_names:
            target_lib_file = target_root / "character_library.json"
            try:
                target_chars = json.loads(target_lib_file.read_text(encoding="utf-8")) if target_lib_file.exists() else []
                if not isinstance(target_chars, list):
                    target_chars = []
            except Exception:
                target_chars = []
            existing_ids = {c.get("id") for c in target_chars if isinstance(c, dict)}
            added_chars = False
            for ch in src_chars:
                cname = str(ch.get("name") or "").strip().lower()
                if any(mc and (mc in cname or cname in mc) for mc in movie_char_names):
                    ch_urls: set[str] = set()
                    _collect_media_urls_from_obj(ch, ch_urls)
                    for cu in ch_urls:
                        cf = resolve_media_path(cu)
                        if cf and cf.exists() and cf.is_file():
                            rel = _copy_file_to_target_workspace(cf, src_root, target_root, fallback_sub="characters")
                            url_to_rel[cu] = rel
                            copied_count += 1
                    if ch.get("id") not in existing_ids:
                        target_chars.append(_rewrite_workspace_urls_in_obj(ch, target_ws, url_to_rel))
                        existing_ids.add(ch.get("id"))
                        added_chars = True
            if added_chars:
                target_lib_file.write_text(json.dumps(target_chars, ensure_ascii=False, indent=2), encoding="utf-8")

        return {
            "status": "success",
            "target_workspace": target_ws,
            "copied_files": copied_count,
            "message": f"Đã đồng bộ phim '{mdata.get('title') or pid}' và {copied_count} tệp liên quan sang không gian '{target_ws}'.",
        }

    # Media item (video / image / character / chat / upload)
    if not body.url:
        raise HTTPException(status_code=400, detail="Thiếu đường dẫn tệp cần đồng bộ.")
    src_file = resolve_media_path(body.url)
    if not src_file or not src_file.exists() or not src_file.is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy tệp nguồn để đồng bộ.")

    fb = "uploads" if body.url.startswith("/uploads/") else ("videos" if src_file.suffix.lower() in (".mp4", ".webm", ".mov") else "images")
    rel = _copy_file_to_target_workspace(src_file, src_root, target_root, fallback_sub=fb)
    copied_count = 1
    return {
        "status": "success",
        "target_workspace": target_ws,
        "copied_files": copied_count,
        "new_url": f"/outputs/{target_ws}/{rel}",
        "message": f"Đã sao chép '{src_file.name}' sang không gian '{target_ws}'.",
    }


LEGACY_CHARACTER_LIBRARY_FILE = STATE_DIR / "character_library.json"


def _get_character_library_file() -> Path:
    active = get_active_workspace()
    ws_file = get_workspace_root(active) / "character_library.json"
    if active == "default" and not ws_file.exists() and LEGACY_CHARACTER_LIBRARY_FILE.exists():
        try:
            shutil.copy2(LEGACY_CHARACTER_LIBRARY_FILE, ws_file)
        except Exception:
            pass
    return ws_file


def _load_character_library() -> list[dict]:
    lib_file = _get_character_library_file()
    if lib_file.exists():
        try:
            data = json.loads(lib_file.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return data
        except Exception as exc:
            logger.warning(f"Failed to read character_library.json: {exc}")
    return []


def _save_character_library(items: list[dict]) -> list[dict]:
    lib_file = _get_character_library_file()
    lib_file.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    return items


class CharacterLibraryUpsertModel(BaseModel):
    id: str = ""
    source_key: str = ""
    display_name: str = ""
    name: str = ""
    movie_title: str = ""
    description: str = ""
    voice_name: str = ""
    voice_prompt: str = ""
    color: str = "#06b6d4"
    images: list[dict[str, Any]] = []
    custom_renamed: Optional[bool] = None


@app.get("/api/characters")
async def list_character_library():
    items = _load_character_library()
    return {"status": "success", "characters": items}


@app.post("/api/characters")
async def upsert_character_library_item(data: CharacterLibraryUpsertModel):
    items = _load_character_library()
    now_iso = time.strftime("%Y-%m-%dT%H:%M:%S")
    payload = data.model_dump()
    name = (payload.get("name") or "").strip()
    movie_title = (payload.get("movie_title") or "").strip()
    default_display = f"{name} - {movie_title}" if (name and movie_title) else (name or payload.get("display_name") or "Nhân vật mới")
    incoming_display = (payload.get("display_name") or "").strip() or default_display

    existing_idx = -1
    if payload.get("id"):
        existing_idx = next((i for i, x in enumerate(items) if x.get("id") == payload["id"]), -1)
    if existing_idx < 0 and payload.get("source_key"):
        existing_idx = next((i for i, x in enumerate(items) if x.get("source_key") == payload["source_key"]), -1)

    if existing_idx >= 0:
        cur = items[existing_idx]
        is_custom_renamed = bool(cur.get("custom_renamed"))
        if payload.get("custom_renamed") is True:
            is_custom_renamed = True
        cur["name"] = name or cur.get("name", "")
        cur["movie_title"] = movie_title or cur.get("movie_title", "")
        if not is_custom_renamed:
            cur["display_name"] = incoming_display
        elif payload.get("custom_renamed") is True and incoming_display:
            cur["display_name"] = incoming_display
        cur["custom_renamed"] = is_custom_renamed
        if payload.get("description") is not None:
            cur["description"] = payload["description"]
        if payload.get("voice_name") is not None:
            cur["voice_name"] = payload["voice_name"]
        if payload.get("voice_prompt") is not None:
            cur["voice_prompt"] = payload["voice_prompt"]
        if payload.get("color"):
            cur["color"] = payload["color"]
        if isinstance(payload.get("images"), list):
            cur["images"] = payload["images"]
        cur["updated_at"] = now_iso
        items[existing_idx] = cur
        _save_character_library(items)
        return {"status": "success", "character": cur, "created": False}

    new_item = {
        "id": payload.get("id") or f"libchar_{uuid.uuid4().hex[:10]}",
        "source_key": payload.get("source_key") or "",
        "display_name": incoming_display,
        "name": name,
        "movie_title": movie_title,
        "description": payload.get("description") or "",
        "voice_name": payload.get("voice_name") or "",
        "voice_prompt": payload.get("voice_prompt") or "",
        "color": payload.get("color") or "#06b6d4",
        "images": payload.get("images") or [],
        "custom_renamed": bool(payload.get("custom_renamed")),
        "created_at": now_iso,
        "updated_at": now_iso,
    }
    items.insert(0, new_item)
    _save_character_library(items)
    return {"status": "success", "character": new_item, "created": True}


@app.put("/api/characters/{char_id}")
async def update_character_library_item(char_id: str, data: CharacterLibraryUpsertModel):
    items = _load_character_library()
    idx = next((i for i, x in enumerate(items) if x.get("id") == char_id), -1)
    if idx < 0:
        raise HTTPException(status_code=404, detail="Không tìm thấy nhân vật trong kho.")
    cur = items[idx]
    payload = data.model_dump()
    if payload.get("display_name") and payload["display_name"].strip() != cur.get("display_name"):
        cur["display_name"] = payload["display_name"].strip()
        cur["custom_renamed"] = True
    if payload.get("name") is not None:
        cur["name"] = payload["name"].strip()
    if payload.get("movie_title") is not None:
        cur["movie_title"] = payload["movie_title"].strip()
    cur["description"] = payload.get("description", cur.get("description", ""))
    cur["voice_name"] = payload.get("voice_name", cur.get("voice_name", ""))
    cur["voice_prompt"] = payload.get("voice_prompt", cur.get("voice_prompt", ""))
    if payload.get("color"):
        cur["color"] = payload["color"]
    if isinstance(payload.get("images"), list):
        cur["images"] = payload["images"]
    cur["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    items[idx] = cur
    _save_character_library(items)
    return {"status": "success", "character": cur}


@app.delete("/api/characters/{char_id}")
async def delete_character_library_item(char_id: str):
    items = _load_character_library()
    new_items = [x for x in items if x.get("id") != char_id]
    if len(new_items) == len(items):
        raise HTTPException(status_code=404, detail="Không tìm thấy nhân vật trong kho.")
    _save_character_library(new_items)
    return {"status": "success"}


TELEGRAM_SETTINGS_FILE = STATE_DIR / "telegram_settings.json"


def _default_telegram_settings() -> dict:
    return {
        "bot_token": "",
        "recipients": [],
        "events": {
            "scene_done": True,
            "movie_done": True,
            "breakdown_done": True,
            "characters_done": True,
            "scene_error": True,
            "single_video_done": True,
            "image_done": True,
            "merge_done": True,
        },
    }


def _load_telegram_settings() -> dict:
    base = _default_telegram_settings()
    if TELEGRAM_SETTINGS_FILE.exists():
        try:
            saved = json.loads(TELEGRAM_SETTINGS_FILE.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                base["bot_token"] = str(saved.get("bot_token") or "").strip()
                recs = saved.get("recipients")
                if isinstance(recs, list):
                    base["recipients"] = [
                        {"id": str(r.get("id") or "").strip(), "note": str(r.get("note") or "").strip()}
                        for r in recs
                        if isinstance(r, dict) and str(r.get("id") or "").strip()
                    ]
                evs = saved.get("events")
                if isinstance(evs, dict):
                    for k in base["events"]:
                        if k in evs:
                            base["events"][k] = bool(evs[k])
        except Exception as exc:
            logger.warning(f"Failed to read telegram settings: {exc}")
    return base


def _save_telegram_settings(data: dict) -> dict:
    clean = _default_telegram_settings()
    clean["bot_token"] = str(data.get("bot_token") or "").strip()
    recs = data.get("recipients") or []
    clean["recipients"] = [
        {"id": str(r.get("id") or "").strip(), "note": str(r.get("note") or "").strip()}
        for r in recs
        if isinstance(r, dict) and str(r.get("id") or "").strip()
    ]
    evs = data.get("events") or {}
    if isinstance(evs, dict):
        for k in clean["events"]:
            if k in evs:
                clean["events"][k] = bool(evs[k])
    TELEGRAM_SETTINGS_FILE.write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
    return clean


async def _send_telegram_message(bot_token: str, chat_id: str, text: str) -> tuple[bool, str]:
    import httpx
    url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    try:
        async with httpx.AsyncClient(timeout=15.0) as http_client:
            resp = await http_client.post(url, json={"chat_id": chat_id, "text": text})
            body = resp.json()
            if resp.status_code == 200 and body.get("ok"):
                return True, "OK"
            return False, body.get("description") or f"HTTP {resp.status_code}"
    except Exception as exc:
        return False, str(exc)


class TelegramRecipientModel(BaseModel):
    id: str = ""
    note: str = ""


class TelegramSettingsModel(BaseModel):
    bot_token: str = ""
    recipients: list[TelegramRecipientModel] = []
    events: dict[str, bool] = {}


class TelegramNotifyModel(BaseModel):
    event_key: str
    message: str


class TelegramBotInfoRequest(BaseModel):
    bot_token: str = ""


@app.post("/api/telegram/bot-info")
async def get_telegram_bot_info(data: Optional[TelegramBotInfoRequest] = None):
    token = (data.bot_token if data else "").strip()
    if not token:
        token = (_load_telegram_settings().get("bot_token") or "").strip()
    if not token:
        raise HTTPException(status_code=400, detail="Vui lòng nhập Bot Token Telegram.")

    url = f"https://api.telegram.org/bot{token}/getMe"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(url)
            body = resp.json()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Không thể kết nối Telegram API: {exc}")

    if not body.get("ok"):
        desc = body.get("description") or "Bot Token không hợp lệ."
        raise HTTPException(status_code=400, detail=desc)

    result = body.get("result") or {}
    username = result.get("username") or ""

    # Persist valid token immediately so the /start poller can respond right away
    current_cfg = _load_telegram_settings()
    if current_cfg.get("bot_token") != token:
        current_cfg["bot_token"] = token
        _save_telegram_settings(current_cfg)

    return {
        "status": "success",
        "bot": {
            "id": result.get("id"),
            "first_name": result.get("first_name") or "",
            "username": username,
            "link": f"https://t.me/{username}" if username else "",
        },
    }


@app.get("/api/telegram/settings")
async def get_telegram_settings():
    return {"status": "success", "settings": _load_telegram_settings()}


@app.post("/api/telegram/settings")
async def save_telegram_settings(data: TelegramSettingsModel):
    saved = _save_telegram_settings(data.model_dump())
    return {"status": "success", "settings": saved}


@app.post("/api/telegram/test")
async def test_telegram_notification(data: Optional[TelegramSettingsModel] = None):
    cfg = _save_telegram_settings(data.model_dump()) if data else _load_telegram_settings()
    bot_token = cfg.get("bot_token", "").strip()
    recipients = cfg.get("recipients") or []
    if not bot_token:
        raise HTTPException(status_code=400, detail="Vui lòng nhập Bot Token Telegram trước khi gửi thử.")
    if not recipients:
        raise HTTPException(status_code=400, detail="Vui lòng thêm ít nhất 1 Chat ID nhận thông báo.")

    test_text = "🎬 [23zô AI Studio] Kết nối thông báo Telegram thành công!"
    results = []
    sent_count = 0
    for r in recipients:
        cid = r["id"]
        ok, err = await _send_telegram_message(bot_token, cid, test_text)
        if ok:
            sent_count += 1
        results.append({"id": cid, "note": r.get("note", ""), "ok": ok, "detail": err})

    if sent_count == 0:
        first_err = results[0]["detail"] if results else "Không thể gửi tin nhắn."
        raise HTTPException(status_code=400, detail=f"Gửi thử thất bại: {first_err}")

    return {"status": "success", "sent": sent_count, "total": len(recipients), "results": results}


@app.post("/api/telegram/notify")
async def trigger_telegram_notification(data: TelegramNotifyModel):
    cfg = _load_telegram_settings()
    bot_token = cfg.get("bot_token", "").strip()
    recipients = cfg.get("recipients") or []
    events = cfg.get("events") or {}

    if not bot_token or not recipients:
        return {"status": "skipped", "reason": "not_configured"}
    if not events.get(data.event_key, False):
        return {"status": "skipped", "reason": "event_disabled"}

    tasks = [_send_telegram_message(bot_token, r["id"], data.message) for r in recipients]
    outcomes = await asyncio.gather(*tasks, return_exceptions=True)
    sent = sum(1 for o in outcomes if isinstance(o, tuple) and o[0])
    return {"status": "success", "sent": sent, "total": len(recipients)}


_telegram_poller_task: Optional[asyncio.Task] = None


async def _telegram_start_poller():
    """Long-poll Telegram getUpdates so /start replies with a connected confirmation and Chat ID."""
    last_token = ""
    offset = 0
    while True:
        try:
            cfg = _load_telegram_settings()
            token = (cfg.get("bot_token") or "").strip()
            if not token:
                last_token = ""
                offset = 0
                await asyncio.sleep(3)
                continue

            if token != last_token:
                last_token = token
                offset = 0

            url = f"https://api.telegram.org/bot{token}/getUpdates"
            params = {
                "offset": offset,
                "timeout": 10,
                "allowed_updates": json.dumps(["message"]),
            }
            async with httpx.AsyncClient(timeout=18.0) as client:
                resp = await client.get(url, params=params)
                if resp.status_code != 200:
                    await asyncio.sleep(5)
                    continue
                data = resp.json()

            if not data.get("ok"):
                await asyncio.sleep(5)
                continue

            for upd in data.get("result") or []:
                uid = upd.get("update_id")
                if isinstance(uid, int) and uid >= offset:
                    offset = uid + 1
                msg = upd.get("message") or {}
                text = (msg.get("text") or "").strip()
                if text.startswith("/start"):
                    chat = msg.get("chat") or {}
                    chat_id = chat.get("id")
                    if chat_id is not None:
                        reply = (
                            "✅ Đã kết nối với 23zô AI Studio!\n"
                            f"🆔 Chat ID của bạn là: {chat_id}\n"
                            "Hãy copy ID này dán vào mục Danh sách ID cần thông báo trên web."
                        )
                        await _send_telegram_message(token, str(chat_id), reply)
        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.debug(f"Telegram poller warning: {exc}")
            await asyncio.sleep(4)


@app.on_event("startup")
async def start_background_tasks():
    global _telegram_poller_task
    if _telegram_poller_task is None or _telegram_poller_task.done():
        _telegram_poller_task = asyncio.create_task(_telegram_start_poller())


@app.on_event("shutdown")
async def stop_background_tasks():
    global _telegram_poller_task
    if _telegram_poller_task and not _telegram_poller_task.done():
        _telegram_poller_task.cancel()
        try:
            await _telegram_poller_task
        except asyncio.CancelledError:
            pass
        _telegram_poller_task = None


class WorkspaceStaticFiles(StaticFiles):
    def lookup_path(self, path: str):
        full_path, stat_res = super().lookup_path(path)
        if stat_res is not None:
            return full_path, stat_res
        rel = path.replace("\\", "/").lstrip("/")
        active_root = get_workspace_root()
        default_root = OUTPUTS_DIR / "default"
        roots = [active_root]
        if default_root != active_root and default_root.exists():
            roots.append(default_root)
        candidates: list[Path] = []
        fname = Path(rel).name
        for r in roots:
            candidates.append(r / rel)
            if fname and "/" not in rel:
                for sub in ("videos", "images", "characters", "chat", "movies", "uploads"):
                    candidates.append(r / sub / fname)
        for cand in candidates:
            try:
                if cand.exists() and cand.is_file():
                    return str(cand.resolve()), cand.stat()
            except Exception:
                pass
        return full_path, stat_res


class WorkspaceUploadsFiles(StaticFiles):
    def lookup_path(self, path: str):
        rel = path.replace("\\", "/").lstrip("/")
        for base in (get_workspace_root() / "uploads", OUTPUTS_DIR / "default" / "uploads", UPLOADS_DIR):
            cand = base / rel
            try:
                if cand.exists() and cand.is_file():
                    return str(cand.resolve()), cand.stat()
            except Exception:
                pass
        return super().lookup_path(path)


# Static mounting
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/outputs", WorkspaceStaticFiles(directory=str(OUTPUTS_DIR)), name="outputs")
app.mount("/uploads", WorkspaceUploadsFiles(directory=str(UPLOADS_DIR)), name="uploads")


@app.get("/")
async def root():
    index_file = STATIC_DIR / "index.html"
    if index_file.exists():
        return FileResponse(
            index_file,
            headers={
                "Cache-Control": "no-cache, no-store, must-revalidate",
                "Pragma": "no-cache",
                "Expires": "0",
            },
        )
    return HTMLResponse("<h1>23zô AI Studio Backend Ready</h1>")


if __name__ == "__main__":
    import uvicorn
    is_windowless = (sys.stdout is None or sys.stderr is None)
    if is_windowless:
        log_file = open(BASE_DIR / "server.log", "a", encoding="utf-8")
        sys.stdout = log_file
        sys.stderr = log_file
    uvicorn.run(
        "server:app",
        host="127.0.0.1",
        port=7860,
        reload=(os.environ.get("MUSE_DEV_RELOAD") == "1" and not is_windowless),
        use_colors=not is_windowless,
    )
