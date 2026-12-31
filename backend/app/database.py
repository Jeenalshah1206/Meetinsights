import asyncio, copy, json, os, sqlite3, threading
try:
    from motor.motor_asyncio import AsyncIOMotorClient
except ImportError:
    AsyncIOMotorClient = None
_lock = threading.Lock()
_config = {"mongo_uri": None, "mongo_db": None, "sqlite_path": None, "configured": False}
_mongo_client = None
_mongo_db = None
_mongo_failed = False

def configure(mongo_uri=None, mongo_db=None, sqlite_path=None):
    global _mongo_client, _mongo_db, _mongo_failed
    with _lock:
        _config["mongo_uri"] = mongo_uri
        _config["mongo_db"] = mongo_db or os.getenv("MONGO_DB_NAME", "meetinsight_ai")
        _config["sqlite_path"] = sqlite_path or (os.getenv("SQLITE_PATH") or "").strip() or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "meetinsight.db")
        _config["configured"] = True
        _mongo_client = None
        _mongo_db = None
        _mongo_failed = False

def _ensure_configured():
    if not _config["configured"]:
        configure(mongo_uri=(os.getenv("MONGO_URI") or "").strip() or None)

def database_backend():
    _ensure_configured()
    if _config["mongo_uri"] and AsyncIOMotorClient is not None and not _mongo_failed:
        return "mongodb"
    return "sqlite"

def sqlite_path():
    _ensure_configured()
    return os.path.abspath(_config["sqlite_path"])

def _get_mongo_db():
    global _mongo_client, _mongo_db
    _ensure_configured()
    if not _config["mongo_uri"] or AsyncIOMotorClient is None or _mongo_failed:
        return None
    if _mongo_db is None:
        _mongo_client = AsyncIOMotorClient(_config["mongo_uri"], serverSelectionTimeoutMS=1500, connectTimeoutMS=1500)
        _mongo_db = _mongo_client[_config["mongo_db"]]
    return _mongo_db

def _matches(doc, filt):
    for key, expected in (filt or {}).items():
        if key == "$or":
            if not any(_matches(doc, sub) for sub in expected):
                return False
            continue
        if key == "$and":
            if not all(_matches(doc, sub) for sub in expected):
                return False
            continue
        actual = doc.get(key)
        if isinstance(expected, dict):
            for op, operand in expected.items():
                if op == "$in" and actual not in operand:
                    return False
                if op == "$nin" and actual in operand:
                    return False
                if op == "$ne" and actual == operand:
                    return False
                if op == "$exists" and bool(operand) != (key in doc):
                    return False
                if op not in ("$in", "$nin", "$ne", "$exists"):
                    return False
        elif isinstance(actual, list):
            if expected not in actual:
                return False
        elif actual != expected:
            return False
    return True

def _project(doc, projection):
    out = copy.deepcopy(doc)
    if projection:
        for key, include in projection.items():
            if not include:
                out.pop(key, None)
    else:
        out.pop("_id", None)
    return out

class _SqliteStore:
    def _connect(self):
        path = sqlite_path()
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        conn = sqlite3.connect(path, timeout=10)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("CREATE TABLE IF NOT EXISTS documents (collection TEXT NOT NULL, data TEXT NOT NULL)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_documents_collection ON documents(collection)")
        return conn

    def _rows(self, conn, collection):
        return conn.execute("SELECT rowid, data FROM documents WHERE collection = ? ORDER BY rowid", (collection,)).fetchall()

    def find(self, collection, filt, projection):
        with _lock:
            conn = self._connect()
            try:
                rows = self._rows(conn, collection)
            finally:
                conn.close()
        return [_project(json.loads(raw), projection) for _r, raw in rows if _matches(json.loads(raw), filt)]

    def update_one(self, collection, filt, update, upsert=False):
        set_fields = dict((update or {}).get("$set") or {})
        if not set_fields and update:
            set_fields = {k: v for k, v in update.items() if not k.startswith("$")}
        with _lock:
            conn = self._connect()
            try:
                for rowid, raw in self._rows(conn, collection):
                    doc = json.loads(raw)
                    if _matches(doc, filt):
                        doc.update(copy.deepcopy(set_fields))
                        conn.execute("UPDATE documents SET data = ? WHERE rowid = ?", (json.dumps(doc, ensure_ascii=False), rowid))
                        conn.commit()
                        return {"matched": 1, "modified": 1, "upserted": False}
                if upsert:
                    doc = {k: v for k, v in (filt or {}).items() if not isinstance(v, dict)}
                    doc.update(copy.deepcopy(set_fields))
                    conn.execute("INSERT INTO documents (collection, data) VALUES (?, ?)", (collection, json.dumps(doc, ensure_ascii=False)))
                    conn.commit()
                    return {"matched": 0, "modified": 0, "upserted": True}
                return {"matched": 0, "modified": 0, "upserted": False}
            finally:
                conn.close()

    def update_many(self, collection, filt, update):
        set_fields = dict((update or {}).get("$set") or {})
        count = 0
        with _lock:
            conn = self._connect()
            try:
                for rowid, raw in self._rows(conn, collection):
                    doc = json.loads(raw)
                    if _matches(doc, filt):
                        doc.update(copy.deepcopy(set_fields))
                        conn.execute("UPDATE documents SET data = ? WHERE rowid = ?", (json.dumps(doc, ensure_ascii=False), rowid))
                        count += 1
                conn.commit()
            finally:
                conn.close()
        return {"matched": count, "modified": count}

    def delete_one(self, collection, filt):
        with _lock:
            conn = self._connect()
            try:
                for rowid, raw in self._rows(conn, collection):
                    if _matches(json.loads(raw), filt):
                        conn.execute("DELETE FROM documents WHERE rowid = ?", (rowid,))
                        conn.commit()
                        return {"deleted": 1}
                return {"deleted": 0}
            finally:
                conn.close()

    def delete_many(self, collection, filt):
        count = 0
        with _lock:
            conn = self._connect()
            try:
                for rowid, raw in self._rows(conn, collection):
                    if _matches(json.loads(raw), filt):
                        conn.execute("DELETE FROM documents WHERE rowid = ?", (rowid,))
                        count += 1
                conn.commit()
            finally:
                conn.close()
        return {"deleted": count}

    def insert_one(self, collection, doc):
        with _lock:
            conn = self._connect()
            try:
                conn.execute("INSERT INTO documents (collection, data) VALUES (?, ?)", (collection, json.dumps(doc, ensure_ascii=False)))
                conn.commit()
            finally:
                conn.close()
        return {"inserted": 1}

_sqlite = _SqliteStore()

class _Cursor:
    def __init__(self, collection, filt, projection):
        self._collection = collection
        self._filt = filt or {}
        self._projection = projection
        self._sort = []

    def sort(self, key, direction=1):
        self._sort = list(key) if isinstance(key, (list, tuple)) else [(key, direction)]
        return self

    async def to_list(self, length=None):
        docs = await self._collection._find_docs(self._filt, self._projection)
        for key, direction in reversed(self._sort):
            docs.sort(key=lambda d, k=key: (d.get(k) is None, d.get(k)), reverse=direction < 0)
        return docs[:length] if length is not None else docs

    def __aiter__(self):
        self._pending = None
        return self

    async def __anext__(self):
        if self._pending is None:
            self._pending = iter(await self.to_list())
        try:
            return next(self._pending)
        except StopIteration:
            raise StopAsyncIteration

class Collection:
    def __init__(self, name):
        self.name = name

    async def _mongo_call(self, coro_factory):
        global _mongo_failed
        db = _get_mongo_db()
        if db is None:
            return None, False
        try:
            return await asyncio.wait_for(coro_factory(db[self.name]), timeout=3.0), True
        except Exception:
            _mongo_failed = True
            return None, False

    async def _find_docs(self, filt, projection):
        async def run(coll):
            return await coll.find(filt or {}, projection or {"_id": 0}).to_list(length=None)
        docs, ok = await self._mongo_call(run)
        if ok:
            return docs
        return await asyncio.to_thread(_sqlite.find, self.name, filt or {}, projection)

    def find(self, filt=None, projection=None):
        return _Cursor(self, filt or {}, projection)

    async def find_one(self, filt=None, projection=None):
        docs = await self._find_docs(filt or {}, projection)
        return docs[0] if docs else None

    async def update_one(self, filt, update, upsert=False):
        async def run(coll):
            res = await coll.update_one(filt, update, upsert=upsert)
            return {"matched": res.matched_count, "modified": res.modified_count, "upserted": res.upserted_id is not None}
        result, ok = await self._mongo_call(run)
        if ok:
            return result
        return await asyncio.to_thread(_sqlite.update_one, self.name, filt, update, upsert)

    async def update_many(self, filt, update):
        async def run(coll):
            res = await coll.update_many(filt, update)
            return {"matched": res.matched_count, "modified": res.modified_count}
        result, ok = await self._mongo_call(run)
        if ok:
            return result
        return await asyncio.to_thread(_sqlite.update_many, self.name, filt, update)

    async def delete_one(self, filt):
        async def run(coll):
            res = await coll.delete_one(filt)
            return {"deleted": res.deleted_count}
        result, ok = await self._mongo_call(run)
        if ok:
            return result
        return await asyncio.to_thread(_sqlite.delete_one, self.name, filt)

    async def delete_many(self, filt):
        async def run(coll):
            res = await coll.delete_many(filt)
            return {"deleted": res.deleted_count}
        result, ok = await self._mongo_call(run)
        if ok:
            return result
        return await asyncio.to_thread(_sqlite.delete_many, self.name, filt)

    async def insert_one(self, doc):
        async def run(coll):
            await coll.insert_one(copy.deepcopy(doc))
            return {"inserted": 1}
        result, ok = await self._mongo_call(run)
        if ok:
            return result
        return await asyncio.to_thread(_sqlite.insert_one, self.name, doc)

    async def create_index(self, *args, **kwargs):
        async def run(coll):
            return await coll.create_index(*args, **kwargs)
        result, ok = await self._mongo_call(run)
        return result if ok else None

def get_collection(name):
    _ensure_configured()
    return Collection(name)

def get_db():
    _ensure_configured()
    return _get_mongo_db()

async def check_mongo_health():
    db = _get_mongo_db()
    if db is None:
        return False
    try:
        await asyncio.wait_for(db.command("ping"), timeout=3.0)
        return True
    except Exception:
        return False

async def check_database_health():
    _ensure_configured()
    if _config["mongo_uri"]:
        if await check_mongo_health():
            return {"backend": "mongodb", "ok": True, "mongo_connected": True}
        return {"backend": "sqlite", "ok": True, "mongo_connected": False}
    try:
        await asyncio.to_thread(_sqlite.find, "_health", {}, None)
        return {"backend": "sqlite", "ok": True, "mongo_connected": False}
    except Exception:
        return {"backend": "sqlite", "ok": False, "mongo_connected": False}

async def ensure_indexes():
    _ensure_configured()
    if not _config["mongo_uri"]:
        await asyncio.to_thread(_sqlite.find, "_health", {}, None)
        return
    db = _get_mongo_db()
    if db is None:
        return
    specs = [
        ("meetings", [("meeting_id", 1), ("user_id", 1)], True),
        ("recording_sessions", [("session_id", 1)], True),
        ("recordings", [("recording_id", 1)], True),
        ("recordings", [("meeting_id", 1), ("user_id", 1)], False),
        ("transcript_segments", [("segment_id", 1)], True),
        ("transcript_segments", [("meeting_id", 1), ("user_id", 1), ("offset_start", 1)], False),
        ("speakers", [("meeting_id", 1), ("user_id", 1), ("speaker_id", 1)], True),
        ("speaker_mappings", [("meeting_id", 1), ("user_id", 1), ("speaker_id", 1)], True),
        ("summaries", [("meeting_id", 1), ("user_id", 1)], True),
    ]
    for name, keys, unique in specs:
        try:
            await asyncio.wait_for(db[name].create_index(keys, unique=unique), timeout=3.0)
        except Exception:
            pass
