import base64
import hashlib
import hmac
import json
import os
import time

from fastapi import HTTPException

TOKEN_TTL_SECONDS = 900


def _secret():
    return os.getenv("SESSION_SECRET") or "meetinsight-local-dev-secret-change-me"


def issue_extension_token(account_id, email=""):
    now = int(time.time())
    payload = {
        "sub": account_id,
        "email": email,
        "iat": now,
        "exp": now + TOKEN_TTL_SECONDS,
        "scope": "extension:audio",
    }
    payload_b64 = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    signature = hmac.new(_secret().encode(), payload_b64.encode(), hashlib.sha256).hexdigest()
    return {
        "token": f"{payload_b64}.{signature}",
        "expires_in": TOKEN_TTL_SECONDS,
        "expires_at": payload["exp"],
    }


def verify_extension_token(token):
    if not token or "." not in token:
        raise HTTPException(status_code=401, detail="Invalid extension token format.")
    try:
        payload_b64, signature = token.split(".", 1)
        expected = hmac.new(_secret().encode(), payload_b64.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(signature, expected):
            raise HTTPException(status_code=401, detail="Invalid extension token signature.")
        padding = "=" * (-len(payload_b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(payload_b64 + padding).decode())
        if payload.get("exp", 0) < int(time.time()):
            raise HTTPException(status_code=401, detail="Extension token expired.")
        return payload
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=401, detail="Malformed extension token.")
