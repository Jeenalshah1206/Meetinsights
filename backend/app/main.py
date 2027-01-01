import os
import secrets
from datetime import datetime, timezone
from urllib.parse import urlparse

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".env"))
    load_dotenv()
except ImportError:
    pass

os.environ.setdefault("OAUTHLIB_INSECURE_TRANSPORT", "1")

from fastapi import FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse
from starlette.middleware.sessions import SessionMiddleware

try:
    from google_auth_oauthlib.flow import Flow
    from googleapiclient.discovery import build
    GOOGLE_AVAILABLE = True
except ImportError:
    Flow = None
    build = None
    GOOGLE_AVAILABLE = False

from .auth_tokens import issue_extension_token, verify_extension_token
from .database import check_database_health, check_mongo_health, database_backend, get_collection
from .gemini_summary import generate_meeting_summary
from .session_manager import extract_meet_code, merge_participants, session_manager
from .whisper_live import WHISPER_AVAILABLE, whisper_config
from .diarizer import diarization_config

app = FastAPI(title="MeetInsight AI", description="Google Meet Meeting Information Backend", version="1.0.0")

FRONTEND_URL = os.getenv("FRONTEND_URL", "http://127.0.0.1:5173")
user_credentials = {}


def google_config():
    return {
        "client_id": os.getenv("GOOGLE_CLIENT_ID"),
        "client_secret": os.getenv("GOOGLE_CLIENT_SECRET"),
        "redirect_uri": os.getenv("GOOGLE_REDIRECT_URI"),
    }


def google_configured():
    return GOOGLE_AVAILABLE and all(google_config().values())


app.add_middleware(
    SessionMiddleware,
    secret_key=os.getenv("SESSION_SECRET") or "meetinsight-local-dev-secret-change-me",
    same_site="lax",
    https_only=False,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_origin_regex=r"^chrome-extension://.*$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

SCOPES = [
    "openid",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/calendar.events.readonly",
    "https://www.googleapis.com/auth/meetings.space.readonly",
]


def create_oauth_flow(state=None):
    if not google_configured():
        raise HTTPException(
            status_code=503,
            detail="Google OAuth is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI in backend/.env.",
        )
    cfg = google_config()
    client_config = {
        "web": {
            "client_id": cfg["client_id"],
            "client_secret": cfg["client_secret"],
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
            "redirect_uris": [cfg["redirect_uri"]],
        }
    }
    kwargs = {"scopes": SCOPES, "redirect_uri": cfg["redirect_uri"]}
    if state:
        kwargs["state"] = state
    return Flow.from_client_config(client_config, **kwargs)


def get_credentials(request):
    account_id = request.session.get("account_id")
    if not account_id or account_id not in user_credentials:
        raise HTTPException(status_code=401, detail="Please connect your Google account first.")
    return user_credentials[account_id]


def session_user_id(request):
    return request.session.get("email") or request.session.get("account_id")


def user_id_variants(request=None, authorization=None):
    variants = []
    if authorization:
        payload = verify_extension_token(_extract_bearer_token(authorization))
        for value in (payload.get("sub"), payload.get("email")):
            if value and value not in variants:
                variants.append(value)
        return variants, payload
    if request is not None:
        get_credentials(request)
        for value in (
            request.session.get("email"),
            request.session.get("account_id"),
        ):
            if value and value not in variants:
                variants.append(value)
        return variants, {
            "sub": variants[0] if variants else None,
            "email": request.session.get("email", ""),
            "name": request.session.get("name", ""),
        }
    raise HTTPException(status_code=401, detail="Authentication required.")


def require_user(request, authorization=None):
    variants, payload = user_id_variants(request, authorization)
    if not variants:
        raise HTTPException(status_code=401, detail="Authentication required.")
    return variants[0], variants, payload


_meet_alias_map: dict[str, set[str]] = {}
_space_code_cache: dict[str, str] = {}


def _register_meeting_aliases(*values):
    cleaned = []
    for val in values:
        if not val:
            continue
        s = str(val).strip()
        if not s:
            continue
        if s not in cleaned:
            cleaned.append(s)
        if s.startswith("conf-") and s[5:] and s[5:] not in cleaned:
            cleaned.append(s[5:])
    if len(cleaned) < 2:
        return
    group = set(cleaned)
    for item in cleaned:
        group.update(_meet_alias_map.get(item, ()))
    for item in group:
        _meet_alias_map[item] = set(group)


def _expand_meeting_aliases(meeting_id):
    s = str(meeting_id or "").strip()
    if not s:
        return []
    ids = set(_meet_alias_map.get(s, ()))
    ids.add(s)
    if s.startswith("conf-") and len(s) > 5:
        raw = s[5:]
        ids.add(raw)
        ids.update(_meet_alias_map.get(raw, ()))
    else:
        conf = f"conf-{s}"
        if conf in _meet_alias_map:
            ids.update(_meet_alias_map[conf])
    return sorted(ids)


def meeting_query(meeting_id, user_variants=None):
    ids = _expand_meeting_aliases(meeting_id)
    clauses = []
    for mid in ids:
        clauses.append({"meeting_id": mid})
        clauses.append({"meeting_aliases": mid})
    query = {"$or": clauses}
    if user_variants:
        query["user_id"] = {"$in": list(user_variants)}
    return query


def db_error(action, exc):
    return HTTPException(status_code=500, detail=f"Database error while {action}: {type(exc).__name__}: {exc}")


def get_meet_link(event):
    meet_link = event.get("hangoutLink")
    if not meet_link:
        for entry in event.get("conferenceData", {}).get("entryPoints", []):
            uri = entry.get("uri", "")
            if "meet.google.com" in uri:
                return uri
    return meet_link


def parse_google_time(value):
    if not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def get_duration_seconds(start_time, end_time=None):
    start = parse_google_time(start_time)
    if not start:
        return None
    end = parse_google_time(end_time) if end_time else datetime.now(timezone.utc)
    return max(0, round((end - start).total_seconds()))


@app.get("/")
def home():
    return {"message": "Welcome to MeetInsight AI Backend", "status": "Running"}


@app.get("/health")
async def health_check():
    database = await check_database_health()
    return {
        "application": "MeetInsight AI",
        "status": "Healthy",
        "database": database,
        "google_oauth_configured": google_configured(),
        "whisper": {"available": WHISPER_AVAILABLE, **whisper_config()},
        "diarization": diarization_config(),
    }


@app.get("/auth/google/login")
def google_login(request: Request):
    if not google_configured():
        raise HTTPException(status_code=503, detail="Google OAuth is not configured in backend/.env.")
    redirect_uri = google_config()["redirect_uri"]
    redirect_parsed = urlparse(redirect_uri)
    if redirect_parsed.hostname and request.url.hostname != redirect_parsed.hostname:
        target = request.url.replace(
            scheme=redirect_parsed.scheme or request.url.scheme,
            netloc=redirect_parsed.netloc or request.url.netloc,
        )
        return RedirectResponse(str(target))
    flow = create_oauth_flow()
    authorization_url, state = flow.authorization_url(
        access_type="offline", include_granted_scopes="true", prompt="consent"
    )
    request.session["oauth_state"] = state
    request.session["code_verifier"] = flow.code_verifier
    return RedirectResponse(authorization_url)


@app.get("/auth/google/callback")
def google_callback(request: Request):
    if not google_configured():
        raise HTTPException(status_code=503, detail="Google OAuth is not configured in backend/.env.")
    error = request.query_params.get("error")
    if error:
        detail = f"Google authorization failed: {error}"
        if request.query_params.get("error_description"):
            detail = f"{detail} ({request.query_params['error_description']})"
        raise HTTPException(status_code=400, detail=detail)
    code = request.query_params.get("code")
    if not code:
        raise HTTPException(status_code=400, detail="Authorization code missing in Google callback.")
    saved_state = request.session.get("oauth_state")
    returned_state = request.query_params.get("state")
    if not saved_state:
        raise HTTPException(
            status_code=400,
            detail=(
                "State validation failed: OAuth state missing from session cookie. "
                "Ensure login starts on the same host as GOOGLE_REDIRECT_URI "
                f"({urlparse(google_config()['redirect_uri']).netloc})."
            ),
        )
    if not returned_state or saved_state != returned_state:
        raise HTTPException(status_code=400, detail="State validation failed: OAuth state mismatch. Please login again.")
    code_verifier = request.session.get("code_verifier")
    if not code_verifier:
        raise HTTPException(status_code=400, detail="State validation failed: Missing PKCE code verifier. Please login again.")
    flow = create_oauth_flow(state=saved_state)
    flow.code_verifier = code_verifier
    try:
        flow.fetch_token(authorization_response=str(request.url))
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Token exchange failed: {type(exc).__name__}. Check GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI.",
        )
    credentials = flow.credentials
    if not credentials or not getattr(credentials, "token", None):
        raise HTTPException(status_code=400, detail="Invalid token response: Missing access token from Google.")
    try:
        user_info = build("oauth2", "v2", credentials=credentials, cache_discovery=False).userinfo().get().execute()
    except Exception:
        raise HTTPException(status_code=400, detail="User information retrieval failed: Could not retrieve Google account information.")
    account_id = secrets.token_urlsafe(32)
    user_credentials[account_id] = credentials
    request.session["account_id"] = account_id
    request.session["email"] = user_info.get("email", "")
    request.session["name"] = user_info.get("name", "")
    request.session["picture"] = user_info.get("picture")
    request.session.pop("oauth_state", None)
    request.session.pop("code_verifier", None)
    return RedirectResponse(url=f"{FRONTEND_URL.rstrip('/')}/dashboard")


@app.get("/auth/google/status")
def google_status(request: Request):
    account_id = request.session.get("account_id")
    if account_id and account_id in user_credentials:
        return {
            "connected": True,
            "authenticated": True,
            "email": request.session.get("email", ""),
            "name": request.session.get("name", ""),
            "picture": request.session.get("picture"),
            "calendar_synced": True,
            "message": "Google account is connected.",
        }
    return {
        "connected": False,
        "authenticated": False,
        "google_oauth_configured": google_configured(),
        "message": "No Google account connected.",
    }


def _calendar_meetings(request, mode):
    credentials = get_credentials(request)
    try:
        service = build("calendar", "v3", credentials=credentials, cache_discovery=False)
        now = datetime.now(timezone.utc)
        params = {"calendarId": "primary", "maxResults": 100, "singleEvents": True, "orderBy": "startTime"}
        if mode == "upcoming":
            params["timeMin"] = now.isoformat()
        else:
            params["timeMax"] = now.isoformat()
        result = service.events().list(**params).execute()
        meetings = []
        for event in result.get("items", []):
            meet_link = get_meet_link(event)
            if not meet_link or event.get("status") == "cancelled":
                continue
            if mode == "ongoing":
                start_time = event.get("start", {}).get("dateTime")
                end_time = event.get("end", {}).get("dateTime")
                if not start_time or not end_time:
                    continue
                if not (parse_google_time(start_time) <= now < parse_google_time(end_time)):
                    continue
            meetings.append({
                "event_id": event.get("id"),
                "title": event.get("summary", "Untitled Meeting"),
                "start": event.get("start"),
                "end": event.get("end"),
                "organizer": event.get("organizer"),
                "attendees": event.get("attendees", []),
                "meet_link": meet_link,
                "meet_code": extract_meet_code(meet_link),
                "status": event.get("status"),
            })
        return meetings
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Could not retrieve {mode} calendar meetings: {type(exc).__name__}")


@app.get("/calendar/upcoming")
def get_upcoming_meetings(request: Request):
    meetings = _calendar_meetings(request, "upcoming")
    return {"total_meetings": len(meetings), "meetings": meetings}


@app.get("/calendar/past")
def get_past_meetings(request: Request):
    meetings = _calendar_meetings(request, "past")
    return {"total_past_meetings": len(meetings), "meetings": meetings}


@app.get("/calendar/ongoing")
def get_ongoing_meetings(request: Request):
    meetings = _calendar_meetings(request, "ongoing")
    return {"total_ongoing_meetings": len(meetings), "meetings": meetings}


@app.get("/meet/conferences")
def get_meet_conferences(request: Request):
    credentials = get_credentials(request)
    try:
        service = build("meet", "v2", credentials=credentials, cache_discovery=False)
        conferences = []
        page_token = None
        while True:
            params = {"pageSize": 100}
            if page_token:
                params["pageToken"] = page_token
            response = service.conferenceRecords().list(**params).execute()
            conferences.extend(response.get("conferenceRecords", []))
            page_token = response.get("nextPageToken")
            if not page_token:
                break
        for conf in conferences:
            name = conf.get("name") or ""
            conf_id = name.split("/")[-1] if "/" in name else name
            space_name = conf.get("space") or ""
            meeting_code = _space_code_cache.get(space_name) if space_name else None
            if space_name and not meeting_code:
                try:
                    space = service.spaces().get(name=space_name).execute()
                    meeting_code = space.get("meetingCode")
                    if meeting_code:
                        _space_code_cache[space_name] = meeting_code
                except Exception:
                    pass
            if meeting_code:
                conf["meetingCode"] = meeting_code
                conf["meeting_code"] = meeting_code
                if conf_id:
                    _register_meeting_aliases(conf_id, f"conf-{conf_id}", meeting_code)
            elif conf_id:
                _register_meeting_aliases(conf_id, f"conf-{conf_id}")
        return {"total_conferences": len(conferences), "conferences": conferences}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Could not retrieve Google Meet conference records: {type(exc).__name__}")


@app.get("/meet/conferences/{conference_id}/attendance")
def get_meeting_attendance(conference_id: str, request: Request):
    credentials = get_credentials(request)
    try:
        service = build("meet", "v2", credentials=credentials, cache_discovery=False)
        conference_name = f"conferenceRecords/{conference_id}"
        conference = service.conferenceRecords().get(name=conference_name).execute()
        meeting_start = conference.get("startTime")
        meeting_end = conference.get("endTime")
        meeting_duration = get_duration_seconds(meeting_start, meeting_end)
        participants = []
        page_token = None
        while True:
            params = {"parent": conference_name, "pageSize": 100}
            if page_token:
                params["pageToken"] = page_token
            result = service.conferenceRecords().participants().list(**params).execute()
            participants.extend(result.get("participants", []))
            page_token = result.get("nextPageToken")
            if not page_token:
                break
        attendance = []
        for participant in participants:
            participant_name = participant.get("name")
            sessions = []
            session_page_token = None
            while True:
                params = {"parent": participant_name, "pageSize": 100}
                if session_page_token:
                    params["pageToken"] = session_page_token
                session_result = (
                    service.conferenceRecords().participants().participantSessions().list(**params).execute()
                )
                sessions.extend(session_result.get("participantSessions", []))
                session_page_token = session_result.get("nextPageToken")
                if not session_page_token:
                    break
            session_details = []
            total_duration = 0
            ongoing_sessions = 0
            for session in sessions:
                duration = get_duration_seconds(session.get("startTime"), session.get("endTime"))
                if duration is not None:
                    total_duration += duration
                if not session.get("endTime"):
                    ongoing_sessions += 1
                session_details.append({
                    "session_id": session.get("name"),
                    "join_time": session.get("startTime"),
                    "leave_time": session.get("endTime"),
                    "duration_seconds": duration,
                    "duration_minutes": round(duration / 60, 2) if duration is not None else None,
                    "status": "Ongoing" if not session.get("endTime") else "Completed",
                })
            signed_in = participant.get("signedinUser", {})
            anonymous = participant.get("anonymousUser", {})
            attendance.append({
                "participant_id": participant_name,
                "display_name": signed_in.get("displayName") or anonymous.get("displayName"),
                "participant_type": "Signed-in user" if signed_in else "Anonymous user",
                "first_join_time": participant.get("earliestStartTime"),
                "last_leave_time": participant.get("latestEndTime"),
                "total_join_count": len(sessions),
                "ongoing_sessions": ongoing_sessions,
                "total_duration_seconds": total_duration,
                "total_duration_minutes": round(total_duration / 60, 2),
                "sessions": session_details,
            })
        return {
            "conference_id": conference_id,
            "meeting_start": meeting_start,
            "meeting_end": meeting_end,
            "meeting_status": "Ongoing" if not meeting_end else "Completed",
            "meeting_duration_seconds": meeting_duration,
            "meeting_duration_minutes": round(meeting_duration / 60, 2) if meeting_duration is not None else None,
            "total_participants": len(attendance),
            "participants": attendance,
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Could not retrieve meeting attendance: {type(exc).__name__}")


def _extract_bearer_token(authorization):
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer token.")
    return authorization.split(" ", 1)[1].strip()


@app.post("/extension/token")
def create_extension_token(request: Request):
    get_credentials(request)
    user_id = session_user_id(request)
    return issue_extension_token(user_id, request.session.get("email", ""))


@app.get("/extension/status")
async def extension_status(authorization: str | None = Header(default=None)):
    payload = verify_extension_token(_extract_bearer_token(authorization))
    database = await check_database_health()
    return {
        "connected": True,
        "account_id": payload["sub"],
        "email": payload.get("email", ""),
        "mongo_connected": database["mongo_connected"],
        "database": database,
    }


def _fetch_participants_for_aliases(request: Request, aliases):
    """Best-effort Google Meet v2 participant roster fetch. Never fabricates names/IDs."""
    try:
        credentials = get_credentials(request)
    except Exception:
        return []
    expanded = []
    for alias in aliases or []:
        for item in _expand_meeting_aliases(alias):
            if item not in expanded:
                expanded.append(item)
    conf_ids = []
    for item in expanded:
        raw = item[5:] if str(item).startswith("conf-") else str(item)
        if raw and not extract_meet_code(raw) and raw not in conf_ids:
            conf_ids.append(raw)
    if not conf_ids:
        return []
    try:
        service = build("meet", "v2", credentials=credentials, cache_discovery=False)
    except Exception:
        return []
    for conf_id in conf_ids:
        conference_name = f"conferenceRecords/{conf_id}"
        try:
            participants = []
            page_token = None
            while True:
                params = {"parent": conference_name, "pageSize": 100}
                if page_token:
                    params["pageToken"] = page_token
                result = service.conferenceRecords().participants().list(**params).execute()
                participants.extend(result.get("participants", []))
                page_token = result.get("nextPageToken")
                if not page_token:
                    break
            roster = []
            for p in participants:
                p_name = p.get("name")
                signed_in = p.get("signedinUser") or {}
                anonymous = p.get("anonymousUser") or {}
                phone = p.get("phoneUser") or {}
                display_name = (
                    signed_in.get("displayName")
                    or anonymous.get("displayName")
                    or phone.get("displayName")
                )
                if not display_name and not p_name:
                    continue
                roster.append({
                    "participant_id": p_name,
                    "display_name": display_name,
                    "participant_type": "Signed-in user" if signed_in else ("Anonymous user" if anonymous else "Phone user"),
                    "first_join_time": p.get("earliestStartTime"),
                    "last_leave_time": p.get("latestEndTime"),
                })
            if roster:
                return roster
        except Exception:
            continue
    return []


@app.post("/recording/start")
async def start_recording_session(request: Request, authorization: str | None = Header(default=None)):
    body = await request.json()
    user_id, _variants, payload = require_user(request, authorization)
    meet_url = body.get("meet_url") or body.get("meetUrl") or ""
    meeting_id = (
        body.get("meeting_id")
        or body.get("meet_code")
        or body.get("conference_id")
        or body.get("event_id")
        or extract_meet_code(meet_url)
        or "ad-hoc-meeting"
    )
    aliases = []
    for value in (
        body.get("meeting_id"),
        body.get("meet_code"),
        body.get("conference_id"),
        body.get("event_id"),
        extract_meet_code(meet_url),
        extract_meet_code(meeting_id),
    ):
        if value and str(value) not in aliases:
            aliases.append(str(value))
    for value in body.get("meeting_aliases") or body.get("aliases") or []:
        if value and str(value) not in aliases:
            aliases.append(str(value))
    if body.get("conference_id"):
        conf_alias = f"conf-{body['conference_id']}"
        if conf_alias not in aliases:
            aliases.append(conf_alias)
    if str(meeting_id).startswith("conf-"):
        raw_conf = str(meeting_id)[5:]
        if raw_conf not in aliases:
            aliases.append(raw_conf)
    for alias in list(aliases):
        for expanded in _expand_meeting_aliases(alias):
            if expanded not in aliases:
                aliases.append(expanded)
    _register_meeting_aliases(*aliases)
    participants = body.get("participants") or body.get("participant_names") or []
    if not participants:
        participants = _fetch_participants_for_aliases(request, aliases)
    local_user = {
        "account_id": user_id,
        "email": body.get("local_user_email") or payload.get("email") or request.session.get("email", ""),
        "name": body.get("local_user_name") or payload.get("name") or request.session.get("name", ""),
    }
    session = session_manager.create_session(
        user_id=user_id,
        meeting_id=str(meeting_id),
        meet_url=meet_url,
        output_language=body.get("output_language", "original"),
        participants=participants,
        local_user=local_user,
        meeting_aliases=aliases,
    )
    await session.start()
    return {
        "session_id": session.session_id,
        "recording_id": session.recording_id,
        "meeting_id": session.meeting_id,
        "meeting_aliases": session.meeting_aliases,
        "status": session.status,
        "ws_url": f"/ws/extension/audio/{session.session_id}",
    }


@app.post("/recording/stop")
async def stop_recording_session(request: Request, authorization: str | None = Header(default=None)):
    body = await request.json()
    session_id = body.get("session_id")
    if not session_id:
        raise HTTPException(status_code=400, detail="session_id is required.")
    user_id, variants, _payload = require_user(request, authorization)
    session = session_manager.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Recording session not found.")
    if session.user_id not in variants:
        raise HTTPException(status_code=403, detail="Not authorized to stop this session.")
    if not session.participants or any(not p.get("last_leave_time") for p in session.participants):
        refreshed = _fetch_participants_for_aliases(request, session.meeting_aliases)
        if refreshed:
            session.participants = merge_participants(session.participants, refreshed)
    await session.stop()
    return {
        "session_id": session.session_id,
        "recording_id": session.recording_id,
        "meeting_id": session.meeting_id,
        "meeting_aliases": session.meeting_aliases,
        "status": session.status,
        "diarization_status": session.diarization_status,
        "segment_count": len(session._segments),
    }


@app.get("/recording/status/{session_id}")
def get_recording_status(session_id: str, authorization: str | None = Header(default=None)):
    payload = verify_extension_token(_extract_bearer_token(authorization))
    session = session_manager.get_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Recording session not found.")
    if session.user_id not in (payload["sub"], payload.get("email")):
        raise HTTPException(status_code=403, detail="Forbidden.")
    return {
        "session_id": session.session_id,
        "recording_id": session.recording_id,
        "meeting_id": session.meeting_id,
        "meeting_aliases": session.meeting_aliases,
        "status": session.status,
        "transcription_status": session.transcription_status,
        "mic_transcription_status": session.mic_transcription_status,
        "diarization_status": session.diarization_status,
        "persistence_status": session.persistence_status,
        "bytes_recorded": session.bytes_recorded,
        "mic_bytes_recorded": session.mic_bytes_recorded,
        "dropped_record_chunks": session.dropped_record_chunks,
        "segment_count": len(session._segments),
    }


async def _fetch_segments(meeting_id, variants):
    try:
        segments = await get_collection("transcript_segments").find(
            meeting_query(meeting_id, variants), {"_id": 0}
        ).sort([("offset_start", 1), ("start_time", 1), ("created_at", 1)]).to_list(length=None)
    except Exception as exc:
        raise db_error("loading transcript segments", exc)
    segments.sort(key=lambda seg: (
        seg.get("offset_start") if seg.get("offset_start") is not None else 0,
        seg.get("start_time") or "",
        seg.get("created_at") or "",
    ))
    return segments


@app.get("/meetings/{meeting_id}/transcript")
async def get_meeting_transcript(
    meeting_id: str,
    request: Request,
    scope: str = "full",
    limit: int | None = None,
    offset: int = 0,
    authorization: str | None = Header(default=None),
):
    _user_id, variants, _payload = require_user(request, authorization)
    segments = await _fetch_segments(meeting_id, variants)
    total = len(segments)
    if offset:
        segments = segments[max(0, offset):]
    if limit is not None:
        segments = segments[:max(0, limit)]
    return {
        "meeting_id": meeting_id,
        "scope": scope,
        "segments": segments,
        "total": total,
        "total_segments": total,
        "count": len(segments),
        "offset": offset,
        "limit": limit,
    }


@app.get("/transcripts")
async def list_transcripts(request: Request, authorization: str | None = Header(default=None)):
    _user_id, variants, _payload = require_user(request, authorization)
    try:
        segments = await get_collection("transcript_segments").find(
            {"user_id": {"$in": variants}}, {"_id": 0}
        ).sort([("offset_start", 1), ("created_at", 1)]).to_list(length=None)
    except Exception as exc:
        raise db_error("listing transcripts", exc)
    grouped = {}
    for seg in segments:
        key = seg.get("meeting_id") or "unknown"
        entry = grouped.setdefault(key, {
            "meeting_id": key,
            "meeting_aliases": seg.get("meeting_aliases") or [key],
            "segment_count": 0,
            "speakers": set(),
            "first_segment_at": seg.get("created_at"),
            "last_segment_at": seg.get("created_at"),
        })
        entry["segment_count"] += 1
        entry["speakers"].add(seg.get("speaker_id") or "UNKNOWN")
        entry["last_segment_at"] = seg.get("created_at")
    transcripts = []
    for entry in grouped.values():
        entry["speaker_count"] = len(entry.pop("speakers"))
        transcripts.append(entry)
    return {"transcripts": transcripts, "total": len(transcripts)}


@app.get("/meetings/{meeting_id}/speakers")
async def get_meeting_speakers(
    meeting_id: str,
    request: Request,
    limit: int | None = None,
    offset: int = 0,
    authorization: str | None = Header(default=None),
):
    _user_id, variants, _payload = require_user(request, authorization)
    try:
        speakers = await get_collection("speakers").find(
            meeting_query(meeting_id, variants), {"_id": 0}
        ).to_list(length=None)
        mappings = await get_collection("speaker_mappings").find(
            meeting_query(meeting_id, variants), {"_id": 0}
        ).to_list(length=None)
    except Exception as exc:
        raise db_error("loading speakers", exc)
    segments = await _fetch_segments(meeting_id, variants)
    by_id = {}
    for speaker in speakers:
        if speaker.get("speaker_id"):
            by_id[speaker["speaker_id"]] = dict(speaker)
    for seg in segments:
        speaker_id = seg.get("speaker_id") or seg.get("speaker") or "UNKNOWN"
        entry = by_id.setdefault(speaker_id, {
            "speaker_id": speaker_id,
            "meeting_id": meeting_id,
            "segment_count": 0,
            "total_speaking_duration": 0.0,
            "first_seen": seg.get("offset_start"),
            "last_seen": seg.get("offset_start"),
            "participant_id": seg.get("participant_id"),
            "participant_name": seg.get("participant_name"),
            "identity_status": seg.get("identity_status") or "UNKNOWN",
            "identity_confidence": seg.get("identity_confidence") or 0.0,
        })
        entry["segment_count"] = max(entry.get("segment_count") or 0, 0)
    counts = {}
    durations = {}
    for seg in segments:
        speaker_id = seg.get("speaker_id") or seg.get("speaker") or "UNKNOWN"
        counts[speaker_id] = counts.get(speaker_id, 0) + 1
        durations[speaker_id] = durations.get(speaker_id, 0.0) + max(
            0.0, float(seg.get("offset_end") or 0) - float(seg.get("offset_start") or 0)
        )
    for speaker_id, entry in by_id.items():
        if speaker_id in counts:
            entry["segment_count"] = counts[speaker_id]
            if not entry.get("total_speaking_duration"):
                entry["total_speaking_duration"] = round(durations[speaker_id], 3)
    for mapping in mappings:
        entry = by_id.setdefault(mapping["speaker_id"], {"speaker_id": mapping["speaker_id"], "meeting_id": meeting_id})
        entry.update({
            "participant_id": mapping.get("participant_id"),
            "participant_name": mapping.get("participant_name"),
            "identity_status": "CONFIRMED",
            "identity_confidence": 1.0,
        })
    result = sorted(by_id.values(), key=lambda item: item.get("speaker_id") or "")
    total = len(result)
    if offset:
        result = result[max(0, offset):]
    if limit is not None:
        result = result[:max(0, limit)]
    return {"meeting_id": meeting_id, "speakers": result, "total": total, "count": len(result)}


@app.get("/meetings/{meeting_id}/speakers/mappings")
async def get_speaker_mappings(
    meeting_id: str,
    request: Request,
    limit: int | None = None,
    offset: int = 0,
    authorization: str | None = Header(default=None),
):
    _user_id, variants, _payload = require_user(request, authorization)
    try:
        mappings = await get_collection("speaker_mappings").find(
            meeting_query(meeting_id, variants), {"_id": 0}
        ).to_list(length=None)
    except Exception as exc:
        raise db_error("loading speaker mappings", exc)
    mappings.sort(key=lambda item: item.get("speaker_id") or "")
    total = len(mappings)
    if offset:
        mappings = mappings[max(0, offset):]
    if limit is not None:
        mappings = mappings[:max(0, limit)]
    return {"meeting_id": meeting_id, "mappings": mappings, "total": total, "count": len(mappings)}


@app.post("/meetings/{meeting_id}/speakers/map")
async def map_speaker_to_participant(
    meeting_id: str,
    request: Request,
    authorization: str | None = Header(default=None),
):
    user_id, variants, _payload = require_user(request, authorization)
    body = await request.json()
    speaker_id = (body.get("speaker_id") or "").strip()
    action = (body.get("action") or "confirm").strip().lower()
    participant_id = body.get("participant_id")
    participant_name = body.get("participant_name")
    if not speaker_id:
        raise HTTPException(status_code=400, detail="speaker_id is required.")
    aliases = [meeting_id]
    for session in session_manager.sessions.values():
        if meeting_id in session.meeting_aliases or session.meeting_id == meeting_id:
            aliases = session.meeting_aliases
            session._manual_mappings[speaker_id] = {
                "speaker_id": speaker_id,
                "participant_id": participant_id or participant_name,
                "participant_name": participant_name or participant_id,
            } if action != "unmap" else session._manual_mappings.get(speaker_id, {})
            if action == "unmap":
                session._manual_mappings.pop(speaker_id, None)
            for seg in session._segments:
                if seg.get("speaker_id") == speaker_id:
                    seg["participant_id"] = None if action == "unmap" else (participant_id or participant_name)
                    seg["participant_name"] = None if action == "unmap" else (participant_name or participant_id)
                    seg["identity_status"] = "UNKNOWN" if action == "unmap" else "CONFIRMED"
                    seg["identity_confidence"] = 0.0 if action == "unmap" else 1.0
    try:
        if action == "unmap":
            await get_collection("speaker_mappings").delete_many(
                {**meeting_query(meeting_id, variants), "speaker_id": speaker_id}
            )
            await get_collection("transcript_segments").update_many(
                {**meeting_query(meeting_id, variants), "speaker_id": speaker_id},
                {"$set": {
                    "participant_id": None,
                    "participant_name": None,
                    "identity_status": "UNKNOWN",
                    "identity_confidence": 0.0,
                    "mapping_evidence": "unmapped_by_user",
                }},
            )
            await get_collection("speakers").update_many(
                {**meeting_query(meeting_id, variants), "speaker_id": speaker_id},
                {"$set": {
                    "participant_id": None,
                    "participant_name": None,
                    "identity_status": "UNKNOWN",
                    "identity_confidence": 0.0,
                }},
            )
            result = {
                "meeting_id": meeting_id,
                "speaker_id": speaker_id,
                "participant_id": None,
                "participant_name": None,
                "identity_status": "UNKNOWN",
                "identity_confidence": 0.0,
            }
        else:
            if not participant_name and not participant_id:
                raise HTTPException(status_code=400, detail="participant_id or participant_name is required.")
            result = {
                "meeting_id": meeting_id,
                "meeting_aliases": aliases,
                "user_id": user_id,
                "speaker_id": speaker_id,
                "participant_id": participant_id or participant_name,
                "participant_name": participant_name or participant_id,
                "identity_status": "CONFIRMED",
                "identity_confidence": 1.0,
                "mapping_evidence": "manual_confirmation",
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
            await get_collection("speaker_mappings").update_one(
                {"meeting_id": meeting_id, "user_id": user_id, "speaker_id": speaker_id},
                {"$set": dict(result)},
                upsert=True,
            )
            await get_collection("transcript_segments").update_many(
                {**meeting_query(meeting_id, variants), "speaker_id": speaker_id},
                {"$set": {
                    "participant_id": result["participant_id"],
                    "participant_name": result["participant_name"],
                    "identity_status": "CONFIRMED",
                    "identity_confidence": 1.0,
                    "mapping_evidence": "manual_confirmation",
                }},
            )
            await get_collection("speakers").update_one(
                {"meeting_id": meeting_id, "user_id": user_id, "speaker_id": speaker_id},
                {"$set": {
                    "meeting_id": meeting_id,
                    "meeting_aliases": aliases,
                    "user_id": user_id,
                    "speaker_id": speaker_id,
                    "participant_id": result["participant_id"],
                    "participant_name": result["participant_name"],
                    "identity_status": "CONFIRMED",
                    "identity_confidence": 1.0,
                }},
                upsert=True,
            )
    except HTTPException:
        raise
    except Exception as exc:
        raise db_error("saving speaker mapping", exc)
    await session_manager.broadcast_to_meeting(
        meeting_id,
        {
            "type": "speaker.mapped",
            "meeting_id": meeting_id,
            "speaker_id": speaker_id,
            "participant_id": result.get("participant_id"),
            "participant_name": result.get("participant_name"),
            "identity_status": result["identity_status"],
            "identity_confidence": result["identity_confidence"],
        },
        aliases=aliases,
    )
    return result


@app.get("/meetings/{meeting_id}/summary")
async def get_meeting_summary(
    meeting_id: str,
    request: Request,
    authorization: str | None = Header(default=None),
):
    _user_id, variants, _payload = require_user(request, authorization)
    try:
        docs = await get_collection("summaries").find(
            meeting_query(meeting_id, variants), {"_id": 0}
        ).to_list(length=None)
    except Exception as exc:
        raise db_error("loading summary", exc)
    if not docs:
        raise HTTPException(status_code=404, detail="No summary generated yet.")
    docs.sort(key=lambda doc: doc.get("generated_at") or "", reverse=True)
    return docs[0]


@app.post("/meetings/{meeting_id}/summary/generate")
@app.post("/meetings/{meeting_id}/summary/regenerate")
async def generate_meeting_summary_endpoint(
    meeting_id: str,
    request: Request,
    authorization: str | None = Header(default=None),
):
    import asyncio
    user_id, variants, _payload = require_user(request, authorization)
    is_regenerate = request.url.path.endswith("/regenerate")
    if not is_regenerate:
        try:
            docs = await get_collection("summaries").find(
                {**meeting_query(meeting_id, variants), "generation_status": "completed"},
                {"_id": 0},
            ).to_list(length=None)
        except Exception as exc:
            raise db_error("loading existing summary", exc)
        if docs:
            docs.sort(key=lambda doc: doc.get("generated_at") or "", reverse=True)
            return docs[0]
    segments = [seg for seg in await _fetch_segments(meeting_id, variants) if seg.get("is_final", True)]
    if not segments:
        raise HTTPException(status_code=400, detail="No finalized transcript segments available for this meeting yet.")
    try:
        summary = await asyncio.to_thread(generate_meeting_summary, meeting_id, segments)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    summary["user_id"] = user_id
    summary["meeting_aliases"] = list(dict.fromkeys(
        [meeting_id] + [alias for seg in segments for alias in (seg.get("meeting_aliases") or [])]
    ))
    try:
        await get_collection("summaries").update_one(
            {"meeting_id": meeting_id, "user_id": user_id},
            {"$set": dict(summary)},
            upsert=True,
        )
    except Exception as exc:
        raise db_error("saving summary", exc)
    return summary


@app.get("/recordings")
async def list_recordings(request: Request, authorization: str | None = Header(default=None)):
    _user_id, variants, _payload = require_user(request, authorization)
    try:
        items = await get_collection("recordings").find(
            {"user_id": {"$in": variants}}, {"_id": 0}
        ).to_list(length=None)
    except Exception as exc:
        raise db_error("listing recordings", exc)
    items.sort(key=lambda item: item.get("start_time") or "", reverse=True)
    return {"recordings": items, "total": len(items)}


async def _recording_file(recording_id, request, authorization, download):
    _user_id, variants, _payload = require_user(request, authorization)
    try:
        docs = await get_collection("recordings").find(
            {"recording_id": recording_id, "user_id": {"$in": variants}}, {"_id": 0}
        ).to_list(length=None)
    except Exception as exc:
        raise db_error("loading recording", exc)
    if not docs:
        raise HTTPException(status_code=404, detail="Recording not found.")
    path = docs[0].get("file_path") or docs[0].get("mic_file_path")
    if not path or not os.path.exists(path):
        raise HTTPException(status_code=404, detail="Recording audio file not found on disk.")
    return FileResponse(
        path,
        media_type="application/octet-stream",
        filename=f"{recording_id}.pcm" if download else None,
    )


@app.get("/recordings/{recording_id}/stream")
async def stream_recording(recording_id: str, request: Request, authorization: str | None = Header(default=None)):
    return await _recording_file(recording_id, request, authorization, download=False)


@app.get("/recordings/{recording_id}/download")
async def download_recording(recording_id: str, request: Request, authorization: str | None = Header(default=None)):
    return await _recording_file(recording_id, request, authorization, download=True)


@app.websocket("/ws/extension/audio/{session_id}")
async def extension_audio_ws(websocket: WebSocket, session_id: str, token: str = "", source: str = "tab"):
    if source not in ("tab", "mic"):
        await websocket.close(code=4002)
        return
    try:
        payload = verify_extension_token(token)
    except HTTPException:
        await websocket.close(code=4001)
        return
    session = session_manager.get_session(session_id)
    if not session or session.user_id not in (payload["sub"], payload.get("email")):
        await websocket.close(code=4003)
        return
    await websocket.accept()
    try:
        while True:
            data = await websocket.receive_bytes()
            if data:
                await session.handle_audio_chunk(data, source=source)
    except WebSocketDisconnect:
        await session.flush_source(source)
    except Exception as exc:
        await session._handle_error(f"Audio WebSocket ({source}) error: {exc}")


@app.websocket("/ws/meetings/{meeting_id}")
async def frontend_meeting_ws(websocket: WebSocket, meeting_id: str):
    await websocket.accept()
    for alias in _expand_meeting_aliases(meeting_id):
        session_manager.register_frontend_ws(alias, websocket)
    await websocket.send_json({"type": "connection.status", "status": "connected", "meeting_id": meeting_id})
    try:
        segments = await get_collection("transcript_segments").find(
            meeting_query(meeting_id), {"_id": 0}
        ).sort([("offset_start", 1), ("start_time", 1)]).to_list(length=None)
        segments.sort(key=lambda seg: (seg.get("offset_start") or 0, seg.get("start_time") or ""))
        for segment in segments:
            await websocket.send_json({"type": "transcript.final", "segment": segment, "replay": True})
        mappings = await get_collection("speaker_mappings").find(
            meeting_query(meeting_id), {"_id": 0}
        ).to_list(length=None)
        for mapping in mappings:
            await websocket.send_json({
                "type": "speaker.mapped",
                "meeting_id": meeting_id,
                "speaker_id": mapping.get("speaker_id"),
                "participant_id": mapping.get("participant_id"),
                "participant_name": mapping.get("participant_name"),
                "identity_status": mapping.get("identity_status") or "CONFIRMED",
                "identity_confidence": mapping.get("identity_confidence", 1.0),
                "replay": True,
            })
    except Exception as exc:
        await websocket.send_json({"type": "error", "message": f"Could not replay saved transcript: {exc}", "meeting_id": meeting_id})
    try:
        while True:
            message = await websocket.receive_text()
            if message.strip().lower() == "ping":
                await websocket.send_json({"type": "connection.status", "status": "connected", "meeting_id": meeting_id})
    except WebSocketDisconnect:
        session_manager.unregister_frontend_ws(meeting_id, websocket)
