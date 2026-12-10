"""School-scoped CBT API.

Authentication uses an opaque, database-backed session in an HttpOnly cookie.
The cookie value is never included in JSON responses; each request resolves the
session and current user/role from the database.
"""
import calendar
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from functools import wraps
import csv
import hashlib
import hmac
import io
import json
import math
import os
import secrets
import stat
import time
import tempfile
import re
import unicodedata
from urllib.parse import urlencode, urlsplit
import smtplib
import warnings
import zipfile
import zlib

from flask import Flask, jsonify, request, send_from_directory, make_response, g, redirect
from flask_cors import CORS
from flask_migrate import Migrate
from flask_sqlalchemy import SQLAlchemy
from PIL import Image, UnidentifiedImageError
from sqlalchemy import func, or_
from sqlalchemy.exc import SQLAlchemyError
from werkzeug.datastructures import FileStorage
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.utils import secure_filename

try:
    import cloudinary
    import cloudinary.uploader
    HAS_CLOUDINARY = True
    if os.environ.get("CLOUDINARY_CLOUD_NAME"):
        cloudinary.config(
            cloud_name=os.environ.get("CLOUDINARY_CLOUD_NAME"),
            api_key=os.environ.get("CLOUDINARY_API_KEY"),
            api_secret=os.environ.get("CLOUDINARY_API_SECRET"),
        )
except ImportError:
    HAS_CLOUDINARY = False


app = Flask(__name__)
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
app.config["SQLALCHEMY_DATABASE_URI"] = os.environ.get(
    "DATABASE_URL", f"sqlite:///{os.path.join(os.path.abspath(os.path.dirname(__file__)), 'examcore.db')}"
).replace("postgres://", "postgresql://", 1)
app.config["SESSION_COOKIE_NAME"] = os.environ.get(
    "SESSION_COOKIE_NAME", "school_admin_session")
is_production = (os.environ.get("APP_ENV") == "production" or
                 os.environ.get("VERCEL_ENV") == "production")
is_vercel = os.environ.get("VERCEL") == "1"
app.config["SESSION_COOKIE_SECURE"] = os.environ.get(
    "COOKIE_SECURE", "true" if is_production or is_vercel else "false"
).lower() == "true"
app.config["SESSION_COOKIE_SAMESITE"] = os.environ.get(
    "COOKIE_SAMESITE", "None" if is_production or is_vercel else "Lax"
)
app.config["SESSION_TTL_HOURS"] = int(
    os.environ.get("SESSION_TTL_HOURS", "24"))

# Public address of the React client. Used to send visitors who open the bare
# backend URL to the actual app, and as a CORS allowed origin.
DEFAULT_FRONTEND_URL = "https://cbt-app-lime.vercel.app"
FRONTEND_URL = (os.environ.get("FRONTEND_URL") or DEFAULT_FRONTEND_URL).strip()


def configured_frontend_origins(environment):
    origins = []
    for key in ("FRONTEND_ORIGINS", "ADMIN_FRONTEND_ORIGINS", "FRONTEND_ORIGIN"):
        origins.extend(
            origin.strip()
            for origin in environment.get(key, "").split(",")
            if origin.strip()
        )
    return list(dict.fromkeys(origins)) or [FRONTEND_URL]


FRONTEND_ORIGINS = configured_frontend_origins(os.environ)
CORS(app, resources={r"/api/*": {"origins": FRONTEND_ORIGINS}},
     supports_credentials=True, expose_headers=["Retry-After"])

db = SQLAlchemy(app)
migrate = Migrate(app, db)


def ensure_user_columns():
    """Add any missing columns to the users table so the app doesn't crash
    on deployments where the database schema hasn't been migrated yet.

    This runs at import time, so it must never raise: a cold start with an
    unreachable database or an empty schema should still boot the app.
    """
    try:
        inspector = db.inspect(db.engine)
        if not inspector.has_table("users"):
            return
        existing_cols = {col["name"] for col in inspector.get_columns("users")}

        missing = []
        if "username" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN username VARCHAR(80)')
        if "password" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN password VARCHAR(200)')
        if "profile_image" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN profile_image VARCHAR(1000)')
        if "school_id" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN school_id INTEGER')
        if "role" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN role VARCHAR(32)')
        if "class_id" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN class_id INTEGER')
        if "account_status" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN account_status VARCHAR(20)')
        if "last_seen_at" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN last_seen_at TIMESTAMP')
        if "subscription_plan" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN subscription_plan VARCHAR(16)')
        if "subscription_expires_at" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN subscription_expires_at TIMESTAMP')
        if "reset_token" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN reset_token VARCHAR(200)')
        if "reset_token_expires" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN reset_token_expires TIMESTAMP')
        if "reset_token_sent_at" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN reset_token_sent_at TIMESTAMP')
        if "email_change_pending" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN email_change_pending VARCHAR(120)')
        if "email_change_code_hash" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN email_change_code_hash VARCHAR(200)')
        if "email_change_expires" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN email_change_expires TIMESTAMP')
        if "email_change_sent_at" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN email_change_sent_at TIMESTAMP')
        if "email_change_code_attempts" not in existing_cols:
            missing.append('ALTER TABLE users ADD COLUMN email_change_code_attempts INTEGER DEFAULT 0')
        if "is_owner" not in existing_cols:
            # BOOLEAN DEFAULT FALSE is compatible with PostgreSQL and SQLite.
            missing.append('ALTER TABLE users ADD COLUMN is_owner BOOLEAN DEFAULT FALSE')

        if missing:
            with db.engine.connect() as conn:
                for stmt in missing:
                    try:
                        conn.execute(db.text(stmt))
                    except Exception:
                        # Fall back for dialect quirks (e.g. boolean default syntax)
                        if 'is_owner BOOLEAN' in stmt:
                            conn.execute(db.text('ALTER TABLE users ADD COLUMN is_owner BOOLEAN'))
                        else:
                            raise
                if "username" in " ".join(missing):
                    conn.execute(db.text("UPDATE users SET username = email WHERE username IS NULL OR username = ''"))
                conn.commit()
            app.logger.info("Added missing user columns: %s", ", ".join(missing))
    except Exception:
        app.logger.exception(
            "Could not verify the users table schema at startup; continuing.")


def ensure_question_columns():
    """Add study-management columns to questions without requiring a migration.

    Existing exam questions remain valid (topic stays NULL). This must never
    raise at startup.
    """
    try:
        inspector = db.inspect(db.engine)
        if not inspector.has_table("questions"):
            return
        existing_cols = {col["name"] for col in inspector.get_columns("questions")}
        if "topic" not in existing_cols:
            with db.engine.connect() as conn:
                conn.execute(db.text('ALTER TABLE questions ADD COLUMN topic VARCHAR(200)'))
                conn.commit()
            app.logger.info("Added missing question column: topic")
        if "updated_at" not in existing_cols:
            with db.engine.connect() as conn:
                conn.execute(db.text('ALTER TABLE questions ADD COLUMN updated_at TIMESTAMP'))
                conn.commit()
            app.logger.info("Added missing question column: updated_at")
    except Exception:
        app.logger.exception(
            "Could not verify the questions table schema at startup; continuing.")


def ensure_attempt_columns():
    """Add idempotency columns for offline synchronization."""
    try:
        inspector = db.inspect(db.engine)
        for table in ("results", "attempts"):
            if table not in inspector.get_table_names():
                continue
            existing = {col["name"] for col in inspector.get_columns(table)}
            if "client_attempt_id" not in existing:
                with db.engine.connect() as conn:
                    conn.execute(db.text(f"ALTER TABLE {table} ADD COLUMN client_attempt_id VARCHAR(120)"))
                    conn.commit()
                app.logger.info("Added missing column: %s.client_attempt_id", table)
    except Exception:
        app.logger.exception("Could not verify attempt columns; continuing.")


def ensure_novel_schema():
    """Create novel tables/columns safely without resetting existing data."""
    try:
        inspector = db.inspect(db.engine)
        existing = set(inspector.get_table_names())
        if not {"novels", "novel_chapters", "novel_questions", "novel_progress", "novel_attempts"}.issubset(existing):
            db.create_all()
            inspector = db.inspect(db.engine)
            existing = set(inspector.get_table_names())
        def add_col(table, col, ddl_sqlite, ddl_pg=None):
            if table not in existing:
                return
            cols = {c["name"] for c in inspector.get_columns(table)}
            if col in cols:
                return
            stmt = ddl_pg or ddl_sqlite
            try:
                with db.engine.begin() as conn:
                    conn.execute(db.text(stmt))
            except Exception:
                try:
                    with db.engine.begin() as conn:
                        conn.execute(db.text(ddl_sqlite))
                except Exception:
                    app.logger.exception("Could not add %s.%s; continuing.", table, col)
        add_col("novels", "pdf_enabled", "ALTER TABLE novels ADD COLUMN pdf_enabled BOOLEAN DEFAULT 0", "ALTER TABLE novels ADD COLUMN IF NOT EXISTS pdf_enabled BOOLEAN DEFAULT FALSE")
        add_col("novels", "published", "ALTER TABLE novels ADD COLUMN published BOOLEAN DEFAULT 0", "ALTER TABLE novels ADD COLUMN IF NOT EXISTS published BOOLEAN DEFAULT FALSE")
        add_col("novels", "download_size", "ALTER TABLE novels ADD COLUMN download_size INTEGER", "ALTER TABLE novels ADD COLUMN IF NOT EXISTS download_size INTEGER")
        add_col("novels", "updated_at", "ALTER TABLE novels ADD COLUMN updated_at TIMESTAMP", "ALTER TABLE novels ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP")
        add_col("novels", "school_id", "ALTER TABLE novels ADD COLUMN school_id INTEGER", "ALTER TABLE novels ADD COLUMN IF NOT EXISTS school_id INTEGER")
        add_col("novels", "cover_path", "ALTER TABLE novels ADD COLUMN cover_path VARCHAR(1000)", "ALTER TABLE novels ADD COLUMN IF NOT EXISTS cover_path VARCHAR(1000)")
        add_col("novels", "pdf_path", "ALTER TABLE novels ADD COLUMN pdf_path VARCHAR(1000)", "ALTER TABLE novels ADD COLUMN IF NOT EXISTS pdf_path VARCHAR(1000)")
        add_col("novel_chapters", "position", "ALTER TABLE novel_chapters ADD COLUMN position INTEGER DEFAULT 0", "ALTER TABLE novel_chapters ADD COLUMN IF NOT EXISTS position INTEGER DEFAULT 0")
        add_col("novel_progress", "reading_position", "ALTER TABLE novel_progress ADD COLUMN reading_position INTEGER DEFAULT 0", "ALTER TABLE novel_progress ADD COLUMN IF NOT EXISTS reading_position INTEGER DEFAULT 0")
        add_col("novel_progress", "chapter_id", "ALTER TABLE novel_progress ADD COLUMN chapter_id INTEGER", "ALTER TABLE novel_progress ADD COLUMN IF NOT EXISTS chapter_id INTEGER")
    except Exception:
        app.logger.exception("Could not verify novel schema at startup; continuing.")



def ensure_question_year_integrity():
    """Report questions with missing/invalid years. Never invent or delete data."""
    try:
        inspector = db.inspect(db.engine)
        if "questions" not in inspector.get_table_names():
            return
        rows = db.session.execute(db.text(
            'SELECT id, "examId", "examType", subject, year FROM questions '
            "WHERE year IS NULL OR trim(cast(year as text)) = '' "
            'OR cast(year as integer) < 1000 OR cast(year as integer) > 9999'
        )).fetchall()
        if rows:
            sample = [{"id": r[0], "examId": r[1], "examType": r[2], "subject": r[3], "year": r[4]} for r in rows[:100]]
            app.logger.error(
                "Question year integrity: %s question(s) have missing/invalid four-digit years and require manual correction (no years invented). Sample: %s",
                len(rows), sample,
            )
        else:
            total = db.session.execute(db.text('SELECT COUNT(*) FROM questions')).scalar() or 0
            app.logger.info("Question year integrity: all %s question(s) have valid four-digit years.", total)
    except Exception:
        app.logger.exception("Could not verify question year integrity")


def ensure_subject_renames():
    """Idempotently rename legacy subjects, preserving records and avoiding duplicates."""
    renames = {
        "Financial Accounting": "Principles of Accounting",
        "Computer Studies": "Computer Science",
    }
    try:
        inspector = db.inspect(db.engine)
        tables = set(inspector.get_table_names())

        if "exam_subjects" in tables:
            for old, new in renames.items():
                old_rows = ExamSubject.query.filter(func.lower(ExamSubject.name) == old.lower()).all()
                for row in old_rows:
                    existing = ExamSubject.query.filter(
                        ExamSubject.exam_id == row.exam_id,
                        func.lower(ExamSubject.name) == new.lower(),
                        ExamSubject.id != row.id,
                    ).first()
                    if existing:
                        db.session.delete(row)
                    else:
                        row.name = new

        if "questions" in tables:
            for old, new in renames.items():
                Question.query.filter(func.lower(Question.subject) == old.lower()).update(
                    {Question.subject: new}, synchronize_session=False
                )

        if "exams" in tables:
            exams = Exam.query.all()
            for exam in exams:
                if not exam.subject:
                    continue
                parts = [p.strip() for p in str(exam.subject).split(",") if p.strip()]
                changed = False
                out = []
                seen = set()
                for part in parts:
                    replacement = part
                    for old, new in renames.items():
                        if part.lower() == old.lower():
                            replacement = new
                            changed = True
                            break
                    key = replacement.lower()
                    if key in seen:
                        changed = True
                        continue
                    seen.add(key)
                    out.append(replacement)
                if changed:
                    exam.subject = ",".join(out)

        db.session.commit()
    except Exception:
        db.session.rollback()
        app.logger.exception("Could not apply subject renames; continuing.")


# Run once at import time so login and other routes don't 500 on missing columns.
with app.app_context():
    ensure_user_columns()
    ensure_question_columns()
    ensure_attempt_columns()
    ensure_novel_schema()

BASEDIR = os.path.abspath(os.path.dirname(__file__))
is_serverless = is_vercel or bool(os.environ.get("AWS_LAMBDA_FUNCTION_NAME"))
UPLOAD_FOLDER = os.environ.get("UPLOAD_FOLDER") or os.path.join(
    tempfile.gettempdir() if is_serverless else BASEDIR,
    "examcore-uploads" if is_serverless else "uploads",
)
QUESTION_STORAGE_IS_PERSISTENT = not is_serverless or bool(
    os.environ.get("UPLOAD_FOLDER"))
AVATAR_FOLDER = os.path.join(UPLOAD_FOLDER, "avatars")
QUESTION_FOLDER = os.path.join(UPLOAD_FOLDER, "questions")
NOVEL_COVER_FOLDER = os.path.join(UPLOAD_FOLDER, "novel_covers")
NOVEL_PDF_FOLDER = os.path.join(UPLOAD_FOLDER, "novel_pdfs")
os.makedirs(AVATAR_FOLDER, exist_ok=True)
os.makedirs(QUESTION_FOLDER, exist_ok=True)
os.makedirs(NOVEL_COVER_FOLDER, exist_ok=True)
os.makedirs(NOVEL_PDF_FOLDER, exist_ok=True)
ALLOWED_EXTENSIONS = {"png", "jpg", "jpeg", "gif", "webp", "jfif"}
NOVEL_IMAGE_EXTENSIONS = {"png", "jpg", "jpeg", "webp", "gif"}
NOVEL_PDF_EXTENSIONS = {"pdf"}
MAX_NOVEL_COVER_BYTES = 10 * 1024 * 1024
MAX_NOVEL_PDF_BYTES = 60 * 1024 * 1024
MAX_QUESTION_ARCHIVE_BYTES = 25 * 1024 * 1024
MAX_QUESTION_ARCHIVE_TOTAL_BYTES = 50 * 1024 * 1024
MAX_QUESTION_CSV_BYTES = 5 * 1024 * 1024
MAX_QUESTION_IMAGE_BYTES = 10 * 1024 * 1024
MAX_QUESTION_IMPORT_IMAGES = 50
MAX_QUESTION_IMPORT_IMAGE_TOTAL_BYTES = 50 * 1024 * 1024
MAX_QUESTION_IMPORT_REQUEST_BYTES = 56 * 1024 * 1024
MAX_QUESTION_IMAGE_PIXELS = 16_000_000
MAX_QUESTION_README_BYTES = 128 * 1024
MAX_QUESTION_IMPORT_ROWS = 500
QUESTION_IMPORT_IMAGE_EXTENSIONS = {"png", "jpg", "jpeg", "webp"}
app.config["MAX_CONTENT_LENGTH"] = MAX_QUESTION_IMPORT_REQUEST_BYTES
VALID_ROLES = {"school_admin", "teacher", "exam_officer", "student", "owner"}
ADMIN_ROLES = {"school_admin", "teacher", "exam_officer"}
OWNER_EMAIL = "l76270890@gmail.com"
# The only subscription plans offered by the app. Amounts are in the smallest
# currency unit (kobo) because Paystack expects kobo; prices are naira for
# display. Each plan maps to a Paystack payment page named after the plan id:
# PAYSTACK_QUARTERLY_PAYMENT_URL and PAYSTACK_SEMIANNUAL_PAYMENT_URL.
SUBSCRIPTION_PLANS = {
    "quarterly": {"amount": 180000, "price": 1800, "duration_months": 3, "label": "3 Months"},
    "semiannual": {"amount": 340000, "price": 3400, "duration_months": 6, "label": "6 Months"},
}

# Feature flag: the subscription system is temporarily hidden/inactive for all
# users. When False, subscription expiry is never enforced and no student is
# blocked for lacking an active subscription. Every subscription table, plan,
# price, Paystack route and helper below is preserved untouched; set the
# SUBSCRIPTIONS_ENABLED environment variable to "1" (or flip this default) to
# reactivate the whole system with no other code changes.
SUBSCRIPTIONS_ENABLED = os.environ.get("SUBSCRIPTIONS_ENABLED", "0").strip().lower() in (
    "1",
    "true",
    "yes",
    "on",
)


def utcnow():
    return datetime.utcnow()


def iso_utc(value):
    return value.isoformat(timespec="seconds") + "Z" if value else None


def is_owner_account(user):
    if not user:
        return False
    email = (getattr(user, "email", None) or "").strip().lower()
    return bool(getattr(user, "is_owner", False) or getattr(user, "role", None) == "owner" or email == OWNER_EMAIL)


# In-memory rate limiting for owner PIN activation (per app process). Best-effort
# protection against repeated incorrect PIN attempts without exposing PIN details.
_owner_pin_attempts = {}
OWNER_PIN_MAX_FAILURES = 5
OWNER_PIN_WINDOW_SECONDS = 15 * 60
OWNER_PIN_LOCK_SECONDS = 15 * 60


def _owner_pin_state(key, now_ts=None):
    now_ts = now_ts if now_ts is not None else time.time()
    state = _owner_pin_attempts.get(key)
    if not state:
        return None
    if state.get("locked_until", 0) > now_ts:
        return state
    if now_ts - state.get("window_start", 0) > OWNER_PIN_WINDOW_SECONDS:
        _owner_pin_attempts.pop(key, None)
        return None
    return state


def owner_pin_locked(key, now_ts=None):
    state = _owner_pin_state(key, now_ts)
    return bool(state and state.get("locked_until", 0) > (now_ts if now_ts is not None else time.time()))


def register_owner_pin_failure(key, now_ts=None):
    now_ts = now_ts if now_ts is not None else time.time()
    state = _owner_pin_state(key, now_ts) or {"window_start": now_ts, "failures": 0, "locked_until": 0}
    if state.get("locked_until", 0) > now_ts:
        _owner_pin_attempts[key] = state
        return state
    state["failures"] = int(state.get("failures", 0)) + 1
    if state["failures"] >= OWNER_PIN_MAX_FAILURES:
        state["locked_until"] = now_ts + OWNER_PIN_LOCK_SECONDS
    _owner_pin_attempts[key] = state
    return state


def clear_owner_pin_failures(key):
    _owner_pin_attempts.pop(key, None)


def ensure_owner_access():
    """Grant permanent owner access to the configured owner account if it exists.

    Upgrades the existing account in place (no duplicate, no password change) and
    keeps the record authorized across logins. This must never raise at startup.
    """
    try:
        inspector = db.inspect(db.engine)
        if not inspector.has_table("users"):
            return
        existing_cols = {col["name"] for col in inspector.get_columns("users")}
        if "is_owner" not in existing_cols:
            return
        user = User.query.filter(func.lower(User.email) == OWNER_EMAIL).first()
        if not user:
            return
        changed = False
        if getattr(user, "is_owner", False) is not True:
            user.is_owner = True
            changed = True
        if getattr(user, "role", None) != "owner":
            user.role = "owner"
            changed = True
        if getattr(user, "account_status", None) != "active":
            user.account_status = "active"
            changed = True
        if changed:
            db.session.commit()
            app.logger.info("Owner access ensured for configured owner account.")
    except Exception:
        db.session.rollback()
        app.logger.exception("Could not ensure owner access at startup; continuing.")


def parse_scheduled_at(value):
    if value is None:
        return None, None
    if not isinstance(value, str) or not value.strip():
        return None, "scheduledAt must be an ISO 8601 date or datetime."
    try:
        scheduled_at = datetime.fromisoformat(
            value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None, "scheduledAt must be an ISO 8601 date or datetime."
    if scheduled_at.tzinfo is not None:
        scheduled_at = scheduled_at.astimezone(
            timezone.utc).replace(tzinfo=None)
    return scheduled_at, None


def allowed_file(filename):
    return "." in filename and filename.rsplit(".", 1)[1].lower() in ALLOWED_EXTENSIONS


def valid_question_import_image(filename, contents):
    extension = filename.rsplit(".", 1)[1].lower() if "." in filename else ""
    expected_format = {
        "png": "PNG",
        "jpg": "JPEG",
        "jpeg": "JPEG",
        "webp": "WEBP",
    }.get(extension)
    if expected_format is None:
        return False

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(contents)) as image:
                if (image.format != expected_format or image.width <= 0
                        or image.height <= 0
                        or image.width * image.height > MAX_QUESTION_IMAGE_PIXELS):
                    return False
                image.load()
        return True
    except (UnidentifiedImageError, OSError, ValueError,
            Image.DecompressionBombError, Image.DecompressionBombWarning):
        return False


def normalize_question_image_filename(filename):
    if not isinstance(filename, str) or "\x00" in filename:
        return None
    normalized_name = unicodedata.normalize(
        "NFKC", filename).replace("\\", "/")
    basename = normalized_name.rsplit("/", 1)[-1].strip()
    stem, extension = os.path.splitext(basename)
    extension = extension.lstrip(".").strip().casefold()
    stem = " ".join(stem.split()).strip().casefold()
    if (not stem or extension not in QUESTION_IMPORT_IMAGE_EXTENSIONS
            or not secure_filename(basename)):
        return None
    return f"{stem}.{extension}"


def read_question_import_upload(csv_file, image_files):
    csv_contents = csv_file.read(MAX_QUESTION_CSV_BYTES + 1)
    if len(csv_contents) > MAX_QUESTION_CSV_BYTES:
        return None, None, "questions.csv must be 5 MB or smaller.", 413
    if len(image_files) > MAX_QUESTION_IMPORT_IMAGES:
        return None, None, "Upload at most 50 images per import.", 400

    images = {}
    normalized_names = {}
    total_image_bytes = 0
    for image_file in image_files:
        if not image_file or not image_file.filename:
            continue
        image_contents = image_file.read(MAX_QUESTION_IMAGE_BYTES + 1)
        if len(image_contents) > MAX_QUESTION_IMAGE_BYTES:
            return None, None, f"Image {secure_filename(image_file.filename)} must be 10 MB or smaller.", 413
        total_image_bytes += len(image_contents)
        if total_image_bytes > MAX_QUESTION_IMPORT_IMAGE_TOTAL_BYTES:
            return None, None, "Uploaded images must total 50 MB or less.", 413

        filename_key = normalize_question_image_filename(image_file.filename)
        if filename_key is None:
            return None, None, f"Image {secure_filename(image_file.filename) or 'upload'} must have a PNG, JPG, JPEG, or WEBP filename.", 400
        previous_name = normalized_names.get(filename_key)
        if previous_name is not None:
            return None, None, f"Uploaded images {previous_name} and {image_file.filename} have duplicate or ambiguous filenames.", 400
        if not valid_question_import_image(filename_key, image_contents):
            return None, None, f"Image {secure_filename(image_file.filename)} is not a valid PNG, JPG, JPEG, or WEBP file.", 400
        normalized_names[filename_key] = image_file.filename
        images[image_file.filename] = image_contents

    return csv_contents, images, None, None


def upload_to_cloudinary(file, folder):
    if HAS_CLOUDINARY and os.environ.get("CLOUDINARY_CLOUD_NAME"):
        try:
            result = cloudinary.uploader.upload(file, folder=folder)
            return result["secure_url"]
        except Exception:
            app.logger.exception("Cloud image upload failed")
    return None


def get_image_url(path):
    if not path:
        return None
    if isinstance(path, str) and path.startswith(("http://", "https://", "/")):
        return path
    return f"/uploads/{path}"


def store_question_image(file):
    if HAS_CLOUDINARY and os.environ.get("CLOUDINARY_CLOUD_NAME"):
        cloud_url = upload_to_cloudinary(file, "cbt-questions")
        if cloud_url:
            return cloud_url, None
        return None, "Cloudinary image upload failed. Check the Cloudinary configuration and try again."

    if not QUESTION_STORAGE_IS_PERSISTENT:
        return None, "Permanent image storage is unavailable. Configure Cloudinary or set UPLOAD_FOLDER to a persistent volume."

    original_name = file.filename.replace("\\", "/").rsplit("/", 1)[-1]
    filename = f"q_{secrets.token_hex(12)}_{secure_filename(original_name)}"
    try:
        file.save(os.path.join(QUESTION_FOLDER, filename))
    except OSError:
        app.logger.exception("Question image could not be saved")
        return None, "Question image could not be saved to permanent storage."
    return f"questions/{filename}", None


def store_novel_file(file, folder_name, cloud_folder, local_dir, allowed_exts, kind_label, max_bytes=25 * 1024 * 1024):
    if not file or not file.filename:
        return None, f"No {kind_label} file was provided."
    ext = file.filename.rsplit(".", 1)[1].lower() if "." in file.filename else ""
    if ext not in allowed_exts:
        return None, f"Invalid {kind_label} file type."
    file.seek(0, os.SEEK_END)
    size = file.tell()
    file.seek(0)
    if size > max_bytes:
        return None, f"{kind_label} file is too large."
    cloud_url = None
    if ext != "pdf":
        cloud_url = upload_to_cloudinary(file, cloud_folder)
    elif HAS_CLOUDINARY and os.environ.get("CLOUDINARY_CLOUD_NAME"):
        try:
            file.seek(0)
            result = cloudinary.uploader.upload(file, folder=cloud_folder, resource_type="raw")
            cloud_url = result.get("secure_url")
        except Exception:
            app.logger.exception("Cloud novel upload failed")
            cloud_url = None
            file.seek(0)
    if cloud_url:
        return cloud_url, None
    if not QUESTION_STORAGE_IS_PERSISTENT:
        return None, "Permanent file storage is unavailable. Configure Cloudinary or set UPLOAD_FOLDER to a persistent volume."
    original_name = file.filename.replace("\\", "/").rsplit("/", 1)[-1]
    filename = f"novel_{secrets.token_hex(12)}_{secure_filename(original_name)}"
    try:
        file.save(os.path.join(local_dir, filename))
    except OSError:
        app.logger.exception("Novel file could not be saved")
        return None, f"{kind_label} file could not be saved to permanent storage."
    return f"{folder_name}/{filename}", None

def cloudinary_public_id_from_url(path):
    if not isinstance(path, str) or not path.startswith(("http://", "https://")):
        return None
    parsed = urlsplit(path)
    if "cloudinary.com" not in (parsed.netloc or ""):
        return None
    parts = [part for part in (parsed.path or "").strip("/").split("/") if part]
    try:
        upload_index = parts.index("upload")
    except ValueError:
        return None
    public_parts = parts[upload_index + 1:]
    if public_parts and re.fullmatch(r"v\d+", public_parts[0]):
        public_parts = public_parts[1:]
    if not public_parts:
        return None
    public_id = "/".join(public_parts)
    if "." in public_id:
        public_id = public_id.rsplit(".", 1)[0]
    return public_id or None


def remove_stored_file(path):
    if not path:
        return
    if str(path).startswith(("http://", "https://")):
        if ("cloudinary.com" in str(path)
                and HAS_CLOUDINARY
                and os.environ.get("CLOUDINARY_CLOUD_NAME")):
            try:
                # Avoid deleting an asset that is still referenced by another question.
                if Question.query.filter_by(image_path=path).count() > 0:
                    return
                public_id = cloudinary_public_id_from_url(path)
                if public_id:
                    cloudinary.uploader.destroy(public_id)
            except Exception:
                app.logger.exception("Could not remove Cloudinary image: %s", path)
        return
    base = os.path.abspath(UPLOAD_FOLDER)
    stored_path = os.path.abspath(os.path.join(UPLOAD_FOLDER, path))
    try:
        if os.path.commonpath((base, stored_path)) != base:
            return
    except Exception:
        return
    try:
        os.remove(stored_path)
    except FileNotFoundError:
        pass
    except OSError:
        app.logger.exception("Could not remove stored file: %s", path)

def novel_question_to_dict(q):
    opts = q.options or {}
    if isinstance(opts, dict):
        options_list = [opts.get("A", ""), opts.get("B", ""), opts.get("C", ""), opts.get("D", "")]
    elif isinstance(opts, list):
        options_list = (list(opts) + ["", "", "", ""])[:4]
    else:
        options_list = ["", "", "", ""]
    ans = str(q.answer or "").strip().upper()
    ans_idx = {"A": 0, "B": 1, "C": 2, "D": 3}.get(ans, -1)
    return {
        "id": f"novel-{q.novel_id}-{q.id}",
        "questionId": q.id,
        "novelId": q.novel_id,
        "question": q.question,
        "options": options_list,
        "answer": ans_idx,
        "correctAnswer": ans,
        "explanation": q.explanation or "",
        "imageUrl": get_image_url(q.image_path),
        "topic": q.topic or "",
        "subject": "Novel",
    }

def novel_accessible_to_user(novel, user):
    if not novel or not getattr(novel, "published", False):
        return False
    school_id = getattr(novel, "school_id", None)
    user_school = getattr(user, "school_id", None)
    return school_id is None or (user_school is not None and school_id == user_school)

def novel_to_dict(novel, include_chapters=False, include_questions=False, progress=None):
    try:
        chapters = NovelChapter.query.filter_by(novel_id=novel.id).order_by(NovelChapter.position.asc(), NovelChapter.id.asc()).all()
    except Exception:
        chapters = []
    try:
        questions_count = NovelQuestion.query.filter_by(novel_id=novel.id).count()
    except Exception:
        questions_count = 0
    raw_completed = (progress.completed_chapters if progress and isinstance(getattr(progress, "completed_chapters", None), list) else []) or []
    completed = []
    for x in raw_completed:
        try:
            completed.append(int(x))
        except Exception:
            pass
    total_ch = len(chapters)
    completed_set = {c for c in completed if any(ch.id == c for ch in chapters)} if chapters else set(completed)
    pct = int(round((len(completed_set) / total_ch) * 100)) if total_ch else 0
    cover_path = getattr(novel, "cover_path", None)
    pdf_path = getattr(novel, "pdf_path", None)
    pdf_enabled = bool(getattr(novel, "pdf_enabled", False) and pdf_path)
    updated = getattr(novel, "updated_at", None) or getattr(novel, "created_at", None)
    data = {
        "id": novel.id,
        "title": getattr(novel, "title", "") or "",
        "author": getattr(novel, "author", "") or "",
        "description": getattr(novel, "description", "") or "",
        "category": (getattr(novel, "category", "") or "").upper() or "JAMB",
        "coverUrl": get_image_url(cover_path),
        "pdfUrl": get_image_url(pdf_path) if pdf_enabled else None,
        "hasPdf": bool(pdf_path),
        "pdfEnabled": pdf_enabled,
        "published": bool(getattr(novel, "published", False)),
        "chapterCount": total_ch,
        "questionCount": questions_count,
        "downloadSize": getattr(novel, "download_size", None),
        "updatedAt": iso_utc(updated) if updated else None,
        "progress": {
            "chapterId": getattr(progress, "chapter_id", None) if progress else None,
            "readingPosition": max(0, int(getattr(progress, "reading_position", 0) or 0)) if progress else 0,
            "completedChapters": list(completed_set),
            "bookmarks": (getattr(progress, "bookmarks", None) if progress and isinstance(getattr(progress, "bookmarks", None), list) else []) or [],
            "percent": pct,
            "lastReadAt": iso_utc(getattr(progress, "last_read_at", None)) if progress and getattr(progress, "last_read_at", None) else None,
        } if progress is not None else None,
    }
    if include_chapters:
        data["chapters"] = [{"id": c.id, "novelId": c.novel_id, "title": getattr(c, "title", "") or "", "content": getattr(c, "content", "") or "", "position": getattr(c, "position", 0) or 0, "updatedAt": iso_utc(getattr(c, "updated_at", None)) if getattr(c, "updated_at", None) else None} for c in chapters]
    if include_questions:
        try:
            qs = NovelQuestion.query.filter_by(novel_id=novel.id).order_by(NovelQuestion.id.asc()).all()
            data["questions"] = [novel_question_to_dict(q) for q in qs]
        except Exception:
            data["questions"] = []
    return data



def remove_stored_question_images(image_paths):
    question_folder = os.path.abspath(QUESTION_FOLDER)
    for image_path in image_paths:
        if not image_path or image_path.startswith(("http://", "https://")):
            continue
        stored_path = os.path.abspath(os.path.join(UPLOAD_FOLDER, image_path))
        if os.path.commonpath((question_folder, stored_path)) != question_folder:
            continue
        try:
            os.remove(stored_path)
        except FileNotFoundError:
            pass
        except OSError:
            app.logger.exception("Could not remove an unused question image")


def read_question_import_archive(file):
    archive_data = file.read(MAX_QUESTION_ARCHIVE_BYTES + 1)
    if len(archive_data) > MAX_QUESTION_ARCHIVE_BYTES:
        return None, None, "ZIP files must be 25 MB or smaller.", 413

    try:
        with zipfile.ZipFile(io.BytesIO(archive_data)) as archive:
            members = archive.infolist()
            if len(members) > MAX_QUESTION_IMPORT_ROWS + 3:
                return None, None, "The ZIP contains too many files.", 400
            if sum(member.file_size for member in members) > MAX_QUESTION_ARCHIVE_TOTAL_BYTES:
                return None, None, "The uncompressed ZIP contents exceed 50 MB.", 400

            csv_info = None
            image_infos = {}
            seen_names = set()
            for member in members:
                name = member.filename
                if (not name or "\\" in name or name.startswith("/") or
                        any(part in {"", ".", ".."} for part in name.rstrip("/").split("/"))):
                    return None, None, "The ZIP contains an invalid file path.", 400
                if name in seen_names:
                    return None, None, f"The ZIP contains a duplicate path: {name}.", 400
                seen_names.add(name)

                unix_mode = member.external_attr >> 16
                if stat.S_ISLNK(unix_mode) or member.flag_bits & 0x1:
                    return None, None, "The ZIP cannot contain links or encrypted files.", 400
                if member.is_dir():
                    if name != "images/":
                        return None, None, "Only the images/ directory is allowed in the ZIP.", 400
                    continue
                if name == "README.txt":
                    if member.file_size > MAX_QUESTION_README_BYTES:
                        return None, None, "README.txt must be 128 KB or smaller.", 400
                    continue
                if name.lower() == "questions.csv":
                    if name != "questions.csv" or csv_info is not None:
                        return None, None, "The ZIP must contain one root-level questions.csv file.", 400
                    if member.file_size > MAX_QUESTION_CSV_BYTES:
                        return None, None, "questions.csv must be 5 MB or smaller.", 400
                    csv_info = member
                    continue
                if name.startswith("images/") and name.count("/") == 1:
                    filename = name[len("images/"):]
                    extension = filename.rsplit(
                        ".", 1)[1].lower() if "." in filename else ""
                    if not filename or extension not in QUESTION_IMPORT_IMAGE_EXTENSIONS:
                        return None, None, f"Image {name} must be a PNG, JPG, JPEG, or WEBP file.", 400
                    if member.file_size > MAX_QUESTION_IMAGE_BYTES:
                        return None, None, f"Image {filename} must be 10 MB or smaller.", 400
                    image_infos[name] = member
                    continue
                return None, None, f"Unsupported file in ZIP: {name}.", 400

            if csv_info is None:
                return None, None, "The ZIP must contain a root-level questions.csv file.", 400
            if len(image_infos) > MAX_QUESTION_IMPORT_ROWS:
                return None, None, "The ZIP can contain at most 500 question images.", 400

            expanded_size = 0

            def read_member(member, limit):
                nonlocal expanded_size
                with archive.open(member) as stream:
                    contents = stream.read(limit + 1)
                if len(contents) > limit:
                    return None, "A ZIP file exceeds its allowed size."
                expanded_size += len(contents)
                if expanded_size > MAX_QUESTION_ARCHIVE_TOTAL_BYTES:
                    return None, "The uncompressed ZIP contents exceed 50 MB."
                if len(contents) != member.file_size:
                    return None, "A ZIP file has an invalid declared size."
                return contents, None

            csv_data, error = read_member(csv_info, MAX_QUESTION_CSV_BYTES)
            if error:
                return None, None, error, 400
            images = {}
            for name, member in image_infos.items():
                image_data, error = read_member(
                    member, MAX_QUESTION_IMAGE_BYTES)
                if error:
                    return None, None, error, 400
                if not valid_question_import_image(name, image_data):
                    return None, None, f"Image {name} is not a valid PNG, JPG, JPEG, or WEBP file.", 400
                images[name] = image_data
            return csv_data, images, None, None
    except (zipfile.BadZipFile, EOFError, OSError, RuntimeError, NotImplementedError, zlib.error):
        return None, None, "The uploaded file is not a valid, readable ZIP archive.", 400


def parse_question_import_csv(contents, images, exam):
    try:
        text = contents.decode("utf-8-sig")
    except UnicodeDecodeError:
        return None, "questions.csv must use UTF-8 encoding."

    try:
        image_names = {}
        for image_name in images:
            filename_key = normalize_question_image_filename(image_name)
            if filename_key is None:
                return None, f"Uploaded image {image_name} has an invalid filename."
            if filename_key in image_names:
                return None, f"Uploaded images {image_names[filename_key]} and {image_name} have duplicate or ambiguous filenames."
            image_names[filename_key] = image_name

        try:
            delimiter = csv.Sniffer().sniff(
                text[:8192], delimiters=",;\t").delimiter
        except csv.Error:
            delimiter = ","
        reader = csv.DictReader(io.StringIO(
            text, newline=""), delimiter=delimiter)
        if not reader.fieldnames:
            return None, "questions.csv must include a header row."
        headers = [re.sub(r"[^a-z0-9]", "", header.strip().lower())
                   for header in reader.fieldnames]
        if len(headers) != len(set(headers)):
            return None, "questions.csv contains duplicate column names."
        required_headers = {
            "question", "optiona", "optionb", "optionc", "optiond",
            "correctanswer", "subject", "explanation", "year",
        }
        missing_headers = sorted(required_headers - set(headers))
        if missing_headers:
            return None, f"questions.csv is missing required columns: {', '.join(missing_headers)}."

        prepared = []
        seen_questions = set()
        for row_number, raw_row in enumerate(reader, start=2):
            if None in raw_row:
                return None, f"Question row {row_number} has more values than the header."
            row = {header: (raw_row.get(original) or "").strip()
                   for header, original in zip(headers, reader.fieldnames)}
            if not any(row.values()):
                continue
            if len(prepared) >= MAX_QUESTION_IMPORT_ROWS:
                return None, "Import up to 500 questions at a time."

            image_reference = row.get("imageurl", "")
            data = {
                "subject": row.get("subject", ""),
                "question": row.get("question", ""),
                "options": {
                    "A": row.get("optiona", ""),
                    "B": row.get("optionb", ""),
                    "C": row.get("optionc", ""),
                    "D": row.get("optiond", ""),
                },
                "correctAnswer": row.get("correctanswer", "").upper(),
                "explanation": row.get("explanation", ""),
                "year": row.get("year", ""),
            }
            if row.get("topic", "") != "":
                data["topic"] = row.get("topic", "")
            image_member = None
            if image_reference.lower().startswith(("http://", "https://")):
                data["imageUrl"] = image_reference
            elif image_reference:
                filename_key = normalize_question_image_filename(
                    image_reference)
                if filename_key is None:
                    return None, f"Question row {row_number} has an invalid image filename."
                image_member = image_names.get(filename_key)
                if image_member is None:
                    filename = image_reference.replace(
                        "\\", "/").rsplit("/", 1)[-1].strip()
                    return None, f"Question row {row_number} references missing image {filename}."

            validated, error = validate_question_payload(data, exam)
            if error:
                return None, f"Question row {row_number}: {error}"
            question_key = (validated["subject"].casefold(),
                            " ".join(validated["question"].casefold().split()))
            if question_key in seen_questions:
                return None, f"Question row {row_number} duplicates an earlier question."
            seen_questions.add(question_key)
            prepared.append((validated, image_member))

        if not prepared:
            return None, "questions.csv does not contain any question rows."
        return prepared, None
    except csv.Error:
        return None, "Could not parse questions.csv. Check its delimiter and quoting."


class School(db.Model):
    __tablename__ = "schools"
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(200), nullable=False)
    created_at = db.Column(db.DateTime, nullable=False, default=utcnow)


class SchoolClass(db.Model):
    __tablename__ = "school_classes"
    id = db.Column(db.Integer, primary_key=True)
    school_id = db.Column(db.Integer, db.ForeignKey(
        "schools.id"), nullable=False, index=True)
    name = db.Column(db.String(120), nullable=False)
    __table_args__ = (db.UniqueConstraint(
        "school_id", "name", name="uq_school_class_name"),)


class User(db.Model):
    __tablename__ = "users"
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(80), nullable=False)
    email = db.Column(db.String(120), unique=True, nullable=False, index=True)
    password = db.Column(db.String(200), nullable=False)
    profile_image = db.Column(db.String(1000), nullable=True)
    school_id = db.Column(db.Integer, db.ForeignKey(
        "schools.id"), nullable=True, index=True)
    role = db.Column(db.String(32), nullable=False,
                     default="student", index=True)
    class_id = db.Column(db.Integer, db.ForeignKey(
        "school_classes.id"), nullable=True, index=True)
    account_status = db.Column(
        db.String(20), nullable=False, default="active", index=True)
    last_seen_at = db.Column(db.DateTime, nullable=True, index=True)
    subscription_plan = db.Column(db.String(16), nullable=True)
    subscription_expires_at = db.Column(db.DateTime, nullable=True, index=True)
    reset_token = db.Column(db.String(64), nullable=True)
    reset_token_expires = db.Column(db.DateTime, nullable=True)
    reset_token_sent_at = db.Column(db.DateTime, nullable=True)
    is_owner = db.Column(db.Boolean, nullable=False, default=False, index=True)
    email_change_pending = db.Column(db.String(120), nullable=True)
    email_change_code_hash = db.Column(db.String(200), nullable=True)
    email_change_expires = db.Column(db.DateTime, nullable=True)
    email_change_sent_at = db.Column(db.DateTime, nullable=True)
    email_change_code_attempts = db.Column(db.Integer, nullable=False, default=0)


class Exam(db.Model):
    __tablename__ = "exams"
    id = db.Column(db.Integer, primary_key=True)
    title = db.Column(db.String(200))
    examType = db.Column(db.String(80))
    # Retained for compatibility with existing records and frontend payloads.
    subject = db.Column(db.String(500))
    year = db.Column(db.Integer)
    duration = db.Column(db.Integer)
    scheduled_at = db.Column(db.DateTime, nullable=True, index=True)
    totalQuestions = db.Column(db.Integer, default=0)
    created_at = db.Column(db.DateTime, default=utcnow)
    school_id = db.Column(db.Integer, db.ForeignKey(
        "schools.id"), nullable=True, index=True)


class ExamSubject(db.Model):
    __tablename__ = "exam_subjects"
    id = db.Column(db.Integer, primary_key=True)
    exam_id = db.Column(db.Integer, db.ForeignKey(
        "exams.id", ondelete="CASCADE"), nullable=False, index=True)
    name = db.Column(db.String(120), nullable=False)
    __table_args__ = (db.UniqueConstraint(
        "exam_id", "name", name="uq_exam_subject_name"),)


class Question(db.Model):
    __tablename__ = "questions"
    id = db.Column(db.Integer, primary_key=True)
    examId = db.Column(db.Integer, db.ForeignKey(
        "exams.id"), nullable=True, index=True)
    examType = db.Column(db.String(80))
    subject = db.Column(db.String(100))
    topic = db.Column(db.String(200), nullable=True, index=True)
    question = db.Column(db.Text)
    options = db.Column(db.JSON)
    answer = db.Column(db.String(10))
    explanation = db.Column(db.Text)
    year = db.Column(db.Integer, nullable=False)
    image_path = db.Column(db.String(1000), nullable=True)
    school_id = db.Column(db.Integer, db.ForeignKey(
        "schools.id"), nullable=True, index=True)
    updated_at = db.Column(db.DateTime, nullable=True, default=utcnow, onupdate=utcnow)


class CBTResult(db.Model):
    """Legacy personal history record; only visible to its authenticated owner."""
    __tablename__ = "results"
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey(
        "users.id"), nullable=True, index=True)
    email = db.Column(db.String(120))
    title = db.Column(db.String(200), default="Practice Test")
    score = db.Column(db.Float)
    total = db.Column(db.Float)
    duration = db.Column(db.String(20), default="0m")
    status = db.Column(db.String(20), default="Failed")
    mode = db.Column(db.String(20), default="exam")
    examType = db.Column(db.String(80))
    date = db.Column(db.DateTime, default=utcnow)
    school_id = db.Column(db.Integer, db.ForeignKey(
        "schools.id"), nullable=True, index=True)
    exam_id = db.Column(db.Integer, db.ForeignKey(
        "exams.id"), nullable=True, index=True)
    subject_name = db.Column(db.String(120), nullable=True)
    completed_at = db.Column(db.DateTime, nullable=True, index=True)
    client_attempt_id = db.Column(db.String(120), nullable=True, index=True)


class Attempt(db.Model):
    __tablename__ = "attempts"
    id = db.Column(db.Integer, primary_key=True)
    student_id = db.Column(db.Integer, db.ForeignKey(
        "users.id"), nullable=False, index=True)
    school_id = db.Column(db.Integer, db.ForeignKey(
        "schools.id"), nullable=False, index=True)
    exam_id = db.Column(db.Integer, db.ForeignKey(
        "exams.id"), nullable=False, index=True)
    subject = db.Column(db.String(120), nullable=False, index=True)
    score = db.Column(db.Float, nullable=False)
    total = db.Column(db.Float, nullable=False)
    completed_at = db.Column(db.DateTime, nullable=False,
                             default=utcnow, index=True)
    client_attempt_id = db.Column(db.String(120), nullable=True, index=True)

    @property
    def percentage(self):
        return round((self.score / self.total) * 100, 2) if self.total else None


class AuthToken(db.Model):
    __tablename__ = "auth_tokens"
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey(
        "users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash = db.Column(db.String(64), unique=True,
                           nullable=False, index=True)
    expires_at = db.Column(db.DateTime, nullable=False, index=True)
    revoked_at = db.Column(db.DateTime, nullable=True)


class PaystackPayment(db.Model):
    __tablename__ = "paystack_payments"
    id = db.Column(db.Integer, primary_key=True)
    reference = db.Column(db.String(120), nullable=False,
                          unique=True, index=True)
    email = db.Column(db.String(254), nullable=False, index=True)
    plan = db.Column(db.String(16), nullable=False)
    amount = db.Column(db.Integer, nullable=False)
    currency = db.Column(db.String(3), nullable=False)
    pin_hash = db.Column(db.String(255), nullable=True)
    pin_expires_at = db.Column(db.DateTime, nullable=True, index=True)
    pin_attempts = db.Column(db.Integer, nullable=False, default=0)
    pin_used_at = db.Column(db.DateTime, nullable=True)
    email_sent_at = db.Column(db.DateTime, nullable=True)
    verified_at = db.Column(db.DateTime, nullable=False, default=utcnow)
    created_at = db.Column(db.DateTime, nullable=False, default=utcnow)


class Novel(db.Model):
    __tablename__ = "novels"
    id = db.Column(db.Integer, primary_key=True)
    school_id = db.Column(db.Integer, db.ForeignKey("schools.id"), nullable=True, index=True)
    title = db.Column(db.String(255), nullable=False)
    author = db.Column(db.String(255), nullable=False, default="")
    description = db.Column(db.Text, nullable=False, default="")
    category = db.Column(db.String(40), nullable=False, default="JAMB", index=True)
    cover_path = db.Column(db.String(1000), nullable=True)
    pdf_path = db.Column(db.String(1000), nullable=True)
    pdf_enabled = db.Column(db.Boolean, nullable=False, default=False)
    published = db.Column(db.Boolean, nullable=False, default=False, index=True)
    download_size = db.Column(db.Integer, nullable=True)
    created_at = db.Column(db.DateTime, nullable=False, default=utcnow)
    updated_at = db.Column(db.DateTime, nullable=False, default=utcnow, onupdate=utcnow)

class NovelChapter(db.Model):
    __tablename__ = "novel_chapters"
    id = db.Column(db.Integer, primary_key=True)
    novel_id = db.Column(db.Integer, db.ForeignKey("novels.id", ondelete="CASCADE"), nullable=False, index=True)
    title = db.Column(db.String(255), nullable=False)
    content = db.Column(db.Text, nullable=False, default="")
    position = db.Column(db.Integer, nullable=False, default=0, index=True)
    updated_at = db.Column(db.DateTime, nullable=False, default=utcnow, onupdate=utcnow)

class NovelQuestion(db.Model):
    __tablename__ = "novel_questions"
    id = db.Column(db.Integer, primary_key=True)
    novel_id = db.Column(db.Integer, db.ForeignKey("novels.id", ondelete="CASCADE"), nullable=False, index=True)
    question = db.Column(db.Text, nullable=False)
    options = db.Column(db.JSON, nullable=False)
    answer = db.Column(db.String(10), nullable=False)
    explanation = db.Column(db.Text, nullable=True)
    image_path = db.Column(db.String(1000), nullable=True)
    topic = db.Column(db.String(120), nullable=True)
    created_at = db.Column(db.DateTime, nullable=False, default=utcnow)

class NovelProgress(db.Model):
    __tablename__ = "novel_progress"
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    novel_id = db.Column(db.Integer, db.ForeignKey("novels.id", ondelete="CASCADE"), nullable=False, index=True)
    chapter_id = db.Column(db.Integer, nullable=True)
    reading_position = db.Column(db.Integer, nullable=False, default=0)
    completed_chapters = db.Column(db.JSON, nullable=True)
    bookmarks = db.Column(db.JSON, nullable=True)
    last_read_at = db.Column(db.DateTime, nullable=True)
    updated_at = db.Column(db.DateTime, nullable=False, default=utcnow, onupdate=utcnow)
    __table_args__ = (db.UniqueConstraint("user_id", "novel_id", name="uq_novel_progress_user_novel"),)

class NovelAttempt(db.Model):
    __tablename__ = "novel_attempts"
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    novel_id = db.Column(db.Integer, db.ForeignKey("novels.id", ondelete="CASCADE"), nullable=False, index=True)
    client_attempt_id = db.Column(db.String(120), nullable=False)
    score = db.Column(db.Float, nullable=False, default=0)
    total = db.Column(db.Float, nullable=False, default=0)
    answers = db.Column(db.JSON, nullable=True)
    completed_at = db.Column(db.DateTime, nullable=True)
    created_at = db.Column(db.DateTime, nullable=False, default=utcnow)
    __table_args__ = (db.UniqueConstraint("user_id", "client_attempt_id", name="uq_novel_attempt_client"),)


def api_error(message, status=400, code=None):
    payload = {"success": False, "error": message}
    if code:
        payload["code"] = code
    return jsonify(payload), status


def json_body():
    return request.get_json(silent=True) or {}


def subscription_is_active(user):
    """Return True if the user has an active, non-expired subscription."""
    if is_owner_account(user):
        return True
    if not user.subscription_expires_at:
        return False
    return user.subscription_expires_at > utcnow()


def sync_student_subscription_status(user):
    """Keep a student account_status consistent with their subscription expiry.

    - If the subscription is active, reactivate the account.
    - If the subscription has expired, mark the account expired.
    - If there is no subscription record, leave account_status unchanged.
    """
    if not SUBSCRIPTIONS_ENABLED:
        # Subscriptions are temporarily disabled: never flip an account to
        # "expired" because of a lapsed subscription.
        return
    if not user or is_owner_account(user):
        return
    if user.role != "student" or not user.subscription_expires_at:
        return
    if user.subscription_expires_at > utcnow():
        if user.account_status != "active":
            user.account_status = "active"
            try:
                db.session.commit()
            except SQLAlchemyError:
                db.session.rollback()
        return
    if user.account_status == "active":
        user.account_status = "expired"
        try:
            db.session.commit()
        except SQLAlchemyError:
            db.session.rollback()


def subscription_hours_until_expiry(user):
    """Return hours until subscription expires, or None if no expiry is set."""
    if is_owner_account(user) or not user.subscription_expires_at:
        return None
    delta = user.subscription_expires_at - utcnow()
    return max(delta.total_seconds() / 3600, 0)


def subscription_expiring_soon(user, threshold_hours=5):
    """Return True if the subscription is active but expires within threshold hours."""
    if is_owner_account(user):
        return False
    if not subscription_is_active(user):
        return False
    hours = subscription_hours_until_expiry(user)
    if hours is None:
        return False
    return hours <= threshold_hours


def enforce_subscription_expiry(user):
    """If a user's subscription has expired, mark account as expired and return False.
    Returns True if the subscription is still active (or no subscription required)."""
    if not SUBSCRIPTIONS_ENABLED:
        return True
    if is_owner_account(user):
        return True
    now = utcnow()
    if (user.subscription_expires_at and user.subscription_expires_at <= now
            and user.account_status == "active"):
        user.account_status = "expired"
        try:
            db.session.commit()
        except SQLAlchemyError:
            db.session.rollback()
            app.logger.exception("Could not mark subscription as expired")
        return False
    return True


def require_auth(fn):
    @wraps(fn)
    def wrapped(*args, **kwargs):
        raw_token = request.cookies.get(app.config["SESSION_COOKIE_NAME"])
        if not raw_token:
            return api_error("Authentication required.", 401, "unauthenticated")
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        session = AuthToken.query.filter_by(
            token_hash=token_hash, revoked_at=None).first()
        if not session or session.expires_at <= utcnow():
            return api_error("Session is invalid or expired. Please sign in again.", 401, "invalid_session")
        user = db.session.get(User, session.user_id)
        if not user or not user.school_id:
            return api_error("This account is not active or assigned to a school.", 403, "account_unavailable")
        owner = is_owner_account(user)
        # Verified owner accounts have permanent, unrestricted access.
        if owner:
            owner_changed = False
            if getattr(user, "role", None) != "owner":
                user.role = "owner"
                owner_changed = True
            if getattr(user, "is_owner", False) is not True:
                user.is_owner = True
                owner_changed = True
            if user.account_status != "active":
                user.account_status = "active"
                owner_changed = True
            if owner_changed:
                try:
                    db.session.commit()
                except SQLAlchemyError:
                    db.session.rollback()
        # Admin/owner accounts do not have subscription expiry constraints; enforce only for non-owner students.
        if SUBSCRIPTIONS_ENABLED and user.role == "student" and not owner:
            sync_student_subscription_status(user)
        if user.account_status != "active":
            if (SUBSCRIPTIONS_ENABLED and user.role == "student" and not owner
                    and user.subscription_expires_at
                    and user.subscription_expires_at <= utcnow()):
                return api_error("Your subscription has expired.", 403, "subscription_expired")
            if SUBSCRIPTIONS_ENABLED:
                return api_error("This account is not active or assigned to a school.", 403, "account_unavailable")
            # Subscriptions are temporarily disabled: a lapsed subscription must
            # never lock a student out of the app.
        g.current_user = user
        g.auth_session = session
        return fn(*args, **kwargs)
    return wrapped


def roles_required(*roles):
    def decorate(fn):
        @wraps(fn)
        @require_auth
        def wrapped(*args, **kwargs):
            allowed = set(roles)
            # Verified owners have unrestricted access to student learning features.
            if "student" in allowed and is_owner_account(g.current_user):
                return fn(*args, **kwargs)
            if g.current_user.role not in allowed:
                return api_error("Your account role cannot access this endpoint.", 403, "forbidden")
            return fn(*args, **kwargs)
        return wrapped
    return decorate


def cookie_response(payload, raw_token=None, clear=False):
    response = make_response(jsonify(payload))
    cookie_name = app.config["SESSION_COOKIE_NAME"]
    if clear:
        response.delete_cookie(cookie_name, path="/", secure=app.config["SESSION_COOKIE_SECURE"], httponly=True,
                               samesite=app.config["SESSION_COOKIE_SAMESITE"])
    elif raw_token:
        response.set_cookie(cookie_name, raw_token, max_age=app.config["SESSION_TTL_HOURS"] * 3600,
                            httponly=True, secure=app.config["SESSION_COOKIE_SECURE"],
                            samesite=app.config["SESSION_COOKIE_SAMESITE"], path="/")
    return response


def issue_session(user):
    raw = secrets.token_urlsafe(40)
    db.session.add(AuthToken(user_id=user.id, token_hash=hashlib.sha256(raw.encode("utf-8")).hexdigest(),
                             expires_at=utcnow() + timedelta(hours=app.config["SESSION_TTL_HOURS"])))
    db.session.commit()
    return raw


def student_payload(user):
    class_row = db.session.get(
        SchoolClass, user.class_id) if user.class_id else None
    return {"id": user.id, "displayName": user.username, "email": user.email,
            "class": class_row.name if class_row and class_row.school_id == user.school_id else None,
            "accountStatus": user.account_status, "lastSeenAt": iso_utc(user.last_seen_at)}


def subjects_for_exam(exam):
    names = [row.name for row in ExamSubject.query.filter_by(
        exam_id=exam.id).order_by(ExamSubject.name).all()]
    if not names and exam.subject:
        names = [value.strip()
                 for value in exam.subject.split(",") if value.strip()]
    return names


@app.before_request
def enforce_cookie_origin_for_writes():
    # Cookie authentication on cross-origin requests is only accepted from the
    # configured frontend origins. Requests without Origin remain usable by CLI clients.
    if request.method in {"POST", "PUT", "PATCH", "DELETE"} and request.cookies.get(app.config["SESSION_COOKIE_NAME"]):
        origin = request.headers.get("Origin")
        if origin and origin not in FRONTEND_ORIGINS:
            return api_error("Request origin is not allowed.", 403, "invalid_origin")


@app.errorhandler(404)
def not_found(_error):
    return api_error("Resource not found.", 404, "not_found")


@app.errorhandler(413)
def request_too_large(_error):
    message = "Request payloads must be 56 MB or smaller."
    if request.path.startswith("/api/admin/import-questions"):
        return jsonify(success=False, error=message, errors=[message]), 413
    return api_error(message, 413, "file_too_large")


@app.errorhandler(500)
def internal_error(_error):
    db.session.rollback()
    return api_error("An internal server error occurred.", 500, "internal_error")


@app.route("/")
def home():
    """Root endpoint for the backend deployment; API routes live under /api/*."""
    return jsonify(
        message="CBT Backend is LIVE",
        status="ok",
        cloudinary=HAS_CLOUDINARY,
        frontend_url=FRONTEND_URL,
    )


@app.route("/health")
def health():
    """Small JSON health probe for uptime checks; never rendered to visitors."""
    return jsonify(message="CBT Backend is LIVE", status="ok", cloudinary=HAS_CLOUDINARY)


@app.route("/uploads/<path:filename>")
def serve_upload(filename):
    return send_from_directory(UPLOAD_FOLDER, filename)


@app.route("/api/register", methods=["POST"])
def register():
    data = json_body()
    email = (data.get("email") or "").strip().lower()
    password = data.get("password")
    school_id = data.get("schoolId") or os.environ.get("DEFAULT_SCHOOL_ID")
    if not email or not isinstance(password, str) or len(password) < 8:
        return api_error("email and a password of at least 8 characters are required.")
    # The student client has no school picker. In a single-school deployment it
    # is safe to infer the only available school; multi-school deployments must
    # set DEFAULT_SCHOOL_ID or pass schoolId explicitly.
    if not school_id:
        schools = School.query.order_by(School.id.asc()).limit(2).all()
        if len(schools) == 1:
            school_id = schools[0].id
        else:
            return api_error("schoolId is required when more than one school is configured.")
    try:
        school_id = int(school_id)
    except (TypeError, ValueError):
        return api_error("schoolId must be an integer.")
    if not db.session.get(School, school_id):
        return api_error("School not found.", 404, "school_not_found")
    if User.query.filter(func.lower(User.email) == email).first():
        return api_error("Email already exists.", 409, "email_exists")
    class_id = data.get("classId")
    if class_id:
        try:
            class_id = int(class_id)
            class_row = db.session.get(SchoolClass, class_id)
        except (TypeError, ValueError):
            class_row = None
        if not class_row or class_row.school_id != school_id:
            return api_error("classId must refer to a class in the selected school.")
    user = User(username=(data.get("name") or data.get("username") or email.split("@")[0]).strip(),
                email=email, password=generate_password_hash(password), school_id=school_id,
                role="student", class_id=class_id, account_status="active")
    db.session.add(user)
    db.session.commit()
    raw_token = issue_session(user)
    return cookie_response({"success": True, "user_id": user.id,
                            "username": user.username, "email": user.email,
                            "role": user.role, "profile_image": user.profile_image,
                            "profile_image_url": get_image_url(user.profile_image)},
                           raw_token=raw_token), 201


def authenticate(data, admins_only=False):
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    user = User.query.filter(func.lower(User.email) ==
                             email).first() if email else None
    if not user or not check_password_hash(user.password, password):
        return api_error("Invalid email or password.", 401, "invalid_credentials")
    if not user.school_id:
        return api_error("This account is not active or assigned to a school.", 403, "account_unavailable")
    owner = is_owner_account(user)
    if owner:
        owner_changed = False
        if getattr(user, "role", None) != "owner":
            user.role = "owner"
            owner_changed = True
        if getattr(user, "is_owner", False) is not True:
            user.is_owner = True
            owner_changed = True
        if user.account_status != "active":
            user.account_status = "active"
            owner_changed = True
        if owner_changed:
            try:
                db.session.commit()
            except SQLAlchemyError:
                db.session.rollback()
    if SUBSCRIPTIONS_ENABLED and user.role == "student" and not owner:
        sync_student_subscription_status(user)
    if user.account_status != "active":
        if (SUBSCRIPTIONS_ENABLED and user.role == "student" and not owner
                and user.subscription_expires_at
                and user.subscription_expires_at <= utcnow()):
            return api_error("Your subscription has expired.", 403, "subscription_expired")
        if SUBSCRIPTIONS_ENABLED:
            return api_error("This account is not active or assigned to a school.", 403, "account_unavailable")
        # Subscriptions are temporarily disabled: allow the student to sign in.
    if admins_only and user.role not in ADMIN_ROLES:
        return api_error("This account does not have an admin workspace role.", 403, "forbidden")
    raw = issue_session(user)
    payload = {
        "success": True,
        "user_id": user.id,
        "username": user.username,
        "email": user.email,
        "role": user.role,
        "profile_image": user.profile_image,
        "profile_image_url": get_image_url(user.profile_image),
        "account_status": user.account_status,
        "is_owner": bool(owner),
        "owner_access": bool(owner),
    }
    if user.role == "student" or owner:
        payload.update({
            "subscription_plan": user.subscription_plan,
            "subscription_expires_at": iso_utc(user.subscription_expires_at),
            "subscription_active": subscription_is_active(user),
        })
    return cookie_response(payload, raw_token=raw)


@app.route("/api/login", methods=["POST"])
def login():
    return authenticate(json_body())


PASSWORD_RESET_MESSAGE = (
    "If an account exists for that email, a password reset link will be sent shortly."
)


@app.route("/api/password/forgot", methods=["POST"])
def request_password_reset():
    email = json_body().get("email")
    if not isinstance(email, str):
        return api_error("Enter a valid email address.")
    email = email.strip().lower()
    if len(email) > 120 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        return api_error("Enter a valid email address.")

    user = User.query.filter(func.lower(User.email) == email).first()
    if not user:
        return jsonify(success=True, message=PASSWORD_RESET_MESSAGE)

    now = utcnow()
    if user.reset_token_sent_at and user.reset_token_sent_at > now - timedelta(seconds=60):
        return jsonify(success=True, message=PASSWORD_RESET_MESSAGE)

    raw_token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    user.reset_token = token_hash
    user.reset_token_expires = now + timedelta(minutes=30)
    user.reset_token_sent_at = now
    try:
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        app.logger.exception("Could not create a password reset token for user %s", user.id)
        return api_error("Could not start the password reset. Please try again.", 500, "password_reset_failed")

    reset_url = f"{FRONTEND_URL.rstrip('/')}/reset-password?{urlencode({'token': raw_token})}"
    try:
        send_password_reset_email(user.email, reset_url)
    except (OSError, ValueError, smtplib.SMTPException):
        app.logger.exception("Password reset email could not be delivered for user %s", user.id)
        try:
            User.query.filter_by(id=user.id, reset_token=token_hash).update({
                User.reset_token: None,
                User.reset_token_expires: None,
                User.reset_token_sent_at: None,
            }, synchronize_session=False)
            db.session.commit()
        except SQLAlchemyError:
            db.session.rollback()
            app.logger.exception("Could not clear undelivered password reset token for user %s", user.id)

    return jsonify(success=True, message=PASSWORD_RESET_MESSAGE)


@app.route("/api/password/reset", methods=["POST"])
def reset_password():
    data = json_body()
    raw_token = data.get("token")
    password = data.get("password")
    if not isinstance(raw_token, str) or not raw_token or len(raw_token) > 200:
        return api_error("This password reset link is invalid or expired.", 400, "invalid_reset_token")
    if not isinstance(password, str) or len(password) < 8 or len(password) > 256:
        return api_error("Password must be between 8 and 256 characters.")

    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    user = User.query.filter_by(reset_token=token_hash).first()
    now = utcnow()
    if not user or not user.reset_token_expires or user.reset_token_expires <= now:
        return api_error("This password reset link is invalid or expired.", 400, "invalid_reset_token")

    user.password = generate_password_hash(password)
    user.reset_token = None
    user.reset_token_expires = None
    user.reset_token_sent_at = None
    AuthToken.query.filter(
        AuthToken.user_id == user.id,
        AuthToken.revoked_at.is_(None),
    ).update({AuthToken.revoked_at: now}, synchronize_session=False)
    try:
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        app.logger.exception("Could not reset password for user %s", user.id)
        return api_error("Could not reset your password. Please try again.", 500, "password_reset_failed")

    return jsonify(success=True, message="Your password has been reset. Sign in with your new password.")


@app.route("/api/admin/login", methods=["POST"])
def admin_login():
    # The former hardcoded admin password has been removed. Admin users are provisioned
    # with the Flask CLI and authenticate with their own hashed account password.
    return authenticate(json_body(), admins_only=True)


@app.route("/api/payments/paystack/initialize", methods=["POST"])
def initialize_paystack_checkout():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return api_error("A JSON request body is required.")

    plan = data.get("plan")
    if not isinstance(plan, str) or plan not in SUBSCRIPTION_PLANS:
        available_plans = ", ".join(SUBSCRIPTION_PLANS)
        return api_error(f"plan must be one of: {available_plans}.")

    payment_url_key = f"PAYSTACK_{plan.upper()}_PAYMENT_URL"
    authorization_url = os.environ.get(payment_url_key, "").strip()
    if not authorization_url:
        app.logger.error(
            "Paystack payment link is missing %s.", payment_url_key)
        return api_error(
            f"The {plan} payment link is not configured on the server.",
            503,
            "payment_not_configured",
        )
    try:
        checkout_url = urlsplit(authorization_url)
        checkout_host = checkout_url.hostname
    except ValueError:
        checkout_url = None
        checkout_host = None
    if (not checkout_url or checkout_url.scheme != "https" or
            not checkout_host or
            (checkout_host not in {"paystack.com", "paystack.shop"} and
             not checkout_host.endswith(".paystack.com")) or
            checkout_url.username or checkout_url.password):
        app.logger.error(
            "Paystack payment link has an invalid URL configured in %s.",
            payment_url_key,
        )
        return api_error(
            "The configured Paystack payment link is invalid.",
            503,
            "payment_not_configured",
        )
    return jsonify(authorization_url=authorization_url)


@app.route("/api/payments/plans", methods=["GET"])
def get_payment_plans():
    return jsonify({
        "currency": "NGN",
        "plans": [
            {
                "id": plan,
                "label": details.get("label", plan),
                "price": details["price"],
                "currency": "NGN",
                "durationDays": details.get("duration_days"),
                "durationMonths": details.get("duration_months"),
                "checkoutAvailable": bool(
                    os.environ.get(
                        f"PAYSTACK_{plan.upper()}_PAYMENT_URL", "").strip()
                ),
            }
            for plan, details in SUBSCRIPTION_PLANS.items()
        ],
    })


def send_email_message(message):
    host = os.environ.get("SMTP_HOST", "").strip()
    username = os.environ.get("SMTP_USERNAME", "").strip()
    password = os.environ.get("SMTP_PASSWORD", "")
    sender = os.environ.get("MAIL_FROM_EMAIL", "").strip()
    try:
        port = int(os.environ.get("SMTP_PORT", "587"))
    except ValueError as error:
        raise ValueError("SMTP_PORT must be an integer.") from error
    if not host or not username or not password or not sender:
        raise ValueError(
            "SMTP_HOST, SMTP_USERNAME, SMTP_PASSWORD, and MAIL_FROM_EMAIL are required.")

    message["From"] = sender
    if port == 465:
        with smtplib.SMTP_SSL(host, port, timeout=15) as server:
            server.login(username, password)
            refused = server.send_message(message)
    else:
        with smtplib.SMTP(host, port, timeout=15) as server:
            server.ehlo()
            server.starttls()
            server.ehlo()
            server.login(username, password)
            refused = server.send_message(message)
    if refused:
        raise smtplib.SMTPRecipientsRefused(refused)


def send_activation_pin(email, pin, plan):
    message = EmailMessage()
    message["Subject"] = "Your CBT account activation PIN"
    message["To"] = email
    plan_label = SUBSCRIPTION_PLANS.get(plan, {}).get("label", plan)
    message.set_content(
        f"Your {plan_label} plan payment was verified.\n\n"
        f"Your single-use activation PIN is: {pin}\n\n"
        "Enter this PIN on the CBT app to activate your account. "
        "It expires in 24 hours. If you did not make this payment, ignore this email."
    )
    send_email_message(message)


def send_email_change_code(email, code):
    message = EmailMessage()
    message["Subject"] = "Verify your ExamCore email address"
    message["To"] = email
    message.set_content(
        f"Your ExamCore email verification code is: {code}\n\n"
        "Enter this single-use code in the app within 10 minutes to confirm your new email address. "
        "If you did not request this change, you can ignore this message."
    )
    send_email_message(message)


def send_password_reset_email(email, reset_url):
    message = EmailMessage()
    message["Subject"] = "Reset your ExamCore password"
    message["To"] = email
    message.set_content(
        "We received a request to reset your ExamCore password.\n\n"
        f"Use this secure link to choose a new password:\n{reset_url}\n\n"
        "This link expires in 30 minutes and can only be used once. "
        "If you did not request a password reset, you can ignore this email."
    )
    send_email_message(message)


def add_subscription_period(start, plan):
    plan_details = SUBSCRIPTION_PLANS[plan]
    if "duration_days" in plan_details:
        return start + timedelta(days=plan_details["duration_days"])
    months = plan_details["duration_months"]
    month_index = start.month - 1 + months
    year = start.year + month_index // 12
    month = month_index % 12 + 1
    day = min(start.day, calendar.monthrange(year, month)[1])
    return start.replace(year=year, month=month, day=day)


@app.route("/api/payments/paystack/webhook", methods=["POST"])
def paystack_webhook():
    # Accept both spellings of the secret env var: some deployments already
    # have the legacy PAYSTACK_SECRETE_KEY name, and rejecting a correctly
    # signed webhook because of the variable name would delay PIN delivery.
    secret_keys = []
    for key_name in ("PAYSTACK_SECRET_KEY", "PAYSTACK_SECRETE_KEY"):
        value = os.environ.get(key_name, "").strip()
        if value and value not in secret_keys:
            secret_keys.append(value)
    if not secret_keys:
        app.logger.error("Paystack webhook is missing PAYSTACK_SECRET_KEY.")
        return api_error("Payment verification is not configured.", 503, "payment_not_configured")

    raw_body = request.get_data(cache=True)
    signature = request.headers.get("x-paystack-signature", "")
    expected_signatures = [
        hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha512).hexdigest()
        for secret in secret_keys
    ]
    if not signature or not any(
            hmac.compare_digest(signature, expected)
            for expected in expected_signatures):
        return api_error("Invalid Paystack webhook signature.", 401, "invalid_signature")
    try:
        event_body = json.loads(raw_body)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return api_error("Invalid webhook JSON.")
    if not isinstance(event_body, dict):
        return api_error("Invalid webhook event.")
    if event_body.get("event") != "charge.success":
        return jsonify(success=True, ignored=True)

    event_data = event_body.get("data")
    reference = event_data.get("reference") if isinstance(
        event_data, dict) else None
    if not isinstance(reference, str) or not reference.strip() or len(reference) > 120:
        return api_error("Webhook transaction reference is invalid.")
    transaction = event_data
    customer = transaction.get("customer")
    verified_email = customer.get(
        "email") if isinstance(customer, dict) else None
    verified_reference = transaction.get("reference")
    amount = transaction.get("amount")
    currency = transaction.get("currency")
    if (transaction.get("status") != "success" or verified_reference != reference or
            currency != "NGN" or type(amount) is not int or
            not isinstance(verified_email, str) or
            not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", verified_email.strip())):
        app.logger.warning(
            "Signed Paystack webhook failed status, reference, currency, amount, or email validation.")
        return api_error("Payment event details are invalid.", 400, "invalid_payment")

    matching_plans = [plan for plan, details in SUBSCRIPTION_PLANS.items()
                      if amount == details["amount"]]
    if len(matching_plans) != 1:
        app.logger.warning(
            "Signed Paystack transaction amount does not match an available plan.")
        return api_error("Payment amount does not match an available plan.", 400, "plan_amount_mismatch")
    plan = matching_plans[0]
    email = verified_email.strip().lower()
    now = utcnow()

    payment = PaystackPayment.query.filter_by(
        reference=reference).with_for_update().first()
    if payment:
        if (payment.email != email or payment.plan != plan or
                payment.amount != amount or payment.currency != currency):
            app.logger.error(
                "Paystack reference was received with conflicting verified transaction details.")
            return api_error("Payment reference conflicts with a previously processed transaction.", 409, "payment_conflict")
        if payment.email_sent_at:
            return jsonify(success=True, duplicate=True)
    else:
        PaystackPayment.query.filter(
            PaystackPayment.email == email,
            PaystackPayment.pin_used_at.is_(None),
            PaystackPayment.pin_expires_at > now,
        ).update({"pin_expires_at": now}, synchronize_session=False)
        payment = PaystackPayment(
            reference=reference,
            email=email,
            plan=plan,
            amount=amount,
            currency=currency,
            verified_at=now,
        )
        db.session.add(payment)
        try:
            db.session.commit()
        except SQLAlchemyError:
            db.session.rollback()
            app.logger.exception(
                "Could not record verified Paystack transaction.")
            return api_error("Could not record the verified payment.", 500, "payment_record_failed")

    payment = PaystackPayment.query.filter_by(
        reference=reference).with_for_update().first()
    if payment.email_sent_at:
        return jsonify(success=True, duplicate=True)
    pin = f"{secrets.randbelow(100_000_000):08d}"
    payment.pin_hash = generate_password_hash(pin)
    payment.pin_expires_at = now + timedelta(hours=24)
    payment.pin_attempts = 0
    try:
        send_activation_pin(email, pin, plan)
        payment.email_sent_at = utcnow()
        db.session.commit()
    except (OSError, ValueError, smtplib.SMTPException, SQLAlchemyError) as error:
        db.session.rollback()
        app.logger.error(
            "Could not email the verified-payment activation PIN: %s", error)
        return api_error("Could not email the activation PIN. Please retry the webhook.", 503, "activation_email_failed")
    return jsonify(success=True, message="Payment verified and activation PIN emailed.")


@app.route("/api/payments/paystack/redeem", methods=["POST"])
def redeem_paystack_activation_pin():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return api_error("A JSON request body is required.")
    email = data.get("email")
    pin = data.get("pin")
    if (not isinstance(email, str) or len(email.strip()) > 254 or
            not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email.strip())):
        return api_error("A valid email address is required.")
    if not isinstance(pin, str) or not re.fullmatch(r"\d{8}", pin.strip()):
        return api_error("pin must be the 8-digit code sent to your email.")
    email = email.strip().lower()
    now = utcnow()
    payment = PaystackPayment.query.filter(
        PaystackPayment.email == email,
        PaystackPayment.email_sent_at.isnot(None),
        PaystackPayment.pin_used_at.is_(None),
        PaystackPayment.pin_expires_at > now,
    ).order_by(PaystackPayment.created_at.desc()).with_for_update().first()
    if not payment:
        return api_error("PIN is invalid, expired, or already used.", 400, "invalid_pin")
    if payment.pin_attempts >= 5:
        return api_error("Too many PIN attempts. Request a new payment PIN.", 429, "pin_attempts_exceeded")
    if not check_password_hash(payment.pin_hash, pin.strip()):
        payment.pin_attempts += 1
        db.session.commit()
        if payment.pin_attempts >= 5:
            return api_error("Too many PIN attempts. Request a new payment PIN.", 429, "pin_attempts_exceeded")
        return api_error("PIN is invalid, expired, or already used.", 400, "invalid_pin")

    user = User.query.filter(func.lower(User.email) == email).first()
    is_new_user = user is None
    if user and user.role != "student":
        return api_error("This email belongs to a non-student account.", 409, "account_role_conflict")
    if not user:
        name = data.get("name")
        password = data.get("password")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
            return api_error("name is required and must be 80 characters or fewer.")
        if not isinstance(password, str) or len(password) < 8:
            return api_error("password must be at least 8 characters.")
        school_id = data.get("schoolId") or os.environ.get("DEFAULT_SCHOOL_ID")
        if not school_id:
            schools = School.query.order_by(School.id.asc()).limit(2).all()
            if len(schools) == 1:
                school_id = schools[0].id
            else:
                return api_error("schoolId is required when more than one school is configured.")
        try:
            school_id = int(school_id)
        except (TypeError, ValueError):
            return api_error("schoolId must be an integer.")
        if not db.session.get(School, school_id):
            return api_error("School not found.", 404, "school_not_found")
        user = User(
            username=name.strip(),
            email=email,
            password=generate_password_hash(password),
            school_id=school_id,
            role="student",
            account_status="active",
        )
        db.session.add(user)

    subscription_start = now
    if user.subscription_expires_at and user.subscription_expires_at > now:
        subscription_start = user.subscription_expires_at
    user.subscription_plan = payment.plan
    user.subscription_expires_at = add_subscription_period(
        subscription_start, payment.plan)
    user.account_status = "active"
    payment.pin_used_at = now
    try:
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        app.logger.exception("Could not redeem payment activation PIN.")
        return api_error("Could not activate this account. Please try again.", 500, "activation_failed")
    raw_token = issue_session(user)
    return cookie_response({
        "success": True,
        "user_id": user.id,
        "username": user.username,
        "email": user.email,
        "role": user.role,
        "subscription_plan": user.subscription_plan,
        "subscription_expires_at": iso_utc(user.subscription_expires_at),
    }, raw_token=raw_token), 201 if is_new_user else 200


@app.route("/api/payments/paystack/resend-pin", methods=["POST"])
def resend_paystack_activation_pin():
    """Regenerate and resend the activation PIN for a verified payment
    that already exists but whose email wasn't delivered (or was missed)."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return api_error("A JSON request body is required.")
    email = (data.get("email") or "").strip().lower()
    if not email or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        return api_error("A valid email address is required.")

    now = utcnow()
    # Find the latest unused payment for this email. Include payments whose
    # first email never went out (email_sent_at is null and pin_expires_at is
    # null after a failed webhook send) so the user can still receive a PIN.
    payment = PaystackPayment.query.filter(
        PaystackPayment.email == email,
        PaystackPayment.pin_used_at.is_(None),
        db.or_(PaystackPayment.pin_expires_at.is_(None),
               PaystackPayment.pin_expires_at > now),
    ).order_by(PaystackPayment.created_at.desc()).first()

    if not payment:
        return api_error(
            "No verified payment was found for this email yet. If you just paid, wait a moment and try again.",
            404, "payment_not_found",
        )

    pin = f"{secrets.randbelow(100_000_000):08d}"
    payment.pin_hash = generate_password_hash(pin)
    payment.pin_expires_at = now + timedelta(hours=24)
    payment.pin_attempts = 0

    try:
        send_activation_pin(email, pin, payment.plan)
        payment.email_sent_at = utcnow()
        db.session.commit()
    except (OSError, ValueError, smtplib.SMTPException, SQLAlchemyError) as error:
        db.session.rollback()
        app.logger.error(
            "Could not resend activation PIN: %s", error)
        return api_error(
            "Could not resend the activation PIN. Email is not configured.",
            503, "activation_email_failed",
        )

    return jsonify({
        "success": True,
        "message": "A new activation PIN has been sent to your email.",
    })


@app.route("/api/subscription/status", methods=["GET"])
@require_auth
def subscription_status():
    user = g.current_user
    owner = is_owner_account(user)
    if not owner:
        sync_student_subscription_status(user)
    hours_left = subscription_hours_until_expiry(user)
    active = subscription_is_active(user) if (user.role == "student" or owner) else user.account_status == "active"
    return jsonify({
        "success": True,
        "subscription_plan": user.subscription_plan,
        "subscription_expires_at": iso_utc(user.subscription_expires_at),
        "hours_until_expiry": round(hours_left, 2) if hours_left is not None else None,
        "expiring_soon": subscription_expiring_soon(user, threshold_hours=5),
        "is_active": active,
        "account_status": user.account_status,
        "is_owner": owner,
        "owner_access": owner,
        "access_type": "owner" if owner else "subscription",
    })


@app.route("/api/students/me/subscription", methods=["GET"])
@require_auth
def student_subscription_status():
    user = g.current_user
    owner = is_owner_account(user)
    if not owner:
        sync_student_subscription_status(user)
    hours_left = subscription_hours_until_expiry(user)
    expires_at = iso_utc(user.subscription_expires_at)
    active = subscription_is_active(user) if (user.role == "student" or owner) else user.account_status == "active"
    remaining_seconds = (hours_left * 3600) if hours_left is not None else None
    if owner:
        expired = False
    elif user.role == "student" and user.subscription_expires_at:
        expired = not active
    else:
        expired = user.account_status != "active"
    return jsonify({
        "success": True,
        "active": active,
        "expired": expired,
        "is_active": active,
        "plan": user.subscription_plan,
        "subscription_plan": user.subscription_plan,
        "expiresAt": expires_at,
        "expires_at": expires_at,
        "subscription_expires_at": expires_at,
        "hours_until_expiry": round(hours_left, 2) if hours_left is not None else None,
        "remainingSeconds": remaining_seconds,
        "remaining_seconds": remaining_seconds,
        "expiring_soon": subscription_expiring_soon(user, threshold_hours=5),
        "account_status": user.account_status,
        "serverTime": iso_utc(utcnow()),
        "server_time": iso_utc(utcnow()),
        "is_owner": owner,
        "owner_access": owner,
        "access_type": "owner" if owner else "subscription",
    })


@app.route("/api/me", methods=["GET"])
@require_auth
def get_current_user():
    user = g.current_user
    owner = is_owner_account(user)
    if not owner:
        sync_student_subscription_status(user)
    payload = {
        "success": True,
        "user_id": user.id,
        "username": user.username,
        "email": user.email,
        "role": user.role,
        "profile_image": user.profile_image,
        "profile_image_url": get_image_url(user.profile_image),
        "account_status": user.account_status,
        "school_id": user.school_id,
        "is_owner": owner,
        "owner_access": owner,
    }
    if user.role == "student" or owner:
        hours_left = subscription_hours_until_expiry(user)
        payload.update({
            "subscription_plan": user.subscription_plan,
            "subscription_expires_at": iso_utc(user.subscription_expires_at),
            "hours_until_expiry": round(hours_left, 2) if hours_left is not None else None,
            "expiring_soon": subscription_expiring_soon(user, threshold_hours=5),
            "subscription_active": subscription_is_active(user),
        })
    return jsonify(payload)


@app.route("/api/owner/status", methods=["GET"])
@require_auth
def owner_status():
    user = g.current_user
    owner = is_owner_account(user)
    eligible = (user.email or "").strip().lower() == OWNER_EMAIL
    return jsonify({
        "success": True,
        "owner_access": owner,
        "is_owner": owner,
        "eligible": eligible,
        "email": user.email,
    })


@app.route("/api/owner/activate", methods=["POST"])
@require_auth
def owner_activate():
    user = g.current_user
    if (user.email or "").strip().lower() != OWNER_EMAIL:
        # Do not reveal owner eligibility details for other accounts.
        return api_error("Not authorized.", 403, "forbidden")
    if is_owner_account(user):
        return jsonify({"success": True, "owner_access": True, "is_owner": True, "message": "Owner access is already active."})
    data = json_body()
    pin = data.get("pin") or data.get("ownerPin") or data.get("owner_pin")
    if not isinstance(pin, str) or not pin.strip():
        return api_error("Owner access PIN is required.", 400, "pin_required")
    pin = pin.strip()
    pin_hash = os.environ.get("OWNER_ACCESS_PIN_HASH", "").strip()
    if not pin_hash:
        return api_error("Owner access PIN is not configured.", 503, "owner_pin_not_configured")
    key = f"{request.remote_addr or 'unknown'}:{user.id}"
    if owner_pin_locked(key):
        app.logger.warning("Owner PIN activation locked after repeated failures for user %s", user.id)
        return api_error("Too many incorrect attempts. Please try again later.", 429, "owner_pin_locked")
    try:
        valid = check_password_hash(pin_hash, pin)
    except Exception:
        valid = False
    if not valid:
        register_owner_pin_failure(key)
        app.logger.warning("Owner PIN activation failed for user %s", user.id)
        return api_error("Invalid owner access PIN.", 403, "invalid_owner_pin")
    clear_owner_pin_failures(key)
    # Upgrade the existing owner account in place; never change password or create duplicates.
    user.role = "owner"
    user.is_owner = True
    user.account_status = "active"
    try:
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        app.logger.exception("Could not activate owner access for user %s", user.id)
        return api_error("Could not activate owner access. Please try again.", 500, "owner_activation_failed")
    app.logger.info("Owner access activated for configured owner account (user %s)", user.id)
    return jsonify({
        "success": True,
        "owner_access": True,
        "is_owner": True,
        "role": user.role,
        "account_status": user.account_status,
        "message": "Owner access activated.",
    })


@app.route("/api/logout", methods=["POST"])
@require_auth
def logout():
    g.auth_session.revoked_at = utcnow()
    db.session.commit()
    return cookie_response({"success": True}, clear=True)


@app.route("/api/user/delete-account", methods=["DELETE"])
@require_auth
def delete_account():
    user = g.current_user
    data = json_body()

    # Require the current password to confirm deletion.
    password = data.get("password")
    if not isinstance(password, str) or not check_password_hash(
        user.password, password
    ):
        return api_error(
            "Incorrect password. Account was not deleted.",
            401,
            "invalid_credentials",
        )

    user_id = user.id

    try:
        # Delete the user's personal history.
        CBTResult.query.filter_by(user_id=user_id).delete(
            synchronize_session=False
        )

        # Delete the user's exam attempts.
        Attempt.query.filter_by(student_id=user_id).delete(
            synchronize_session=False
        )

        # Delete all sessions belonging to this account.
        AuthToken.query.filter_by(user_id=user_id).delete(
            synchronize_session=False
        )

        # Permanently delete the account itself.
        db.session.delete(user)
        db.session.commit()

    except Exception:
        db.session.rollback()
        app.logger.exception(
            "Account deletion failed for user %s", user_id
        )
        return api_error(
            "Failed to delete account. Please try again.",
            500,
            "deletion_failed",
        )

    # Clear the browser's authentication cookie.
    return cookie_response(
        {
            "success": True,
            "message": "Account deleted successfully."
        },
        clear=True,
    )


@app.route("/api/user/upload-avatar/<int:user_id>", methods=["POST"])
@require_auth
def upload_avatar(user_id):
    if user_id != g.current_user.id:
        return api_error("You can only update your own profile image.", 403, "forbidden")
    file = request.files.get("avatar")
    if not file or not file.filename:
        return api_error("No image file was provided.")
    if not allowed_file(file.filename):
        return api_error("Invalid image type.")
    user = g.current_user
    cloud_url = upload_to_cloudinary(file, "examcore/avatars")
    if cloud_url:
        user.profile_image = cloud_url
    else:
        # Vercel/serverless filesystems are ephemeral; local uploads would 404 after deploy/restart.
        if is_serverless and not os.environ.get("UPLOAD_FOLDER"):
            return api_error(
                "Profile image uploads require permanent storage. Configure Cloudinary (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET).",
                503,
                "storage_not_configured",
            )
        file.seek(0)
        filename = f"avatar_{user.id}_{int(time.time())}_{secure_filename(file.filename)}"
        try:
            file.save(os.path.join(AVATAR_FOLDER, filename))
        except OSError:
            app.logger.exception("Avatar could not be saved")
            return api_error("Avatar image could not be saved.", 500, "avatar_save_failed")
        user.profile_image = f"avatars/{filename}"
    db.session.commit()
    return jsonify(success=True, profile_image=user.profile_image, url=get_image_url(user.profile_image))


@app.route("/api/update-user/<int:user_id>", methods=["PUT"])
@require_auth
def update_user(user_id):
    if user_id != g.current_user.id:
        return api_error("You can only update your own account.", 403, "forbidden")
    username = json_body().get("username")
    if not isinstance(username, str) or not username.strip():
        return api_error("A username is required.")
    username = username.strip()
    if len(username) > 80:
        return api_error("Username must be 80 characters or fewer.")
    g.current_user.username = username
    try:
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        app.logger.exception("Could not update username for user %s", g.current_user.id)
        return api_error("Could not update your username. Please try again.", 500, "username_update_failed")
    return jsonify(success=True, username=g.current_user.username)


@app.route("/api/user/email-change/request", methods=["POST"])
@require_auth
def request_email_change():
    user = g.current_user
    data = json_body()
    email = data.get("email")
    current_password = data.get("currentPassword")
    if not isinstance(email, str):
        return api_error("Enter a valid email address.")
    email = email.strip().lower()
    if len(email) > 120 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        return api_error("Enter a valid email address.")
    if email == user.email.lower():
        return api_error("That is already your current email address.")
    if not isinstance(current_password, str) or not check_password_hash(user.password, current_password):
        return api_error("Your current password is incorrect.", 401, "invalid_credentials")
    if User.query.filter(func.lower(User.email) == email, User.id != user.id).first():
        return api_error("That email address is already in use.", 409, "email_exists")

    now = utcnow()
    if user.email_change_sent_at and user.email_change_sent_at > now - timedelta(seconds=60):
        return api_error("Wait a moment before requesting another verification code.", 429, "email_code_rate_limited")

    code = f"{secrets.randbelow(1_000_000):06d}"
    user.email_change_pending = email
    user.email_change_code_hash = generate_password_hash(code)
    user.email_change_expires = now + timedelta(minutes=10)
    user.email_change_sent_at = now
    user.email_change_code_attempts = 0
    try:
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        app.logger.exception("Could not start email change for user %s", user.id)
        return api_error("Could not start the email change. Please try again.", 500, "email_change_failed")

    try:
        send_email_change_code(email, code)
    except (OSError, ValueError, smtplib.SMTPException):
        app.logger.exception("Email verification code could not be delivered for user %s", user.id)
        user.email_change_pending = None
        user.email_change_code_hash = None
        user.email_change_expires = None
        user.email_change_sent_at = None
        user.email_change_code_attempts = 0
        try:
            db.session.commit()
        except SQLAlchemyError:
            db.session.rollback()
            app.logger.exception("Could not clear undelivered email change for user %s", user.id)
        return api_error("Could not send a verification email. Please try again later.", 503, "email_delivery_failed")

    return jsonify(success=True, message=f"A verification code was sent to {email}.", expiresInMinutes=10)


@app.route("/api/user/email-change/confirm", methods=["POST"])
@require_auth
def confirm_email_change():
    user = g.current_user
    code = json_body().get("code")
    if not isinstance(code, str) or not re.fullmatch(r"\d{6}", code.strip()):
        return api_error("Enter the six-digit verification code.")
    if not user.email_change_pending or not user.email_change_code_hash or not user.email_change_expires:
        return api_error("Request an email verification code first.")
    if user.email_change_expires <= utcnow():
        user.email_change_pending = None
        user.email_change_code_hash = None
        user.email_change_expires = None
        user.email_change_sent_at = None
        user.email_change_code_attempts = 0
        try:
            db.session.commit()
        except SQLAlchemyError:
            db.session.rollback()
            app.logger.exception("Could not clear expired email change for user %s", user.id)
            return api_error("Could not clear the expired code. Please try again.", 500, "email_change_failed")
        return api_error("That verification code has expired. Request a new one.", 400, "email_code_expired")

    if not check_password_hash(user.email_change_code_hash, code.strip()):
        user.email_change_code_attempts = int(user.email_change_code_attempts or 0) + 1
        attempts_remaining = max(0, 5 - user.email_change_code_attempts)
        if attempts_remaining == 0:
            user.email_change_pending = None
            user.email_change_code_hash = None
            user.email_change_expires = None
            user.email_change_sent_at = None
            user.email_change_code_attempts = 0
        try:
            db.session.commit()
        except SQLAlchemyError:
            db.session.rollback()
            app.logger.exception("Could not record email verification attempt for user %s", user.id)
            return api_error("Could not verify the code. Please try again.", 500, "email_change_failed")
        message = "Too many incorrect codes. Request a new code." if attempts_remaining == 0 else f"Incorrect code. {attempts_remaining} attempts remaining."
        return api_error(message, 400, "invalid_email_code")

    email = user.email_change_pending
    if User.query.filter(func.lower(User.email) == email.lower(), User.id != user.id).first():
        return api_error("That email address is already in use.", 409, "email_exists")
    user.email = email
    user.email_change_pending = None
    user.email_change_code_hash = None
    user.email_change_expires = None
    user.email_change_sent_at = None
    user.email_change_code_attempts = 0
    try:
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        app.logger.exception("Could not save verified email change for user %s", user.id)
        return api_error("Could not update your email. Please try again.", 500, "email_change_failed")
    return jsonify(success=True, email=user.email)


@app.route("/api/user/password", methods=["PUT"])
@require_auth
def update_password():
    user = g.current_user
    data = json_body()
    current_password = data.get("currentPassword")
    new_password = data.get("newPassword")
    if not isinstance(current_password, str) or not check_password_hash(user.password, current_password):
        return api_error("Your current password is incorrect.", 401, "invalid_credentials")
    if not isinstance(new_password, str) or len(new_password) < 8:
        return api_error("Your new password must be at least 8 characters.")
    if check_password_hash(user.password, new_password):
        return api_error("Choose a password different from your current password.")

    user.password = generate_password_hash(new_password)
    AuthToken.query.filter(
        AuthToken.user_id == user.id,
        AuthToken.id != g.auth_session.id,
        AuthToken.revoked_at.is_(None),
    ).update({AuthToken.revoked_at: utcnow()}, synchronize_session=False)
    try:
        db.session.commit()
    except SQLAlchemyError:
        db.session.rollback()
        app.logger.exception("Could not update password for user %s", user.id)
        return api_error("Could not update your password. Please try again.", 500, "password_update_failed")
    return jsonify(success=True, message="Your password has been updated. Other sessions were signed out.")


@app.route("/api/exams", methods=["GET"])
@require_auth
def get_exams():
    exams = Exam.query.filter_by(school_id=g.current_user.school_id).order_by(
        Exam.created_at.desc()).all()
    result = []
    for exam in exams:
        actual_questions = Question.query.filter_by(
            examId=exam.id, school_id=g.current_user.school_id).count()
        result.append({"id": exam.id, "title": exam.title, "examType": exam.examType,
                       "year": exam.year, "duration": exam.duration,
                       "scheduledAt": iso_utc(exam.scheduled_at),
                       "subjects": subjects_for_exam(exam), "totalQuestions": actual_questions})
    return jsonify(result)


@app.route("/api/questions", methods=["GET"])
@require_auth
def get_questions():
    exam_id = request.args.get("examId", type=int)
    subject = (request.args.get("subject") or "").strip()
    years_param = request.args.get("years") or request.args.get("year")
    year_values = []
    if years_param not in (None, ""):
        raw = str(years_param)
        for part in raw.split(","):
            part = part.strip()
            if not part:
                continue
            try:
                year_values.append(int(part))
            except (TypeError, ValueError):
                pass

    if not exam_id or not subject:
        return api_error("Both examId and subject are required.")

    exam = Exam.query.filter_by(
        id=exam_id,
        school_id=g.current_user.school_id
    ).first()

    if not exam:
        return api_error("Exam not found.", 404, "exam_not_found")

    if subject not in subjects_for_exam(exam):
        return api_error(
            "Subject does not belong to this exam.",
            404,
            "subject_not_found"
        )

    query = Question.query.filter_by(
        examId=exam.id,
        school_id=g.current_user.school_id,
        subject=subject
    )
    # question-level year is the source of truth for test filtering
    if year_values:
        query = query.filter(Question.year.in_(year_values))
    questions = query.order_by(Question.id).all()

    result = []

    for q in questions:
        item = {
            "id": q.id,
            "examId": q.examId,
            "examType": q.examType,
            "subject": q.subject,
            "topic": q.topic,
            "question": q.question,
            "options": q.options,
            "year": q.year,
            "image_path": q.image_path,
            "image_url": get_image_url(q.image_path),
        }

        answer = str(q.answer or "").strip().upper()
        if answer in {"A", "B", "C", "D"}:
            item["answer"] = answer
            item["correctAnswer"] = answer
        item["explanation"] = q.explanation or ""

        result.append(item)

    return jsonify(result)


@app.route("/api/sync/manifest", methods=["GET"])
@require_auth
def sync_manifest():
    """Lightweight list of every exam question id in the caller's school.

    The offline client diffs this against its local cache to detect deletions
    without downloading the whole bank. Only ids + a server timestamp are sent.
    """
    school_id = g.current_user.school_id
    rows = db.session.query(Question.id).filter(
        Question.school_id == school_id,
        Question.examId.isnot(None),
    ).all()
    ids = [row[0] for row in rows]
    return jsonify({
        "success": True,
        "serverTime": iso_utc(utcnow()),
        "total": len(ids),
        "ids": ids,
    })


@app.route("/api/sync/questions", methods=["GET"])
@require_auth
def sync_questions():
    """Return exam questions for offline sync, incrementally.

    Without ``since`` every exam question is returned (first sync). With an ISO
    ``since`` timestamp only rows whose ``updated_at`` is newer are returned, so
    reconnecting clients download only what changed. Deletions are handled by the
    client via /api/sync/manifest. Requires authentication and is school-scoped.
    """
    school_id = g.current_user.school_id
    since_raw = request.args.get("since")
    since = None
    if since_raw:
        try:
            since = datetime.fromisoformat(
                since_raw.strip().replace("Z", "+00:00")).replace(tzinfo=None)
        except (TypeError, ValueError):
            return api_error("since must be an ISO 8601 timestamp.")

    query = Question.query.filter(
        Question.school_id == school_id,
        Question.examId.isnot(None),
    )
    if since is not None:
        query = query.filter(Question.updated_at > since)

    exam_type = (request.args.get("examType") or "").strip()
    if exam_type:
        query = query.filter(func.lower(Question.examType) == exam_type.lower())
    subject = (request.args.get("subject") or "").strip()
    if subject:
        query = query.filter(func.lower(Question.subject) == subject.lower())

    rows = query.order_by(Question.id.asc()).all()
    questions = []
    for q in rows:
        item = {
            "id": q.id,
            "examId": q.examId,
            "examType": q.examType,
            "subject": q.subject,
            "topic": q.topic,
            "question": q.question,
            "options": q.options,
            "year": q.year,
            "image_url": get_image_url(q.image_path),
            "updated_at": iso_utc(q.updated_at) if q.updated_at else None,
        }
        answer = str(q.answer or "").strip().upper()
        if answer in {"A", "B", "C", "D"}:
            item["answer"] = answer
            item["correctAnswer"] = answer
        item["explanation"] = q.explanation or ""
        questions.append(item)
    return jsonify({
        "success": True,
        "serverTime": iso_utc(utcnow()),
        "total": len(questions),
        "questions": questions,
    })


@app.route("/api/exams/<int:exam_id>/availability", methods=["GET"])
@require_auth
def exam_question_availability(exam_id):
    exam = Exam.query.filter_by(
        id=exam_id,
        school_id=g.current_user.school_id
    ).first()
    if not exam:
        return api_error("Exam not found.", 404, "exam_not_found")

    exam_subjects = subjects_for_exam(exam)
    counts = db.session.query(
        Question.subject,
        Question.year,
        func.count(Question.id)
    ).filter(
        Question.examId == exam.id,
        Question.school_id == g.current_user.school_id,
    ).group_by(Question.subject, Question.year).all()

    availability = {subject: {} for subject in exam_subjects}
    for subject, year, count in counts:
        if subject not in availability:
            availability[subject] = {}
        if year is not None:
            availability[subject][str(year)] = int(count)

    return jsonify({
        "examId": exam.id,
        "examType": exam.examType,
        "subjects": exam_subjects,
        "availability": availability,
    })


@app.route("/api/exams/<int:exam_id>/validate-cbt-subjects", methods=["POST"])
@require_auth
def validate_cbt_subjects(exam_id):
    exam = Exam.query.filter_by(
        id=exam_id,
        school_id=g.current_user.school_id
    ).first()
    if not exam:
        return api_error("Exam not found.", 404, "exam_not_found")

    data = json_body() or {}
    raw_subjects = data.get("subjects")
    if not isinstance(raw_subjects, list) or any(
            not isinstance(subject, str) or not subject.strip()
            for subject in raw_subjects):
        return api_error("subjects must be a list of subject names.")
    subjects = list(dict.fromkeys(subject.strip() for subject in raw_subjects))

    if str(exam.examType or "").strip().upper() not in {"CBT", "BECE"}:
        return jsonify(success=True, restricted=False, subjects=subjects)

    if len(subjects) != 4:
        return api_error(
            "CBT requires exactly 4 subjects: English Language and 3 others.",
            400,
            "cbt_subject_count",
        )

    english_names = {"english", "english language", "use of english"}
    if not any(subject.lower() in english_names for subject in subjects):
        return api_error(
            "English Language is required for CBT.",
            400,
            "cbt_english_required",
        )

    allowed = set(subjects_for_exam(exam))
    invalid = [subject for subject in subjects if subject not in allowed]
    if invalid:
        return api_error(
            f"Subjects are not configured for this CBT exam: {', '.join(invalid)}.",
            400,
            "cbt_subject_invalid",
        )

    return jsonify(success=True, restricted=True, subjects=subjects)


def validate_exam_payload(data):
    title = data.get("title")
    exam_type = data.get("examType")
    subjects = data.get("subjects")
    if not isinstance(title, str) or not title.strip() or not isinstance(exam_type, str) or not exam_type.strip():
        return None, "title and examType are required."
    if not isinstance(subjects, list) or not subjects or any(not isinstance(x, str) or not x.strip() for x in subjects):
        return None, "subjects must be a non-empty list of subject names."
    subjects = list(dict.fromkeys(x.strip() for x in subjects))
    raw_year = data.get("year", None)
    year = None
    if raw_year not in (None, ""):
        try:
            year = int(raw_year)
        except (TypeError, ValueError):
            return None, "year must be a valid integer when provided."
    try:
        duration = int(data.get("duration", 60))
        if duration <= 0:
            raise ValueError
    except (TypeError, ValueError):
        return None, "duration must be a positive integer."
    scheduled_at, error = parse_scheduled_at(data.get("scheduledAt"))
    if error:
        return None, error
    return {"title": title.strip(), "examType": exam_type.strip(), "subjects": subjects,
            "year": year, "duration": duration, "scheduled_at": scheduled_at}, None


@app.route("/api/admin/create-exam", methods=["POST"])
@roles_required("school_admin", "exam_officer")
def create_exam():
    incoming = json_body()
    data, error = validate_exam_payload(incoming)
    if error:
        return api_error(error)
    initial_questions = incoming.get("questions", [])
    if not isinstance(initial_questions, list):
        return api_error("questions must be a list when provided.")
    prepared_questions = []
    # Validate the whole payload before writing anything, so a bad CSV-like row
    # cannot leave a half-created exam behind.
    shell_exam = Exam(
        id=-1, title=data["title"], examType=data["examType"], subject=",".join(data["subjects"]))
    for index, question_data in enumerate(initial_questions, start=1):
        if not isinstance(question_data, dict):
            return api_error(f"Question {index} must be an object.")
        question_data = dict(question_data)
        opts = question_data.get("options")
        if isinstance(opts, list) and len(opts) == 4:
            question_data["options"] = dict(zip("ABCD", opts))
        validated, question_error = validate_question_payload(
            question_data, shell_exam)
        if question_error:
            return api_error(f"Question {index}: {question_error}")
        prepared_questions.append(validated)
    school_id = g.current_user.school_id
    exam = Exam(title=data["title"], examType=data["examType"], subject=",".join(data["subjects"]),
                year=data["year"], duration=data["duration"], scheduled_at=data["scheduled_at"],
                totalQuestions=len(prepared_questions), school_id=school_id)
    db.session.add(exam)
    db.session.flush()
    for subject in data["subjects"]:
        db.session.add(ExamSubject(exam_id=exam.id, name=subject))
    for question in prepared_questions:
        q_year = question.get("year")
        if q_year is None:
            db.session.rollback()
            return api_error("Each question must include its original examination year.")
        db.session.add(Question(examId=exam.id, school_id=school_id, examType=exam.examType,
                                subject=question["subject"], topic=question.get("topic"), question=question["question"],
                                options=question["options"], answer=question["answer"],
                                explanation=question["explanation"], year=q_year,
                                image_path=question["image_path"]))
    db.session.commit()
    return jsonify(success=True, exam_id=exam.id, message=f"{exam.title} saved"), 201


@app.route("/api/admin/exam/<int:exam_id>", methods=["PUT", "DELETE"])
@roles_required("school_admin", "exam_officer")
def manage_exam(exam_id):
    exam = Exam.query.filter_by(
        id=exam_id, school_id=g.current_user.school_id).first()
    if not exam:
        return api_error("Exam not found.", 404, "exam_not_found")
    if request.method == "DELETE":
        Question.query.filter_by(examId=exam.id, school_id=g.current_user.school_id).delete(
            synchronize_session=False)
        ExamSubject.query.filter_by(exam_id=exam.id).delete(
            synchronize_session=False)
        Attempt.query.filter_by(exam_id=exam.id).delete(synchronize_session=False)
        CBTResult.query.filter_by(exam_id=exam.id).delete(synchronize_session=False)
        db.session.delete(exam)
        db.session.commit()
        return jsonify(success=True, message="Exam deleted.")
    data = json_body()
    if "title" in data and isinstance(data["title"], str) and data["title"].strip():
        exam.title = data["title"].strip()
    if "examType" in data and isinstance(data["examType"], str) and data["examType"].strip():
        exam.examType = data["examType"].strip()
    if "duration" in data:
        try:
            value = int(data["duration"])
            if value <= 0:
                raise ValueError
            exam.duration = value
        except (TypeError, ValueError):
            return api_error("duration must be a valid integer greater than zero.")
    # exam-level year is not required/used for question filtering; keep only for backward-compatible records
    if "year" in data and data.get("year") not in (None, ""):
        try:
            exam.year = int(data["year"])
        except (TypeError, ValueError):
            pass
    if "scheduledAt" in data:
        scheduled_at, error = parse_scheduled_at(data["scheduledAt"])
        if error:
            return api_error(error)
        exam.scheduled_at = scheduled_at
    if "subjects" in data:
        if not isinstance(data["subjects"], list) or not data["subjects"] or any(not isinstance(x, str) or not x.strip() for x in data["subjects"]):
            return api_error("subjects must be a non-empty list of subject names.")
        names = list(dict.fromkeys(x.strip() for x in data["subjects"]))
        old_names = set(subjects_for_exam(exam))
        if old_names != set(names) and Question.query.filter_by(examId=exam.id, school_id=exam.school_id).count():
            return api_error("Subjects cannot be changed after questions have been added.")
        ExamSubject.query.filter_by(exam_id=exam.id).delete(
            synchronize_session=False)
        for name in names:
            db.session.add(ExamSubject(exam_id=exam.id, name=name))
        exam.subject = ",".join(names)
    db.session.commit()
    return jsonify(success=True)


def validate_question_payload(data, exam):
    subject = data.get("subject")
    question = data.get("question")
    options = data.get("options")
    answer = data.get("correctAnswer")
    if not isinstance(subject, str) or not subject.strip() or subject.strip() not in subjects_for_exam(exam):
        return None, "subject must be configured for this exam."
    if not isinstance(question, str) or not question.strip():
        return None, "question is required."
    if not isinstance(options, dict) or set(options.keys()) != {"A", "B", "C", "D"} or any(
        not isinstance(options.get(letter), str) or not options[letter].strip() for letter in "ABCD"
    ):
        return None, "options must contain non-empty A, B, C, and D values."
    if answer not in {"A", "B", "C", "D"}:
        return None, "correctAnswer must be A, B, C, or D."
    image_url = data.get("imageUrl")
    if image_url not in (None, ""):
        if not is_valid_question_image_url(image_url):
            return None, "imageUrl must be a valid HTTP(S) URL or a relative upload path."
        image_path = image_url
    else:
        image_path = data.get("image_path")
    topic = data.get("topic")
    topic_value = topic.strip() if isinstance(topic, str) and topic.strip() else None
    raw_year = data.get("year", None)
    if raw_year in (None, ""):
        return None, "year is required for each question."
    try:
        year_value = int(str(raw_year).strip())
    except (TypeError, ValueError):
        return None, "year must be a valid four-digit year (1000-9999)."
    if year_value < 1000 or year_value > 9999:
        return None, "year must be a valid four-digit year (1000-9999)."
    return {"subject": subject.strip(), "question": question.strip(),
            "options": {key: options[key].strip() for key in "ABCD"}, "answer": answer,
            "explanation": data.get("explanation", "") or "", "image_path": image_path,
            "topic": topic_value, "year": year_value}, None


@app.route("/api/admin/question/<int:question_id>", methods=["PUT", "DELETE"])
@roles_required("school_admin", "exam_officer")
def admin_manage_exam_question(question_id):
    q = Question.query.filter_by(id=question_id, school_id=g.current_user.school_id).first()
    if not q or q.examId is None:
        return api_error("Question not found.", 404, "question_not_found")
    exam = Exam.query.filter_by(id=q.examId, school_id=g.current_user.school_id).first()
    if not exam:
        return api_error("Exam not found.", 404, "exam_not_found")
    if request.method == "DELETE":
        image_path = q.image_path
        db.session.delete(q)
        db.session.flush()
        exam.totalQuestions = Question.query.filter_by(examId=exam.id, school_id=g.current_user.school_id).count()
        db.session.commit()
        if image_path:
            remove_stored_file(image_path)
        return jsonify(success=True)

    data = json_body()
    existing_year = q.year
    payload = {
        "subject": data.get("subject", q.subject),
        "question": data.get("question", q.question),
        "options": data.get("options", q.options),
        "correctAnswer": data.get("correctAnswer", data.get("answer", q.answer)),
        "explanation": data.get("explanation", q.explanation or ""),
        "topic": data.get("topic", q.topic),
        "year": data.get("year", existing_year),
        "imageUrl": data.get("imageUrl", data.get("image_path", q.image_path)),
    }
    if "year" in data and str(data.get("year", "")).strip() == "" and existing_year is not None:
        payload["year"] = existing_year
    validated, error = validate_question_payload(payload, exam)
    if error:
        return api_error(error)
    if validated.get("year") is None:
        if existing_year is None:
            return api_error("year is required for each question.")
        validated["year"] = existing_year

    q.subject = validated["subject"]
    q.topic = validated.get("topic")
    q.question = validated["question"]
    q.options = validated["options"]
    q.answer = validated["answer"]
    q.explanation = validated["explanation"]
    q.year = validated["year"]
    if "imageUrl" in data or "image_path" in data:
        old_image_path = q.image_path
        new_image_path = validated["image_path"]
        if old_image_path and old_image_path != new_image_path:
            remove_stored_file(old_image_path)
        q.image_path = new_image_path
    db.session.commit()
    return jsonify(success=True, question={
        "id": q.id, "examId": q.examId, "subject": q.subject, "topic": q.topic,
        "question": q.question, "options": q.options, "answer": q.answer,
        "explanation": q.explanation, "year": q.year,
        "image_path": q.image_path, "image_url": get_image_url(q.image_path),
    })


@app.route("/api/admin/add-question", methods=["POST"])
@roles_required("school_admin", "exam_officer")
def add_question():
    multipart = request.mimetype == "multipart/form-data"
    data = request.form.to_dict() if multipart else json_body()
    if multipart and isinstance(data.get("options"), str):
        try:
            data["options"] = json.loads(data["options"])
        except (TypeError, ValueError):
            return api_error("options must be valid JSON containing A, B, C, and D.")
    try:
        exam_id = int(data.get("examId"))
    except (TypeError, ValueError):
        return api_error("examId must be a valid integer.")
    exam = Exam.query.filter_by(
        id=exam_id, school_id=g.current_user.school_id).first()
    if not exam:
        return api_error("Exam not found in your school.", 404, "exam_not_found")
    validated, error = validate_question_payload(data, exam)
    if error:
        return api_error(error)

    file = request.files.get("image") if multipart else None
    if file and file.filename:
        if not allowed_file(file.filename):
            return api_error("Invalid image file type.")
        image_path, storage_error = store_question_image(file)
        if storage_error:
            return api_error(storage_error, 503, "image_storage_unavailable")
        validated["image_path"] = image_path
    q_year = validated.get("year")
    if q_year is None:
        return api_error("year is required for each question.")
    row = Question(examId=exam.id, school_id=exam.school_id, examType=exam.examType,
                   subject=validated["subject"], topic=validated.get("topic"), question=validated["question"],
                   options=validated["options"], answer=validated["answer"],
                   explanation=validated["explanation"], year=q_year, image_path=validated["image_path"])
    db.session.add(row)
    db.session.flush()
    exam.totalQuestions = Question.query.filter_by(
        examId=exam.id, school_id=exam.school_id).count()
    db.session.commit()
    return jsonify(success=True, id=row.id, examId=exam.id, subject=row.subject,
                   topic=row.topic,
                   image_path=row.image_path, image_url=get_image_url(row.image_path)), 201


@app.route("/api/admin/import-questions", methods=["POST"])
@app.route("/api/admin/import-questions-zip", methods=["POST"])
@roles_required("school_admin", "exam_officer")
def import_questions_zip():
    return handle_question_import(
        is_zip_endpoint=request.path == "/api/admin/import-questions-zip")


@app.route("/api/admin/import-questions-csv", methods=["POST"])
@roles_required("school_admin", "exam_officer")
def import_questions_csv():
    """CSV-plus-images import used by the Admin question import flow."""
    return handle_question_import(is_zip_endpoint=False)


def handle_question_import(is_zip_endpoint):
    if request.content_length and request.content_length > MAX_QUESTION_IMPORT_REQUEST_BYTES:
        error = "The import request must be 56 MB or smaller."
        return jsonify(success=False, error=error, errors=[error]), 413

    try:
        exam_id = int(request.form.get("examId", ""))
    except (TypeError, ValueError):
        return api_error("examId must be a valid integer.")
    exam = Exam.query.filter_by(
        id=exam_id, school_id=g.current_user.school_id).first()
    if not exam:
        return api_error("Exam not found in your school.", 404, "exam_not_found")

    csv_file = request.files.get("csv")
    if csv_file:
        csv_contents, images, import_error, status = read_question_import_upload(
            csv_file, request.files.getlist("images"))
        if import_error:
            return jsonify(success=False, error=import_error, errors=[import_error]), status
        prepared, csv_error = parse_question_import_csv(
            csv_contents, images, exam)
        if csv_error:
            return jsonify(success=False, error=csv_error, errors=[csv_error]), 400

        stored_images = {}
        for _, image_name in prepared:
            if not image_name or image_name in stored_images:
                continue
            image_file = FileStorage(
                stream=io.BytesIO(images[image_name]),
                filename=image_name.replace("\\", "/").rsplit("/", 1)[-1],
            )
            image_path, storage_error = store_question_image(image_file)
            if storage_error:
                remove_stored_question_images(stored_images.values())
                return jsonify(
                    success=False, error=storage_error, errors=[storage_error]
                ), 503
            stored_images[image_name] = image_path

        try:
            for question, image_name in prepared:
                image_path = (
                    stored_images[image_name] if image_name
                    else question["image_path"]
                )
                q_year = question.get("year")
                if q_year is None:
                    remove_stored_question_images(stored_images.values())
                    db.session.rollback()
                    return api_error("Each question must include its original examination year.")
                db.session.add(Question(
                    examId=exam.id,
                    school_id=exam.school_id,
                    examType=exam.examType,
                    subject=question["subject"],
                    topic=question.get("topic"),
                    question=question["question"],
                    options=question["options"],
                    answer=question["answer"],
                    explanation=question["explanation"],
                    year=q_year,
                    image_path=image_path,
                ))
            db.session.flush()
            exam.totalQuestions = Question.query.filter_by(
                examId=exam.id, school_id=exam.school_id).count()
            db.session.commit()
        except Exception:
            db.session.rollback()
            remove_stored_question_images(stored_images.values())
            app.logger.exception(
                "Bulk question import failed for exam %s", exam.id)
            error = "Could not save the imported questions."
            return jsonify(success=False, error=error, errors=[error]), 500

        matched_images = sum(1 for _, image_name in prepared if image_name)
        return jsonify(
            success=True,
            exam_id=exam.id,
            questionsFound=len(prepared),
            questionsImported=len(prepared),
            imagesUploaded=len(stored_images),
            imagesMatched=matched_images,
            errors=[],
            message=f"Imported {len(prepared)} questions.",
        ), 201

    if not is_zip_endpoint:
        error = "Upload one CSV file in the csv field."
        return jsonify(success=False, error=error, errors=[error]), 400

    archive_file = request.files.get("file")
    if not archive_file or not archive_file.filename:
        return api_error("Upload a ZIP file in the file field.")

    csv_contents, images, archive_error, status = read_question_import_archive(
        archive_file)
    if archive_error:
        return api_error(archive_error, status)
    prepared, csv_error = parse_question_import_csv(csv_contents, images, exam)
    if csv_error:
        return api_error(csv_error)

    stored_images = {}
    for _, image_member in prepared:
        if image_member and image_member not in stored_images:
            image_file = FileStorage(
                stream=io.BytesIO(images[image_member]),
                filename=image_member.rsplit("/", 1)[-1],
            )
            image_path, storage_error = store_question_image(image_file)
            if storage_error:
                return api_error(storage_error, 503, "image_storage_unavailable")
            stored_images[image_member] = image_path

    try:
        for question, image_member in prepared:
            image_path = stored_images.get(
                image_member) if image_member else question["image_path"]
            q_year = question.get("year")
            if q_year is None:
                remove_stored_question_images(stored_images.values())
                db.session.rollback()
                return api_error("Each question must include its original examination year.")
            db.session.add(Question(
                examId=exam.id,
                school_id=exam.school_id,
                examType=exam.examType,
                subject=question["subject"],
                topic=question.get("topic"),
                question=question["question"],
                options=question["options"],
                answer=question["answer"],
                explanation=question["explanation"],
                year=q_year,
                image_path=image_path,
            ))
        db.session.flush()
        exam.totalQuestions = Question.query.filter_by(
            examId=exam.id, school_id=exam.school_id).count()
        db.session.commit()
    except Exception:
        db.session.rollback()
        app.logger.exception(
            "Bulk question import failed for exam %s", exam.id)
        return api_error("Could not save the imported questions.", 500, "question_import_failed")

    return jsonify(
        success=True,
        exam_id=exam.id,
        imported=len(prepared),
        message=f"Imported {len(prepared)} questions.",
    ), 201


@app.route("/api/upload/question-image", methods=["POST"])
@app.route("/api/admin/upload-question-image", methods=["POST"])
@roles_required("school_admin", "exam_officer")
def upload_question_image():
    file = request.files.get("image")
    if not file or not file.filename:
        return api_error("No image file was provided.")
    extension = file.filename.rsplit(".", 1)[1].lower() if "." in file.filename else ""
    if extension not in {"png", "jpg", "jpeg", "webp"}:
        return api_error("Invalid image type. Use PNG, JPG, JPEG, or WEBP.")
    file.seek(0, os.SEEK_END)
    size = file.tell()
    file.seek(0)
    if size > 5 * 1024 * 1024:
        return api_error("Image must be 5 MB or smaller.")
    path, storage_error = store_question_image(file)
    if storage_error:
        return api_error(storage_error, 503, "image_storage_unavailable")
    image_url = get_image_url(path)
    return jsonify(success=True, image_path=path, image_url=image_url,
                   imageUrl=image_url)


@app.route("/api/admin/overview", methods=["GET"])
@roles_required("school_admin", "teacher", "exam_officer")
def admin_overview():
    school_id = g.current_user.school_id
    now = utcnow()
    exam_ids = db.session.query(Exam.id).filter_by(
        school_id=school_id).subquery()
    exams_count = Exam.query.filter_by(school_id=school_id).count()
    subjects_count = ExamSubject.query.filter(
        ExamSubject.exam_id.in_(exam_ids)).count()
    questions_count = Question.query.filter_by(school_id=school_id).count()
    students = User.query.filter_by(school_id=school_id, role="student")
    enrolled = students.count()
    active = students.filter(User.account_status == "active",
                             User.last_seen_at >= now - timedelta(minutes=5)).count()
    attempts = Attempt.query.filter_by(school_id=school_id)
    attempt_count = attempts.count()
    average_score = db.session.query(func.avg((Attempt.score * 100.0) / Attempt.total)).filter(
        Attempt.school_id == school_id, Attempt.total > 0
    ).scalar() if attempt_count else None
    recent = []
    if attempt_count:
        rows = attempts.order_by(Attempt.completed_at.desc()).limit(10).all()
        for row in rows:
            exam = db.session.get(Exam, row.exam_id)
            student = db.session.get(User, row.student_id)
            if exam and exam.school_id == school_id and student and student.school_id == school_id:
                recent.append({"attemptId": row.id, "studentId": row.student_id,
                               "studentName": student.username, "examId": exam.id,
                               "examTitle": exam.title, "subject": row.subject,
                               "score": row.score, "total": row.total,
                               "percentage": row.percentage, "completedAt": iso_utc(row.completed_at)})
    return jsonify({"counts": {"exams": exams_count, "configuredSubjects": subjects_count,
                               "questions": questions_count, "enrolledStudents": enrolled,
                               "activeStudents": active},
                    "performance": {"averageScore": round(float(average_score), 2) if average_score is not None else None,
                                    "attemptCount": attempt_count,
                                    "available": attempt_count > 0},
                    "recentExamActivity": recent if attempt_count else None})


@app.route("/api/admin/upcoming-exams", methods=["GET"])
@roles_required("school_admin", "teacher", "exam_officer")
def admin_upcoming_exams():
    try:
        limit = min(100, max(1, int(request.args.get("limit", "10"))))
    except ValueError:
        return api_error("limit must be an integer.")
    query = Exam.query.filter(
        Exam.school_id == g.current_user.school_id,
        Exam.scheduled_at >= utcnow(),
    )
    total = query.count()
    exams = query.order_by(Exam.scheduled_at.asc(),
                           Exam.id.asc()).limit(limit).all()
    result = []
    for exam in exams:
        question_count = Question.query.filter_by(
            examId=exam.id, school_id=g.current_user.school_id).count()
        result.append({
            "id": exam.id,
            "title": exam.title,
            "examType": exam.examType,
            "scheduledAt": iso_utc(exam.scheduled_at),
            "duration": exam.duration,
            "subjects": subjects_for_exam(exam),
            "totalQuestions": question_count,
        })
    return jsonify({"exams": result, "total": total})


@app.route("/api/admin/students", methods=["GET"])
@roles_required("school_admin", "teacher", "exam_officer")
def admin_students():
    try:
        page = max(1, int(request.args.get("page", "1")))
        limit = min(200, max(1, int(request.args.get("limit", "50"))))
    except ValueError:
        return api_error("page and limit must be integers.")
    query = User.query.filter_by(
        school_id=g.current_user.school_id, role="student")
    search = (request.args.get("search") or "").strip()
    if search:
        needle = f"%{search}%"
        query = query.filter(
            or_(User.username.ilike(needle), User.email.ilike(needle)))
    class_id = request.args.get("classId")
    if class_id:
        try:
            class_id = int(class_id)
        except ValueError:
            return api_error("classId must be an integer.")
        school_class = SchoolClass.query.filter_by(
            id=class_id, school_id=g.current_user.school_id).first()
        if not school_class:
            return api_error("Class not found.", 404, "class_not_found")
        query = query.filter(User.class_id == class_id)
    total = query.count()
    pages = max(1, (total + limit - 1) // limit)
    page = min(page, pages)
    rows = query.order_by(User.username.asc(), User.id.asc()).offset(
        (page - 1) * limit).limit(limit).all()
    return jsonify({"students": [student_payload(row) for row in rows],
                    "pagination": {"page": page, "limit": limit, "total": total,
                                   "pages": pages, "totalPages": pages}})


def parse_iso_date(value, field):
    if not value:
        return None, None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).replace(tzinfo=None), None
    except (TypeError, ValueError):
        return None, f"{field} must be an ISO date or datetime."


@app.route("/api/admin/students/<int:student_id>/performance", methods=["GET"])
@roles_required("school_admin", "teacher", "exam_officer")
def student_performance(student_id):
    school_id = g.current_user.school_id
    student = User.query.filter_by(
        id=student_id, school_id=school_id, role="student").first()
    if not student:
        return api_error("Student not found.", 404, "student_not_found")
    start, error = parse_iso_date(request.args.get("from"), "from")
    if error:
        return api_error(error)
    end, error = parse_iso_date(request.args.get("to"), "to")
    if error:
        return api_error(error)
    query = Attempt.query.filter_by(student_id=student.id, school_id=school_id)
    if start:
        query = query.filter(Attempt.completed_at >= start)
    if end:
        query = query.filter(Attempt.completed_at <= end)
    rows = query.order_by(Attempt.completed_at.asc()).all()
    history = []
    grouped = {}
    for row in rows:
        exam = Exam.query.filter_by(
            id=row.exam_id, school_id=school_id).first()
        if not exam:
            continue
        history.append({"attemptId": row.id, "examId": exam.id, "examTitle": exam.title,
                        "subject": row.subject, "score": row.score, "total": row.total,
                        "percentage": row.percentage, "completedAt": iso_utc(row.completed_at)})
        grouped.setdefault(row.subject, []).append(row)
    by_subject = []
    for subject, subject_rows in sorted(grouped.items()):
        percentages = [
            row.percentage for row in subject_rows if row.percentage is not None]
        by_subject.append({"subject": subject, "completedAttempts": len(subject_rows),
                           "averageScore": round(sum(percentages) / len(percentages), 2) if percentages else None,
                           "scoreHistory": [{"score": row.score, "total": row.total,
                                             "percentage": row.percentage,
                                             "completedAt": iso_utc(row.completed_at)} for row in subject_rows]})
    return jsonify({"student": student_payload(student), "completedAttempts": len(history),
                    "scoreHistory": history, "resultsBySubject": by_subject})


@app.route("/api/students/me/heartbeat", methods=["POST"])
@roles_required("student")
def student_heartbeat():
    g.current_user.last_seen_at = utcnow()
    db.session.commit()
    return jsonify(success=True, lastSeenAt=iso_utc(g.current_user.last_seen_at))


@app.route("/api/attempts", methods=["POST"])
@roles_required("student")
def submit_attempt():
    data = json_body()
    try:
        exam_id = int(data.get("examId"))
        score = float(data.get("score"))
        total = float(data.get("total"))
    except (TypeError, ValueError):
        return api_error("examId, score, and total must be valid numbers.")
    subject = data.get("subject")
    if not (math.isfinite(score) and math.isfinite(total)) or total <= 0 or score < 0 or score > total:
        return api_error("score must be between zero and a positive total.")
    exam = Exam.query.filter_by(
        id=exam_id, school_id=g.current_user.school_id).first()
    if not exam:
        return api_error("Exam not found.", 404, "exam_not_found")
    if not isinstance(subject, str) or subject.strip() not in subjects_for_exam(exam):
        return api_error("subject must be configured for this exam.")
    client_attempt_id = data.get("clientAttemptId")
    if client_attempt_id is not None:
        client_attempt_id = str(client_attempt_id).strip()[:120] or None
    if client_attempt_id:
        existing = Attempt.query.filter_by(
            student_id=g.current_user.id,
            school_id=g.current_user.school_id,
            exam_id=exam.id,
            subject=subject.strip(),
            client_attempt_id=client_attempt_id,
        ).first()
        if existing:
            return jsonify(success=True, duplicate=True, attempt={
                "id": existing.id, "examId": existing.exam_id, "subject": existing.subject,
                "score": existing.score, "total": existing.total,
                "percentage": existing.percentage,
                "completedAt": iso_utc(existing.completed_at)})
    completed_at = utcnow()
    row = Attempt(student_id=g.current_user.id, school_id=g.current_user.school_id,
                  exam_id=exam.id, subject=subject.strip(), score=score, total=total,
                  completed_at=completed_at, client_attempt_id=client_attempt_id)
    # Reportable attempts feed the school dashboard. The result screen writes
    # the single aggregate row to the student's personal history endpoint.
    db.session.add(row)
    db.session.commit()
    return jsonify(success=True, attempt={"id": row.id, "examId": row.exam_id,
                                          "subject": row.subject, "score": row.score,
                                          "total": row.total, "percentage": row.percentage,
                                          "completedAt": iso_utc(row.completed_at)}), 201


# Legacy history routes are retained for the existing student client, but every read/write
# is tied to the current user. Only /api/attempts creates reportable exam attempts.
@app.route("/api/save-result", methods=["POST"])
@app.route("/api/history", methods=["POST"])
@roles_required("student")
def save_history_alias():
    data = json_body()
    try:
        score = float(data.get("score"))
        total = float(data.get("total"))
        if not (math.isfinite(score) and math.isfinite(total) and 0 <= score <= total and total > 0):
            raise ValueError
    except (TypeError, ValueError):
        return api_error("score and positive total must be valid; score cannot exceed total.")
    client_attempt_id = data.get("clientAttemptId")
    if client_attempt_id is not None:
        client_attempt_id = str(client_attempt_id).strip()[:120] or None
    if client_attempt_id:
        existing_result = CBTResult.query.filter_by(
            user_id=g.current_user.id,
            school_id=g.current_user.school_id,
            client_attempt_id=client_attempt_id,
        ).first()
        if existing_result:
            return jsonify(success=True, duplicate=True, id=existing_result.id, attemptId=None)
    attempt = None
    exam = None
    subject = None
    if data.get("examId") is not None or data.get("subject") is not None:
        try:
            exam_id = int(data.get("examId"))
        except (TypeError, ValueError):
            return api_error("examId must be a valid integer when recording an exam attempt.")
        exam = Exam.query.filter_by(
            id=exam_id, school_id=g.current_user.school_id).first()
        if not exam:
            return api_error("Exam not found.", 404, "exam_not_found")
        subject = data.get("subject")
        if not isinstance(subject, str) or subject.strip() not in subjects_for_exam(exam):
            return api_error("subject must be configured for this exam.")
        subject = subject.strip()
        attempt = Attempt.query.filter_by(
            student_id=g.current_user.id,
            school_id=g.current_user.school_id,
            exam_id=exam.id,
            subject=subject,
            client_attempt_id=f"{client_attempt_id}:{subject}" if client_attempt_id else None,
        ).first() if client_attempt_id else None
        if attempt is None:
            attempt = Attempt(student_id=g.current_user.id, school_id=g.current_user.school_id,
                              exam_id=exam.id, subject=subject, score=score, total=total,
                              completed_at=utcnow(),
                              client_attempt_id=f"{client_attempt_id}:{subject}" if client_attempt_id else None)
    completed_at = attempt.completed_at if attempt else utcnow()
    row = CBTResult(user_id=g.current_user.id, email=g.current_user.email,
                    title=str(data.get("title", "Practice Test"))[
                        :200], score=score, total=total,
                    duration=str(data.get("duration", "0m"))[:20], status=str(
                        data.get("status", "Failed"))[:20],
                    mode=str(data.get("mode", "exam"))[:20], examType=str(
                        data.get("examType", "JAMB"))[:80],
                    school_id=g.current_user.school_id, date=completed_at,
                    exam_id=exam.id if exam else None,
                    subject_name=subject,
                    completed_at=completed_at if exam else None,
                    client_attempt_id=client_attempt_id)
    db.session.add(row)
    if attempt:
        db.session.add(attempt)
    db.session.commit()
    return jsonify(success=True, id=row.id, attemptId=attempt.id if attempt else None), 201


@app.route("/api/history/<int:user_id>", methods=["GET"])
@roles_required("student")
def history(user_id):
    if user_id != g.current_user.id:
        return api_error("You can only read your own history.", 403, "forbidden")
    rows = CBTResult.query.filter_by(
        user_id=g.current_user.id, school_id=g.current_user.school_id).order_by(CBTResult.date.desc()).all()
    history_rows = []
    for row in rows:
        subjects = []
        if row.subject_name:
            subjects.append(row.subject_name)
        if row.exam_id and row.client_attempt_id:
            attempt_rows = Attempt.query.filter(
                Attempt.student_id == g.current_user.id,
                Attempt.school_id == g.current_user.school_id,
                Attempt.exam_id == row.exam_id,
                Attempt.client_attempt_id.like(f"{row.client_attempt_id}:%"),
            ).order_by(Attempt.completed_at.desc()).all()
            subjects.extend(attempt.subject for attempt in attempt_rows if attempt.subject)
        subjects = list(dict.fromkeys(subject for subject in subjects if subject))
        history_rows.append({"id": row.id, "title": row.title, "score": row.score, "total": row.total,
                             "duration": row.duration, "status": row.status, "mode": row.mode,
                             "examType": row.examType, "examId": row.exam_id,
                             "clientAttemptId": row.client_attempt_id,
                             "subject": row.subject_name or (subjects[0] if subjects else None),
                             "subjects": subjects,
                             "date": iso_utc(row.completed_at or row.date)})
    return jsonify(history_rows)


@app.route("/api/history/result/<int:result_id>", methods=["DELETE"])
@roles_required("student")
def delete_history_result(result_id):
    row = CBTResult.query.filter_by(id=result_id, user_id=g.current_user.id,
                                    school_id=g.current_user.school_id).first()
    if not row:
        return api_error("History record not found.", 404, "not_found")
    db.session.delete(row)
    db.session.commit()
    return jsonify(success=True)


@app.route("/api/history/<int:result_id>", methods=["DELETE"])
@roles_required("student")
def delete_history(result_id):
    row = CBTResult.query.filter_by(id=result_id, user_id=g.current_user.id,
                                    school_id=g.current_user.school_id).first()
    if not row:
        return api_error("History record not found.", 404, "not_found")
    db.session.delete(row)
    db.session.commit()
    return jsonify(success=True)


@app.route("/api/history/clear/<int:user_id>", methods=["DELETE"])
@roles_required("student")
def clear_history(user_id):
    if user_id != g.current_user.id:
        return api_error("You can only clear your own history.", 403, "forbidden")
    CBTResult.query.filter_by(
        user_id=g.current_user.id, school_id=g.current_user.school_id).delete()
    db.session.commit()
    return jsonify(success=True)


@app.cli.command("create-school-admin")
def create_school_admin_command():
    """Create a school and its first administrator without seeding fake data."""
    import click
    name = click.prompt("School name")
    email = click.prompt("Admin email").strip().lower()
    username = click.prompt("Admin display name")
    password = click.prompt(
        "Admin password", hide_input=True, confirmation_prompt=True)
    if len(password) < 8 or User.query.filter(func.lower(User.email) == email).first():
        raise click.ClickException(
            "Use a password of at least 8 characters and a new email address.")
    school = School(name=name.strip())
    db.session.add(school)
    db.session.flush()
    admin = User(username=username.strip(), email=email, password=generate_password_hash(password),
                 school_id=school.id, role="school_admin", account_status="active")
    db.session.add(admin)
    db.session.commit()
    click.echo(
        f"Created school {school.id} and school_admin account {admin.id}.")


@app.cli.command("create-school-user")
def create_school_user_command():
    """Create a teacher or exam officer in an existing school."""
    import click
    school_id = click.prompt("School ID", type=int)
    role = click.prompt("Role", type=click.Choice(
        ["teacher", "exam_officer", "student"], case_sensitive=False)).lower()
    email = click.prompt("Email").strip().lower()
    username = click.prompt("Display name")
    password = click.prompt("Password", hide_input=True,
                            confirmation_prompt=True)
    if not db.session.get(School, school_id):
        raise click.ClickException("School not found.")
    if len(password) < 8 or User.query.filter(func.lower(User.email) == email).first():
        raise click.ClickException(
            "Use a password of at least 8 characters and a new email address.")
    user = User(username=username.strip(), email=email, password=generate_password_hash(password),
                school_id=school_id, role=role, account_status="active")
    db.session.add(user)
    db.session.commit()
    click.echo(f"Created {role} account {user.id} for school {school_id}.")


@app.cli.command("create-school-class")
def create_school_class_command():
    """Create a class in a school for enrollment and roster filtering."""
    import click
    school_id = click.prompt("School ID", type=int)
    name = click.prompt("Class name").strip()
    if not db.session.get(School, school_id):
        raise click.ClickException("School not found.")
    if not name or SchoolClass.query.filter_by(school_id=school_id, name=name).first():
        raise click.ClickException(
            "Class name is empty or already exists in this school.")
    row = SchoolClass(school_id=school_id, name=name)
    db.session.add(row)
    db.session.commit()
    click.echo(f"Created class {row.id} for school {school_id}.")


@app.cli.command("set-school-user-role")
def set_school_user_role_command():
    """Assign a provisioned account its school role from the command line."""
    import click
    user_id = click.prompt("User ID", type=int)
    role = click.prompt("Role", type=click.Choice(
        sorted(VALID_ROLES), case_sensitive=False)).lower()
    user = db.session.get(User, user_id)
    if not user:
        raise click.ClickException("User not found.")
    if role == "owner":
        if (user.email or "").strip().lower() != OWNER_EMAIL:
            raise click.ClickException("Owner role may only be assigned to the configured owner account.")
        user.is_owner = True
        user.account_status = "active"
    elif is_owner_account(user):
        raise click.ClickException("Owner privileges cannot be removed or reassigned through this command.")
    user.role = role
    db.session.commit()
    click.echo(f"Set account {user.id} to {role} in school {user.school_id}.")


@app.cli.command("assign-legacy-data")
def assign_legacy_data_command():
    """Assign unscoped records from the old single-school schema to one school."""
    import click
    school_id = click.prompt("Target school ID", type=int)
    if not db.session.get(School, school_id):
        raise click.ClickException("School not found.")
    if not click.confirm("Assign all currently unscoped users, exams, questions, and results to this school?"):
        click.echo("No records changed.")
        return
    User.query.filter_by(school_id=None).update(
        {"school_id": school_id}, synchronize_session=False)
    Exam.query.filter_by(school_id=None).update(
        {"school_id": school_id}, synchronize_session=False)
    Question.query.filter_by(school_id=None).update(
        {"school_id": school_id}, synchronize_session=False)
    CBTResult.query.filter_by(school_id=None).update(
        {"school_id": school_id}, synchronize_session=False)
    for exam in Exam.query.filter_by(school_id=school_id).all():
        for subject in [s.strip() for s in (exam.subject or "").split(",") if s.strip()]:
            if not ExamSubject.query.filter_by(exam_id=exam.id, name=subject).first():
                db.session.add(ExamSubject(exam_id=exam.id, name=subject))
        exam.totalQuestions = Question.query.filter_by(
            examId=exam.id, school_id=school_id).count()
    db.session.commit()
    click.echo(
        "Legacy records assigned. Review memberships and account roles before enabling sign-in.")


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "5000")))
# --- Study question management (admin) and student study-mode access ---

STUDY_EXAM_TYPES = {"JAMB", "WAEC", "NECO", "Post-UTME", "CBT"}
STUDY_SUBJECTS_BY_EXAM = {
    "JAMB": [
        "English Language", "Mathematics", "Physics", "Chemistry", "Biology",
        "Government", "Economics", "Literature in English", "Christian Religious Studies",
        "Geography", "Agricultural Science", "Commerce", "Principles of Accounting",
        "History", "Business Studies",
    ],
    "WAEC": [
        "English Language", "Mathematics", "Physics", "Chemistry", "Biology",
        "Government", "Economics", "Literature in English", "Christian Religious Studies",
        "Geography", "Agricultural Science", "Commerce", "Principles of Accounting",
        "History",
    ],
    "NECO": [
        "English Language", "Mathematics", "Physics", "Chemistry", "Biology",
        "Government", "Economics", "Literature in English", "Christian Religious Studies",
        "Geography", "Agricultural Science", "Commerce", "Principles of Accounting",
    ],
    "Post-UTME": [
        "English Language", "Mathematics", "Physics", "Chemistry", "Biology",
        "General Knowledge", "Current Affairs",
    ],
    "CBT": [
        "English Language", "Mathematics", "Physics", "Chemistry", "Biology",
        "Government", "Economics", "General Knowledge", "Computer Science",
    ],
}
STUDY_TOPICS_BY_SUBJECT = {
    "English Language": ["Lexis & Structure", "Oral English", "Comprehension", "Summary", "Essay Writing"],
    "Mathematics": ["Algebra", "Trigonometry", "Probability", "Calculus", "Geometry", "Statistics", "Number & Numeration"],
    "Physics": ["Mechanics", "Electricity", "Waves", "Modern Physics", "Heat", "Optics"],
    "Chemistry": [
        "Physical and Chemical Changes",
        "Matter and Materials",
        "Atomic Structure and Bonding",
        "Periodic Table",
        "Gas Laws",
        "Chemical Reactions and Equations",
        "Acids, Bases and Salts",
        "Oxidation and Reduction",
        "Electrolysis",
        "Energetics",
        "Reaction Rates and Equilibrium",
        "Organic Chemistry",
        "Metals and Extraction",
        "Water and Solutions",
        "Pollution and Environment",
        "Mole Concept and Stoichiometry",
        "Separation Techniques",
        "Chemical Industries",
    ],
    "Biology": ["Cell Biology", "Genetics", "Ecology", "Human Anatomy", "Reproduction", "Evolution"],
    "Christian Religious Studies": [
        "Creation and the Fall",
        "Patriarchs",
        "Exodus and the Law",
        "Joshua and the Judges",
        "Kings and Prophets",
        "The Gospels",
        "Parables and Miracles",
        "The Passion and Resurrection",
        "The Early Church",
        "Paul and the Epistles",
        "Christian Life and Ethics",
        "The Second Coming",
    ],
    "Government": [
        "Elements of Government",
        "Principles of Government",
        "Constitution",
        "Institutions of Government",
        "Political Parties and Pressure Groups",
        "Elections",
        "Citizenship and Public Opinion",
        "Colonial Administration",
        "Nationalism",
        "Constitutional Development in Nigeria",
        "Federalism",
        "Local Government",
        "Public Corporations",
        "Nigeria's Foreign Policy",
        "International Organizations",
        "Political Ideologies",
        "Civil Service",
        "Legislature",
        "Executive",
        "Judiciary",
        "Rule of Law and Human Rights",
    ],
    "Economics": [
        "Basic Economic Concepts",
        "Economic Systems",
        "Demand and Supply",
        "Consumer Behaviour",
        "Production and Costs",
        "Market Structures",
        "National Income",
        "Money and Banking",
        "Inflation",
        "Fiscal Policy and Public Finance",
        "Agriculture",
        "Industry and Petroleum",
        "Population and Labour",
        "International Trade",
        "Economic Growth and Development",
        "Statistics for Economics",
        "Business Structures",
    ],
    "Literature in English": [
        "Literary Appreciation",
        "Literary Terms and Devices",
        "Figures of Speech",
        "Poetry",
        "Drama",
        "Prose",
        "Themes and Characterization",
        "Plot and Setting",
        "Genres and Types of Literature",
        "Prescribed Literary Texts",
    ],

    "Geography": ["Physical Geography", "Human Geography", "Map Reading", "Environmental Studies"],
    "Agricultural Science": ["Crop Production", "Animal Husbandry", "Soil Science", "Farm Management"],
    "Commerce": [
        "Meaning and Scope of Commerce",
        "Occupation",
        "Production",
        "Trade",
        "Purchase and Sale of Goods",
        "Aids to Trade",
        "Business Units",
        "Financing Business",
        "Trade Associations",
        "Money",
        "Stock Exchange",
        "Elements of Business Management",
        "Elements of Marketing",
        "Legal Aspects of Business",
        "ICT",
        "Business Environment and Social Responsibility",
    ],
    "Principles of Accounting": ["Double Entry", "Trial Balance", "Final Accounts", "Partnership"],
    "History": ["Pre-Colonial", "Colonial Era", "Independence", "World History"],
    "Business Studies": ["Office Practice", "Business Law", "Management", "Entrepreneurship"],
    "General Knowledge": ["Current Affairs", "Science & Technology", "Civics", "General Studies"],
    "Current Affairs": ["National Affairs", "International Affairs", "Education", "Sports"],
    "Computer Science": ["Computer Fundamentals", "Programming Basics", "Networking", "Data Processing"],
}


def normalize_label(value):
    if value is None:
        return ""
    text = str(value)
    # strip BOM and normalize whitespace
    text = text.replace("\ufeff", "").strip()
    return " ".join(text.split())


def normalize_study_exam_type(value):
    text = normalize_label(value)
    if not text:
        return None
    lower = text.lower().replace("-", " ").replace("_", " ")
    compact = "".join(lower.split())
    if lower == "jamb" or compact == "jamb":
        return "JAMB"
    if lower == "waec" or compact == "waec":
        return "WAEC"
    if lower == "neco" or compact == "neco":
        return "NECO"
    if lower in {"post utme", "postutme", "putme"} or compact in {"postutme", "putme"}:
        return "Post-UTME"
    if lower == "cbt" or compact == "cbt":
        return "CBT"
    for item in STUDY_EXAM_TYPES:
        if item.lower() == lower or "".join(item.lower().replace("-", " ").split()) == compact:
            return item
    return None


def valid_study_subject(exam_type, subject):
    subject = normalize_label(subject)
    if not subject:
        return False
    return subject in STUDY_SUBJECTS_BY_EXAM.get(exam_type, [])


def valid_study_topic(subject, topic):
    topic = normalize_label(topic)
    if not topic:
        return False
    allowed = STUDY_TOPICS_BY_SUBJECT.get(subject)
    if allowed is None:
        return True
    return topic in allowed or topic in STUDY_TOPICS_BY_SUBJECT.get(subject, [])


def validate_study_image_url(value):
    if value in (None, ""):
        return None, None
    if not isinstance(value, str):
        return None, "imageUrl must be a string."
    image_url = value.strip()
    if not image_url:
        return None, None
    if len(image_url) > 1000:
        return None, "imageUrl is too long."
    if not is_valid_question_image_url(image_url):
        return None, "imageUrl must be a valid HTTP(S) URL or a relative upload path."
    return image_url, None


def is_valid_question_image_url(value):
    if not isinstance(value, str):
        return False
    image_url = value.strip()
    if not image_url or image_url.startswith("//") or len(image_url) > 1000 or re.search(r"%(?![0-9a-fA-F]{2})", image_url):
        return False
    if image_url.startswith("/") or re.match(r"^(uploads|questions)/", image_url, re.IGNORECASE):
        return True
    try:
        parsed = urlsplit(image_url)
        if parsed.scheme.lower() in {"http", "https"} and parsed.hostname:
            parsed.port
            return not parsed.username and not parsed.password and not any(ch.isspace() for ch in image_url)
    except Exception:
        return False
    return False


# Best-effort owner access provisioning (runs after models/helpers are defined).
with app.app_context():
    ensure_owner_access()
    ensure_question_year_integrity()


def study_question_to_dict(q, include_answer=True):
    data = {
        "id": q.id,
        "examType": q.examType,
        "exam_type": q.examType,
        "subject": q.subject,
        "topic": q.topic,
        "year": q.year,
        "question": q.question,
        "options": q.options,
        "explanation": q.explanation or "",
        "imageUrl": get_image_url(q.image_path),
        "image_path": q.image_path,
    }
    if include_answer:
        data["answer"] = q.answer
        data["correctAnswer"] = q.answer
    return data


def validate_study_question_payload(data, school_id=None, exclude_id=None):
    exam_type = normalize_study_exam_type(data.get("examType") or data.get("exam_type"))
    subject = normalize_label(data.get("subject"))
    topic = normalize_label(data.get("topic"))
    question = normalize_label(data.get("question"))
    options = data.get("options")
    answer = str(data.get("correctAnswer") or data.get("answer") or "").strip().upper()
    explanation = data.get("explanation") or ""
    year_raw = data.get("year")

    if not exam_type:
        return None, "A valid exam type (JAMB, WAEC, NECO, Post-UTME, CBT) is required."
    if not subject:
        return None, "Subject is required."
    if not valid_study_subject(exam_type, subject):
        return None, f"Subject is not valid for {exam_type}."
    if not topic:
        return None, "Topic is required."
    # allow custom topics when subject not in predefined map, but require non-empty
    allowed_topics = STUDY_TOPICS_BY_SUBJECT.get(subject)
    if allowed_topics is not None and topic not in allowed_topics:
        return None, f"Topic is not valid for {subject}."
    if not question:
        return None, "Question is required."
    if not isinstance(options, dict) or not {"A", "B", "C", "D"}.issubset(options.keys()) or not set(options.keys()).issubset({"A", "B", "C", "D", "E"}):
        return None, "options must contain non-empty A, B, C, and D values (E is optional)."
    if any(not isinstance(options.get(letter), str) or not options[letter].strip() for letter in options):
        return None, "Every provided option must be a non-empty string."
    if answer not in options:
        return None, f"correctAnswer must be one of {', '.join(sorted(options))}."
    if year_raw in (None, ""):
        return None, "year is required for each question."
    try:
        year = int(str(year_raw).strip())
        if year < 1000 or year > 9999:
            raise ValueError
    except (TypeError, ValueError):
        return None, "year must be a valid four-digit year (1000-9999)."
    if not isinstance(explanation, str):
        explanation = str(explanation)
    image_url, image_error = validate_study_image_url(data.get("imageUrl") or data.get("image_url") or data.get("image_path"))
    if image_error:
        return None, image_error

    qn = " ".join(question.casefold().split())
    dup_query = Question.query.filter(
        Question.school_id == school_id,
        Question.examId.is_(None),
        func.lower(func.trim(Question.examType)) == exam_type.lower(),
        func.lower(func.trim(Question.subject)) == subject.lower(),
        func.lower(func.trim(func.coalesce(Question.topic, ""))) == topic.lower(),
        Question.year == year,
    )
    if exclude_id is not None:
        dup_query = dup_query.filter(Question.id != exclude_id)
    existing = dup_query.all()
    for row in existing:
        if " ".join((row.question or "").casefold().split()) == qn:
            return None, "A matching study question already exists for this exam type, subject, topic, year, and question text."

    return {
        "examType": exam_type,
        "subject": subject,
        "topic": topic,
        "question": question,
        "options": {k: options[k].strip() for k in sorted(options.keys())},
        "answer": answer,
        "explanation": explanation.strip(),
        "year": year,
        "image_path": image_url,
    }, None


@app.route("/api/admin/study/meta", methods=["GET"])
@roles_required("school_admin", "exam_officer", "teacher")
def admin_study_meta():
    return jsonify({
        "examTypes": sorted(STUDY_EXAM_TYPES),
        "subjectsByExamType": STUDY_SUBJECTS_BY_EXAM,
        "topicsBySubject": STUDY_TOPICS_BY_SUBJECT,
    })


@app.route("/api/admin/study/questions", methods=["GET"])
@roles_required("school_admin", "exam_officer")
def admin_study_questions_list():
    school_id = g.current_user.school_id
    query = Question.query.filter_by(school_id=school_id, examId=None)
    exam_type = normalize_study_exam_type(request.args.get("examType") or request.args.get("exam_type") or "")
    subject = normalize_label(request.args.get("subject"))
    topic = normalize_label(request.args.get("topic"))
    year = request.args.get("year")
    search = normalize_label(request.args.get("search") or request.args.get("q"))
    if exam_type:
        query = query.filter(func.lower(Question.examType) == exam_type.lower())
    if subject:
        query = query.filter(func.lower(Question.subject) == subject.lower())
    if topic:
        query = query.filter(func.lower(func.coalesce(Question.topic, "")) == topic.lower())
    if year not in (None, ""):
        try:
            query = query.filter(Question.year == int(year))
        except (TypeError, ValueError):
            return api_error("year must be an integer.")
    if search:
        needle = f"%{search}%"
        query = query.filter(Question.question.ilike(needle))
    rows = query.order_by(Question.examType.asc(), Question.subject.asc(), Question.topic.asc(), Question.year.desc(), Question.id.desc()).limit(1000).all()
    return jsonify({"questions": [study_question_to_dict(q, include_answer=True) for q in rows], "total": len(rows)})


@app.route("/api/admin/study/question", methods=["POST"])
@roles_required("school_admin", "exam_officer")
def admin_study_question_create():
    data = json_body()
    validated, error = validate_study_question_payload(data, school_id=g.current_user.school_id)
    if error:
        return api_error(error)
    row = Question(
        examId=None,
        school_id=g.current_user.school_id,
        examType=validated["examType"],
        subject=validated["subject"],
        topic=validated["topic"],
        question=validated["question"],
        options=validated["options"],
        answer=validated["answer"],
        explanation=validated["explanation"],
        year=validated["year"],
        image_path=validated["image_path"],
    )
    db.session.add(row)
    db.session.commit()
    return jsonify(success=True, question=study_question_to_dict(row, include_answer=True)), 201


@app.route("/api/admin/study/question/<int:question_id>", methods=["PUT", "DELETE"])
@roles_required("school_admin", "exam_officer")
def admin_study_question_manage(question_id):
    row = Question.query.filter_by(id=question_id, school_id=g.current_user.school_id, examId=None).first()
    if not row:
        return api_error("Study question not found.", 404, "study_question_not_found")
    if request.method == "DELETE":
        db.session.delete(row)
        db.session.commit()
        return jsonify(success=True)
    data = json_body()
    # merge current values for partial-ish edit convenience
    existing_year = row.year
    merged = study_question_to_dict(row, include_answer=True)
    merged.update({
        "examType": data.get("examType", data.get("exam_type", merged["examType"])),
        "subject": data.get("subject", merged["subject"]),
        "topic": data.get("topic", merged["topic"]),
        "year": data.get("year", merged["year"]),
        "question": data.get("question", merged["question"]),
        "options": data.get("options", merged["options"]),
        "correctAnswer": data.get("correctAnswer", data.get("answer", merged["answer"])),
        "explanation": data.get("explanation", merged.get("explanation", "")),
        "imageUrl": data.get("imageUrl", data.get("image_url", merged.get("imageUrl"))),
    })
    if "year" in data and str(data.get("year", "")).strip() == "" and existing_year is not None:
        merged["year"] = existing_year
    validated, error = validate_study_question_payload(merged, school_id=g.current_user.school_id, exclude_id=row.id)
    if error:
        return api_error(error)
    row.examType = validated["examType"]
    row.subject = validated["subject"]
    row.topic = validated["topic"]
    row.question = validated["question"]
    row.options = validated["options"]
    row.answer = validated["answer"]
    row.explanation = validated["explanation"]
    row.year = validated["year"]
    row.image_path = validated["image_path"]
    db.session.commit()
    return jsonify(success=True, question=study_question_to_dict(row, include_answer=True))


@app.route("/api/admin/bulk-upload-question-images", methods=["POST"])
@roles_required("school_admin", "exam_officer")
def admin_bulk_upload_question_images():
    school_id = g.current_user.school_id
    exam_type = normalize_study_exam_type(request.form.get("examType") or request.form.get("exam_type") or "")
    subject = normalize_label(request.form.get("subject") or "")
    year_raw = request.form.get("year")
    try:
        year = int(str(year_raw).strip())
    except (TypeError, ValueError):
        return api_error("year must be a valid integer.")
    overwrite = str(request.form.get("overwrite") or "").strip().lower() in {"1", "true", "yes", "on"}
    if not exam_type:
        return api_error("examType is required.")
    if not valid_study_subject(exam_type, subject):
        return api_error("subject is not valid for this exam type.")
    if year < 1000 or year > 9999:
        return api_error("year must be a valid four-digit year.")

    questions = Question.query.filter_by(
        school_id=school_id,
        examId=None,
        examType=exam_type,
        subject=subject,
        year=year,
    ).order_by(Question.id.asc()).all()

    files = [f for f in request.files.getlist("images") if f and f.filename]
    if not files:
        return api_error("No images were uploaded.")

    def filename_number(filename):
        stem = os.path.splitext(filename or "")[0]
        matches = re.findall(r"(\d+)", stem)
        return int(matches[-1]) if matches else None

    seen_numbers = set()
    duplicate_numbers = set()
    results = []
    uploaded = 0
    failed = 0
    conflicts = 0

    for file in files:
        original_name = file.filename.replace("\\", "/").rsplit("/", 1)[-1]
        extension = original_name.rsplit(".", 1)[1].lower() if "." in original_name else ""
        if extension not in {"png", "jpg", "jpeg", "webp"}:
            failed += 1
            results.append({"filename": original_name, "status": "failed", "error": "Invalid image type. Use PNG, JPG, JPEG, or WEBP."})
            continue
        file.seek(0, os.SEEK_END)
        size = file.tell()
        file.seek(0)
        if size > 5 * 1024 * 1024:
            failed += 1
            results.append({"filename": original_name, "status": "failed", "error": "Image must be 5 MB or smaller."})
            continue

        number = filename_number(original_name)
        if number is None:
            failed += 1
            results.append({"filename": original_name, "status": "failed", "error": "Filename must include a question number."})
            continue
        if number in seen_numbers:
            duplicate_numbers.add(number)
            failed += 1
            results.append({"filename": original_name, "status": "failed", "error": f"Duplicate image number {number}."})
            continue
        seen_numbers.add(number)
        if number < 1 or number > len(questions):
            failed += 1
            results.append({"filename": original_name, "status": "failed", "questionNumber": number, "error": f"No question number {number} for this selection."})
            continue

        question = questions[number - 1]
        if question.image_path and not overwrite:
            conflicts += 1
            results.append({
                "filename": original_name,
                "status": "conflict",
                "questionId": question.id,
                "questionNumber": number,
                "imageUrl": get_image_url(question.image_path),
                "error": "Question already has an image.",
            })
            continue

        image_path, storage_error = store_question_image(file)
        if storage_error:
            failed += 1
            results.append({"filename": original_name, "status": "failed", "questionId": question.id, "questionNumber": number, "error": storage_error})
            continue

        question.image_path = image_path
        db.session.add(question)
        uploaded += 1
        results.append({
            "filename": original_name,
            "status": "uploaded",
            "questionId": question.id,
            "questionNumber": number,
            "imageUrl": get_image_url(image_path),
        })

    try:
        db.session.commit()
    except Exception:
        db.session.rollback()
        return api_error("Could not save bulk image assignments.", 500, "bulk_image_save_failed")

    unmatched_questions = [
        {"questionId": q.id, "questionNumber": index + 1}
        for index, q in enumerate(questions)
        if (index + 1) not in seen_numbers
    ]
    return jsonify(
        success=True,
        examType=exam_type,
        subject=subject,
        year=year,
        totalQuestions=len(questions),
        uploaded=uploaded,
        failed=failed,
        conflicts=conflicts,
        results=results,
        unmatchedQuestions=unmatched_questions,
        message=f"Uploaded {uploaded} image(s).",
    ), 201


@app.route("/api/admin/study/import", methods=["POST"])
@roles_required("school_admin", "exam_officer")
def admin_study_import():
    school_id = g.current_user.school_id
    preview_only = str(request.form.get("preview") or request.args.get("preview") or "").lower() in {"1", "true", "yes"}
    file = request.files.get("file") or request.files.get("csv")
    if not file or not file.filename:
        return api_error("Upload a CSV or Excel (.xlsx) file.")
    filename = secure_filename(file.filename)
    ext = os.path.splitext(filename)[1].lower()

    def import_header_key(name):
        if name is None:
            return ""
        return normalize_label(name).lower().replace(" ", "").replace("_", "").replace("-", "")

    def cell_text(value):
        if value is None:
            return ""
        if isinstance(value, float) and value.is_integer():
            return str(int(value))
        return str(value).strip()

    rows = []
    errors = []
    if ext == ".csv":
        try:
            raw_bytes = file.read()
            text = None
            for enc in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
                try:
                    text = raw_bytes.decode(enc)
                    break
                except UnicodeDecodeError:
                    continue
            if text is None:
                text = raw_bytes.decode("utf-8", errors="replace")
            reader = csv.DictReader(io.StringIO(text))
            if reader.fieldnames:
                reader.fieldnames = [cell_text(h) for h in reader.fieldnames]
            for idx, raw in enumerate(reader, start=2):
                if not raw:
                    continue
                if all(v is None or cell_text(v) == "" for v in raw.values()):
                    continue
                rows.append((idx, raw))
        except Exception:
            return api_error("Could not read the CSV file. Ensure it is a valid CSV file.")
    elif ext == ".xlsx":
        try:
            import openpyxl  # type: ignore
            wb = openpyxl.load_workbook(file, read_only=True, data_only=True)
            ws = wb.active
            if ws is None:
                return api_error("Could not read the Excel file. No worksheet found.")
            rows_iter = ws.iter_rows(values_only=True)
            try:
                header_cells = next(rows_iter)
            except StopIteration:
                return api_error("Could not read the Excel file. The worksheet is empty.")
            headers_list = [cell_text(h) for h in header_cells]
            for idx, values in enumerate(rows_iter, start=2):
                if values is None:
                    continue
                raw = {headers_list[i]: (values[i] if i < len(values) else None) for i in range(len(headers_list))}
                if all(v is None or cell_text(v) == "" for v in raw.values()):
                    continue
                rows.append((idx, raw))
        except Exception:
            return api_error("Could not read the Excel file. Ensure it is a valid .xlsx file.")
    else:
        return api_error("Only CSV and .xlsx files are supported.")

    def get_col(raw, *names):
        wanted = {import_header_key(name) for name in names}
        for k, v in (raw or {}).items():
            if import_header_key(k) in wanted:
                return v
        return ""

    prepared = []
    seen_in_file = set()
    for idx, raw in rows:
        exam_type_raw = get_col(raw, "examType", "exam type", "exam_type", "exam")
        subject_raw = get_col(raw, "subject")
        topic_raw = get_col(raw, "topic")
        year_raw = get_col(raw, "year")
        question_raw = get_col(raw, "question", "question text")
        opt_a = get_col(raw, "optionA", "option a", "option_a", "A")
        opt_b = get_col(raw, "optionB", "option b", "option_b", "B")
        opt_c = get_col(raw, "optionC", "option c", "option_c", "C")
        opt_d = get_col(raw, "optionD", "option d", "option_d", "D")
        opt_e = get_col(raw, "optionE", "option e", "option_e", "E")
        answer_raw = get_col(raw, "correctAnswer", "correct answer", "correct_answer", "answer")
        explanation_raw = get_col(raw, "explanation")
        image_raw = get_col(raw, "imageUrl", "image url", "image_url", "image")

        options_payload = {
            "A": cell_text(opt_a),
            "B": cell_text(opt_b),
            "C": cell_text(opt_c),
            "D": cell_text(opt_d),
        }
        if cell_text(opt_e):
            options_payload["E"] = cell_text(opt_e)

        payload = {
            "examType": cell_text(exam_type_raw),
            "subject": cell_text(subject_raw),
            "topic": cell_text(topic_raw),
            "year": cell_text(year_raw) if year_raw not in (None, "") else "",
            "question": cell_text(question_raw),
            "options": options_payload,
            "correctAnswer": cell_text(answer_raw).upper(),
            "explanation": cell_text(explanation_raw),
            "imageUrl": (cell_text(image_raw) or None),
        }
        validated, err = validate_study_question_payload(payload, school_id=school_id)
        if err:
            errors.append({"row": idx, "question": str(payload.get("question") or "")[:120], "error": err})
            continue
        key = (validated["examType"].lower(), validated["subject"].lower(), validated["topic"].lower(), validated["year"], " ".join(validated["question"].casefold().split()))
        if key in seen_in_file:
            errors.append({"row": idx, "question": validated["question"][:120], "error": "Duplicate question in this file."})
            continue
        seen_in_file.add(key)
        prepared.append((idx, validated))

    preview = [{
        "row": idx,
        "examType": v["examType"],
        "subject": v["subject"],
        "topic": v["topic"],
        "year": v["year"],
        "question": v["question"],
        "optionA": v["options"]["A"], "optionB": v["options"]["B"], "optionC": v["options"]["C"], "optionD": v["options"]["D"],
        "optionE": v["options"].get("E", ""),
        "correctAnswer": v["answer"],
        "explanation": v.get("explanation", ""),
        "imageUrl": v.get("image_path"),
    } for idx, v in prepared[:100]]

    if preview_only:
        return jsonify(success=len(errors) == 0, preview=True, totalRows=len(rows), valid=len(prepared), imported=0, failed=len(errors), errors=errors, previewRows=preview,
                       message=("Ready to import." if len(errors) == 0 and prepared else "Fix validation errors before importing."))

    if errors and not prepared:
        return jsonify(success=False, message="No valid questions to import.", imported=0, failed=len(errors), errors=errors, previewRows=[]), 400

    # if any errors, do not import silently; require clean file
    if errors:
        return jsonify(success=False, message="Validation failed. Fix errors and re-upload; no questions were imported.", imported=0, failed=len(errors), errors=errors, previewRows=preview), 400

    for _, v in prepared:
        db.session.add(Question(examId=None, school_id=school_id, examType=v["examType"], subject=v["subject"], topic=v["topic"], question=v["question"], options=v["options"], answer=v["answer"], explanation=v["explanation"], year=v["year"], image_path=v["image_path"]))
    db.session.commit()
    return jsonify(success=True, message=f"Imported {len(prepared)} study questions.", imported=len(prepared), failed=0, errors=[], previewRows=[])


@app.route("/api/study/meta", methods=["GET"])
@require_auth
def study_meta():
    school_id = g.current_user.school_id
    # return configured meta filtered to what exists when possible
    counts = db.session.query(Question.examType, Question.subject, Question.topic, Question.year, func.count(Question.id)).filter(
        Question.school_id == school_id, Question.examId.is_(None)
    ).group_by(Question.examType, Question.subject, Question.topic, Question.year).all()
    availability = {}
    for et, subj, topic, year, c in counts:
        availability.setdefault(et or "", {}).setdefault(subj or "", {}).setdefault(topic or "", {})[str(year)] = c
    updated_rows = db.session.query(
        Question.examType, Question.subject, func.max(Question.updated_at)
    ).filter(
        Question.school_id == school_id, Question.examId.is_(None)
    ).group_by(Question.examType, Question.subject).all()
    updated_at_by_subject = {}
    for et, subj, updated_at in updated_rows:
        updated_at_by_subject.setdefault(et or "", {})[subj or ""] = (
            iso_utc(updated_at) if updated_at else None
        )
    return jsonify({
        "examTypes": sorted(STUDY_EXAM_TYPES),
        "subjectsByExamType": STUDY_SUBJECTS_BY_EXAM,
        "topicsBySubject": STUDY_TOPICS_BY_SUBJECT,
        "availability": availability,
        "updatedAtBySubject": updated_at_by_subject,
    })


@app.route("/api/study/questions", methods=["GET"])
@require_auth
def study_questions():
    school_id = g.current_user.school_id
    exam_type = normalize_study_exam_type(request.args.get("examType") or request.args.get("exam_type") or "")
    subject = normalize_label(request.args.get("subject"))
    topics_raw = request.args.getlist("topics") or request.args.getlist("topic")
    if not topics_raw:
        topics_param = request.args.get("topics") or request.args.get("topic") or ""
        topics_raw = [t for t in topics_param.split(",") if t.strip()]
    topics = []
    for item in topics_raw:
        for part in str(item).split(","):
            label = normalize_label(part)
            if label:
                topics.append(label)
    year = request.args.get("year")
    if not exam_type or not subject:
        return api_error("examType and subject are required.")
    all_requested = (request.args.get("all") or "").strip().lower() in ("1", "true", "yes")
    query = Question.query.filter(
        Question.school_id == school_id,
        Question.examId.is_(None),
        func.lower(Question.examType) == exam_type.lower(),
        func.lower(Question.subject) == subject.lower(),
    )
    if topics:
        lowered = [t.lower() for t in topics]
        query = query.filter(func.lower(func.coalesce(Question.topic, "")).in_(lowered))
    elif year in (None, "", "All", "all") and not all_requested:
        return api_error("examType, subject, and at least one topic or a year are required.")
    if year not in (None, "", "All", "all"):
        try:
            query = query.filter(Question.year == int(year))
        except (TypeError, ValueError):
            return api_error("year must be an integer or All.")
    rows = query.order_by(Question.year.desc(), Question.id.asc()).all()
    result = []
    for q in rows:
        opts = q.options or {}
        if isinstance(opts, dict):
            options_list = [opts.get(letter, "") for letter in "ABCDE" if (opts.get(letter) or "").strip()]
        elif isinstance(opts, list):
            options_list = [str(v) for v in opts if str(v or "").strip()][:5]
        else:
            options_list = []
        ans = str(q.answer or "").strip().upper()
        ans_idx = {"A": 0, "B": 1, "C": 2, "D": 3, "E": 4}.get(ans, -1)
        result.append({
            "id": q.id,
            "examType": q.examType,
            "subject": q.subject,
            "topic": q.topic,
            "year": q.year,
            "question": q.question,
            "options": options_list,
            "answer": ans_idx,
            "correctAnswer": ans,
            "explanation": q.explanation or "",
            "imageUrl": get_image_url(q.image_path),
        })
    return jsonify(result)


# ---------------- Novel management & reading/practice APIs ----------------

def _novel_manageable(novel, user):
    if not novel or not user:
        return False
    school_id = getattr(user, "school_id", None)
    if school_id is None:
        return True
    return novel.school_id is None or novel.school_id == school_id

def _novel_category(value):
    v = normalize_label(value).upper()
    if v in {"JAMB", "WAEC", "NECO"}:
        return v
    return None

def _novel_payload(source, existing=None):
    def get(k, *alts):
        for key in (k,)+alts:
            if key in source and source.get(key) is not None:
                return source.get(key)
        return None
    title = normalize_label(get("title") or (existing.title if existing else ""))
    author = normalize_label(get("author") or (existing.author if existing else ""))
    description = (get("description") or (existing.description if existing else "") or "").strip()
    category = _novel_category(get("category") or (existing.category if existing else ""))
    if not title:
        return None, "Novel title is required."
    if not author:
        return None, "Author is required."
    if not category:
        return None, "Category must be JAMB, WAEC, or NECO."
    pdf_enabled_raw = get("pdfEnabled", "pdf_enabled")
    published_raw = get("published")
    pdf_enabled = bool(existing.pdf_enabled) if existing else False
    published = bool(existing.published) if existing else False
    if pdf_enabled_raw is not None:
        pdf_enabled = str(pdf_enabled_raw).lower() in {"1", "true", "yes", "on"}
    if published_raw is not None:
        published = str(published_raw).lower() in {"1", "true", "yes", "on"}
    download_size = get("downloadSize", "download_size")
    try:
        download_size = int(download_size) if download_size not in (None, "", False) else (existing.download_size if existing else None)
    except Exception:
        download_size = existing.download_size if existing else None
    return {
        "title": title[:255], "author": author[:255], "description": description,
        "category": category, "pdf_enabled": pdf_enabled, "published": published,
        "download_size": download_size,
    }, None

@app.route("/api/admin/novels", methods=["GET"])
@roles_required("school_admin", "exam_officer", "teacher")
def admin_novels_list():
    try:
        ensure_novel_schema()
        q = Novel.query
        school_id = getattr(g.current_user, "school_id", None)
        if school_id is not None:
            q = q.filter(or_(Novel.school_id == school_id, Novel.school_id.is_(None)))
        try:
            rows = q.order_by(Novel.updated_at.desc().nullslast(), Novel.id.desc()).all()
        except Exception:
            rows = q.order_by(Novel.id.desc()).all()
        return jsonify({"novels": [novel_to_dict(n, include_chapters=True, include_questions=False, progress=None) for n in rows]})
    except Exception:
        app.logger.exception("Failed to load admin novels")
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not load novels at this time.", 500)

@app.route("/api/admin/novels", methods=["POST"])
@roles_required("school_admin", "exam_officer")
def admin_novel_create():
    try:
        ensure_novel_schema()
        data = request.form.to_dict() if request.form else (json_body() or {})
        payload, err = _novel_payload(data)
        if err:
            return api_error(err)
        novel = Novel(school_id=getattr(g.current_user, "school_id", None), **payload)
        db.session.add(novel); db.session.flush()
        cover = request.files.get("cover")
        if cover and cover.filename:
            path, e = store_novel_file(cover, "novel_covers", "examcore/novel_covers", NOVEL_COVER_FOLDER, NOVEL_IMAGE_EXTENSIONS, "cover image", max_bytes=MAX_NOVEL_COVER_BYTES)
            if e: db.session.rollback(); return api_error(e, 503 if "unavailable" in e else 400)
            novel.cover_path = path
        pdf = request.files.get("pdf")
        if pdf and pdf.filename:
            path, e = store_novel_file(pdf, "novel_pdfs", "examcore/novel_pdfs", NOVEL_PDF_FOLDER, NOVEL_PDF_EXTENSIONS, "PDF", max_bytes=MAX_NOVEL_PDF_BYTES)
            if e: db.session.rollback(); return api_error(e, 503 if "unavailable" in e else 400)
            novel.pdf_path = path
            if novel.download_size is None:
                try:
                    pdf.seek(0, os.SEEK_END); novel.download_size = pdf.tell()
                except Exception:
                    pass
        db.session.commit()
        return jsonify(success=True, novel=novel_to_dict(novel, include_chapters=True)), 201
    except SQLAlchemyError:
        app.logger.exception("Failed to create novel")
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not save novel at this time.", 500)
    except Exception:
        app.logger.exception("Unexpected error creating novel")
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not save novel at this time.", 500)

@app.route("/api/admin/novels/<int:novel_id>", methods=["PUT"])
@roles_required("school_admin", "exam_officer")
def admin_novel_update(novel_id):
    try:
        ensure_novel_schema()
        novel = db.session.get(Novel, novel_id)
        if not novel or not _novel_manageable(novel, g.current_user):
            return api_error("Novel not found.", 404, "novel_not_found")
        data = request.form.to_dict() if request.form else (json_body() or {})
        payload, err = _novel_payload(data, existing=novel)
        if err:
            return api_error(err)
        for k, v in payload.items():
            setattr(novel, k, v)
        if str(data.get("removeCover", "")).lower() == "true" and novel.cover_path:
            remove_stored_file(novel.cover_path); novel.cover_path = None
        if str(data.get("removePdf", "")).lower() == "true" and novel.pdf_path:
            remove_stored_file(novel.pdf_path); novel.pdf_path = None
        cover = request.files.get("cover")
        if cover and cover.filename:
            path, e = store_novel_file(cover, "novel_covers", "examcore/novel_covers", NOVEL_COVER_FOLDER, NOVEL_IMAGE_EXTENSIONS, "cover image", max_bytes=MAX_NOVEL_COVER_BYTES)
            if e: db.session.rollback(); return api_error(e, 503 if "unavailable" in e else 400)
            if novel.cover_path: remove_stored_file(novel.cover_path)
            novel.cover_path = path
        pdf = request.files.get("pdf")
        if pdf and pdf.filename:
            path, e = store_novel_file(pdf, "novel_pdfs", "examcore/novel_pdfs", NOVEL_PDF_FOLDER, NOVEL_PDF_EXTENSIONS, "PDF", max_bytes=MAX_NOVEL_PDF_BYTES)
            if e: db.session.rollback(); return api_error(e, 503 if "unavailable" in e else 400)
            if novel.pdf_path: remove_stored_file(novel.pdf_path)
            novel.pdf_path = path
            try:
                pdf.seek(0, os.SEEK_END); novel.download_size = pdf.tell()
            except Exception:
                pass
        novel.updated_at = utcnow()
        db.session.commit()
        return jsonify(success=True, novel=novel_to_dict(novel, include_chapters=True))
    except SQLAlchemyError:
        app.logger.exception("Failed to update novel %s", novel_id)
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not save novel at this time.", 500)
    except Exception:
        app.logger.exception("Unexpected error updating novel %s", novel_id)
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not save novel at this time.", 500)

@app.route("/api/admin/novels/<int:novel_id>", methods=["DELETE"])
@roles_required("school_admin", "exam_officer")
def admin_novel_delete(novel_id):
    try:
        ensure_novel_schema()
        novel = db.session.get(Novel, novel_id)
        if not novel or not _novel_manageable(novel, g.current_user):
            return api_error("Novel not found.", 404, "novel_not_found")
        if novel.cover_path: remove_stored_file(novel.cover_path)
        if novel.pdf_path: remove_stored_file(novel.pdf_path)
        for q in NovelQuestion.query.filter_by(novel_id=novel.id).all():
            if q.image_path: remove_stored_file(q.image_path)
        NovelChapter.query.filter_by(novel_id=novel.id).delete(synchronize_session=False)
        NovelQuestion.query.filter_by(novel_id=novel.id).delete(synchronize_session=False)
        NovelProgress.query.filter_by(novel_id=novel.id).delete(synchronize_session=False)
        NovelAttempt.query.filter_by(novel_id=novel.id).delete(synchronize_session=False)
        db.session.delete(novel); db.session.commit()
        return jsonify(success=True)
    except SQLAlchemyError:
        app.logger.exception("Failed to delete novel %s", novel_id)
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not delete novel at this time.", 500)
    except Exception:
        app.logger.exception("Unexpected error deleting novel %s", novel_id)
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not delete novel at this time.", 500)

@app.route("/api/admin/novels/<int:novel_id>/chapters", methods=["POST"])
@roles_required("school_admin", "exam_officer")
def admin_novel_add_chapter(novel_id):
    try:
        ensure_novel_schema()
        novel = db.session.get(Novel, novel_id)
        if not novel or not _novel_manageable(novel, g.current_user):
            return api_error("Novel not found.", 404)
        data = json_body()
        title = normalize_label(data.get("title"))
        content = (data.get("content") or "")
        if not title:
            return api_error("Chapter title is required.")
        pos = NovelChapter.query.filter_by(novel_id=novel.id).count()
        ch = NovelChapter(novel_id=novel.id, title=title[:255], content=content, position=pos)
        db.session.add(ch); novel.updated_at = utcnow(); db.session.commit()
        return jsonify(success=True, chapter={"id": ch.id, "novelId": ch.novel_id, "title": ch.title, "content": ch.content, "position": ch.position})
    except SQLAlchemyError:
        app.logger.exception("Failed to add chapter for novel %s", novel_id)
        try: db.session.rollback()
        except Exception: pass
        return api_error("Could not save chapter at this time.", 500)
    except Exception:
        app.logger.exception("Unexpected error adding chapter for novel %s", novel_id)
        try: db.session.rollback()
        except Exception: pass
        return api_error("Could not save chapter at this time.", 500)

@app.route("/api/admin/novels/<int:novel_id>/chapters/<int:chapter_id>", methods=["PUT", "DELETE"])
@roles_required("school_admin", "exam_officer")
def admin_novel_manage_chapter(novel_id, chapter_id):
    try:
        ensure_novel_schema()
        novel = db.session.get(Novel, novel_id)
        if not novel or not _novel_manageable(novel, g.current_user):
            return api_error("Novel not found.", 404)
        ch = NovelChapter.query.filter_by(id=chapter_id, novel_id=novel_id).first()
        if not ch:
            return api_error("Chapter not found.", 404)
        if request.method == "DELETE":
            db.session.delete(ch)
            remaining = NovelChapter.query.filter_by(novel_id=novel_id).order_by(NovelChapter.position.asc(), NovelChapter.id.asc()).all()
            for i, c in enumerate(remaining): c.position = i
            novel.updated_at = utcnow()
            db.session.commit(); return jsonify(success=True)
        data = json_body()
        if "title" in data: ch.title = normalize_label(data.get("title"))[:255] or ch.title
        if "content" in data: ch.content = data.get("content") or ""
        if "position" in data:
            try: ch.position = max(0, int(data.get("position")))
            except Exception: pass
        novel.updated_at = utcnow()
        db.session.commit()
        return jsonify(success=True, chapter={"id": ch.id, "novelId": ch.novel_id, "title": ch.title, "content": ch.content, "position": ch.position})
    except SQLAlchemyError:
        app.logger.exception("Failed to manage chapter %s for novel %s", chapter_id, novel_id)
        try: db.session.rollback()
        except Exception: pass
        return api_error("Could not save chapter at this time.", 500)
    except Exception:
        app.logger.exception("Unexpected error managing chapter %s for novel %s", chapter_id, novel_id)
        try: db.session.rollback()
        except Exception: pass
        return api_error("Could not save chapter at this time.", 500)

@app.route("/api/admin/novels/<int:novel_id>/chapters/reorder", methods=["POST"])
@roles_required("school_admin", "exam_officer")
def admin_novel_reorder_chapters(novel_id):
    try:
        ensure_novel_schema()
        novel = db.session.get(Novel, novel_id)
        if not novel or not _novel_manageable(novel, g.current_user):
            return api_error("Novel not found.", 404)
        order = (json_body() or {}).get("order") or []
        if not isinstance(order, list):
            return api_error("order must be a list of chapter IDs.")
        chapters = {c.id: c for c in NovelChapter.query.filter_by(novel_id=novel_id).all()}
        for i, cid in enumerate(order):
            try: cid = int(cid)
            except Exception: continue
            if cid in chapters: chapters[cid].position = i
        novel.updated_at = utcnow(); db.session.commit(); return jsonify(success=True)
    except SQLAlchemyError:
        app.logger.exception("Failed to reorder chapters for novel %s", novel_id)
        try: db.session.rollback()
        except Exception: pass
        return api_error("Could not reorder chapters at this time.", 500)
    except Exception:
        app.logger.exception("Unexpected error reordering chapters for novel %s", novel_id)
        try: db.session.rollback()
        except Exception: pass
        return api_error("Could not reorder chapters at this time.", 500)

@app.route("/api/admin/novels/<int:novel_id>/questions", methods=["GET", "POST"])
@roles_required("school_admin", "exam_officer")
def admin_novel_questions(novel_id):
    try:
        ensure_novel_schema()
        novel = db.session.get(Novel, novel_id)
        if not novel or not _novel_manageable(novel, g.current_user):
            return api_error("Novel not found.", 404)
        if request.method == "GET":
            qs = NovelQuestion.query.filter_by(novel_id=novel_id).order_by(NovelQuestion.id.asc()).all()
            return jsonify({"questions": [novel_question_to_dict(q) for q in qs]})
        data = request.form.to_dict() if request.form else (json_body() or {})
        question = (data.get("question") or "").strip()
        options = data.get("options")
        if isinstance(options, str):
            try: options = json.loads(options)
            except Exception: options = None
        if isinstance(options, list):
            options = {"A": options[0] if len(options)>0 else "", "B": options[1] if len(options)>1 else "", "C": options[2] if len(options)>2 else "", "D": options[3] if len(options)>3 else ""}
        answer = str(data.get("correctAnswer") or data.get("answer") or "A").strip().upper()
        if not question or not isinstance(options, dict) or answer not in "ABCD":
            return api_error("question, options(A-D), and correctAnswer are required.")
        if not all(str(options.get(k,"")).strip() for k in "ABCD"):
            return api_error("All options A-D are required.")
        image_path = None
        img = request.files.get("image")
        if img and img.filename:
            path, e = store_question_image(img)
            if e: return api_error(e, 503 if "unavailable" in e else 400)
            image_path = path
        q = NovelQuestion(novel_id=novel.id, question=question, options={k: str(options[k]).strip() for k in "ABCD"}, answer=answer, explanation=(data.get("explanation") or "").strip() or None, image_path=image_path, topic=normalize_label(data.get("topic")) or None)
        db.session.add(q); novel.updated_at = utcnow(); db.session.commit()
        return jsonify(success=True, question=novel_question_to_dict(q)), 201
    except SQLAlchemyError:
        app.logger.exception("Failed to manage novel questions for %s", novel_id)
        try: db.session.rollback()
        except Exception: pass
        return api_error("Could not save novel question at this time.", 500)
    except Exception:
        app.logger.exception("Unexpected error managing novel questions for %s", novel_id)
        try: db.session.rollback()
        except Exception: pass
        return api_error("Could not save novel question at this time.", 500)

@app.route("/api/admin/novels/<int:novel_id>/questions/<int:question_id>", methods=["PUT", "DELETE"])
@roles_required("school_admin", "exam_officer")
def admin_novel_manage_question(novel_id, question_id):
    try:
        ensure_novel_schema()
        novel = db.session.get(Novel, novel_id)
        if not novel or not _novel_manageable(novel, g.current_user):
            return api_error("Novel not found.", 404)
        q = NovelQuestion.query.filter_by(id=question_id, novel_id=novel_id).first()
        if not q:
            return api_error("Question not found.", 404)
        if request.method == "DELETE":
            if q.image_path: remove_stored_file(q.image_path)
            db.session.delete(q)
            novel.updated_at = utcnow()
            db.session.commit(); return jsonify(success=True)
        data = request.form.to_dict() if request.form else (json_body() or {})
        if "question" in data: q.question = (data.get("question") or q.question).strip()
        options = data.get("options")
        if isinstance(options, str):
            try: options = json.loads(options)
            except Exception: options = None
        if isinstance(options, list):
            options = {"A": options[0] if len(options)>0 else "", "B": options[1] if len(options)>1 else "", "C": options[2] if len(options)>2 else "", "D": options[3] if len(options)>3 else ""}
        if isinstance(options, dict) and all(str(options.get(k,"")).strip() for k in "ABCD"):
            q.options = {k: str(options[k]).strip() for k in "ABCD"}
        ans = str(data.get("correctAnswer") or data.get("answer") or q.answer or "A").strip().upper()
        if ans in "ABCD": q.answer = ans
        if "explanation" in data: q.explanation = (data.get("explanation") or "").strip() or None
        if "topic" in data: q.topic = normalize_label(data.get("topic")) or None
        img = request.files.get("image")
        if img and img.filename:
            path, e = store_question_image(img)
            if e: return api_error(e, 503 if "unavailable" in e else 400)
            if q.image_path: remove_stored_file(q.image_path)
            q.image_path = path
        novel.updated_at = utcnow()
        db.session.commit()
        return jsonify(success=True, question=novel_question_to_dict(q))
    except SQLAlchemyError:
        app.logger.exception("Failed to manage novel question %s for %s", question_id, novel_id)
        try: db.session.rollback()
        except Exception: pass
        return api_error("Could not save novel question at this time.", 500)
    except Exception:
        app.logger.exception("Unexpected error managing novel question %s for %s", question_id, novel_id)
        try: db.session.rollback()
        except Exception: pass
        return api_error("Could not save novel question at this time.", 500)

# Student novel APIs
@app.route("/api/novels", methods=["GET"])
@require_auth
def student_novels_list():
    try:
        ensure_novel_schema()
        school_id = getattr(g.current_user, "school_id", None)
        q = Novel.query.filter_by(published=True)
        if school_id is not None:
            q = q.filter(or_(Novel.school_id == school_id, Novel.school_id.is_(None)))
        else:
            q = q.filter(Novel.school_id.is_(None))
        try:
            rows = q.order_by(Novel.updated_at.desc().nullslast(), Novel.id.desc()).all()
        except Exception:
            rows = q.order_by(Novel.id.desc()).all()
        result = []
        for n in rows:
            try:
                prog = NovelProgress.query.filter_by(user_id=g.current_user.id, novel_id=n.id).first()
            except Exception:
                prog = None
            result.append(novel_to_dict(n, include_chapters=False, include_questions=False, progress=prog))
        return jsonify({"novels": result})
    except SQLAlchemyError:
        app.logger.exception("Failed to load novels")
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not load novels at this time.", 503, "novels_unavailable")
    except Exception:
        app.logger.exception("Unexpected error loading novels")
        return api_error("Could not load novels at this time.", 500, "novels_error")

@app.route("/api/novels/<int:novel_id>", methods=["GET"])
@require_auth
def student_novel_detail(novel_id):
    try:
        ensure_novel_schema()
        novel = db.session.get(Novel, novel_id)
        if not novel_accessible_to_user(novel, g.current_user):
            return api_error("Novel not found.", 404)
        prog = NovelProgress.query.filter_by(user_id=g.current_user.id, novel_id=novel.id).first()
        return jsonify(novel_to_dict(novel, include_chapters=True, include_questions=False, progress=prog))
    except SQLAlchemyError:
        app.logger.exception("Failed to load novel %s", novel_id)
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not load this novel at this time.", 503)
    except Exception:
        app.logger.exception("Unexpected error loading novel %s", novel_id)
        return api_error("Could not load this novel at this time.", 500)

@app.route("/api/novels/<int:novel_id>/questions", methods=["GET"])
@require_auth
def student_novel_questions(novel_id):
    try:
        ensure_novel_schema()
        novel = db.session.get(Novel, novel_id)
        if not novel_accessible_to_user(novel, g.current_user):
            return api_error("Novel not found.", 404)
        qs = NovelQuestion.query.filter_by(novel_id=novel.id).order_by(NovelQuestion.id.asc()).all()
        return jsonify({"questions": [novel_question_to_dict(q) for q in qs]})
    except SQLAlchemyError:
        app.logger.exception("Failed to load novel questions for %s", novel_id)
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not load novel questions at this time.", 503)
    except Exception:
        app.logger.exception("Unexpected error loading novel questions for %s", novel_id)
        return api_error("Could not load novel questions at this time.", 500)

@app.route("/api/novels/<int:novel_id>/progress", methods=["GET", "POST"])
@require_auth
def student_novel_progress(novel_id):
    try:
        ensure_novel_schema()
        novel = db.session.get(Novel, novel_id)
        if not novel_accessible_to_user(novel, g.current_user):
            return api_error("Novel not found.", 404)
        prog = NovelProgress.query.filter_by(user_id=g.current_user.id, novel_id=novel.id).first()
        if request.method == "GET":
            return jsonify({"progress": novel_to_dict(novel, progress=prog)["progress"]})
        data = json_body()
        if not prog:
            prog = NovelProgress(user_id=g.current_user.id, novel_id=novel.id)
            db.session.add(prog)
        if "chapterId" in data:
            try:
                prog.chapter_id = int(data.get("chapterId")) if data.get("chapterId") is not None else None
            except Exception:
                pass
        if "readingPosition" in data:
            try:
                prog.reading_position = max(0, int(data.get("readingPosition") or 0))
            except Exception:
                pass
        if "completedChapters" in data and isinstance(data.get("completedChapters"), list):
            vals = []
            for x in data.get("completedChapters"):
                try:
                    vals.append(int(x))
                except Exception:
                    pass
            prog.completed_chapters = list(dict.fromkeys(vals))
        if "bookmarks" in data and isinstance(data.get("bookmarks"), list):
            prog.bookmarks = data.get("bookmarks")
        prog.last_read_at = utcnow(); prog.updated_at = utcnow()
        db.session.commit()
        return jsonify(success=True, progress=novel_to_dict(novel, progress=prog)["progress"])
    except SQLAlchemyError:
        app.logger.exception("Failed to save novel progress for %s", novel_id)
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not save reading progress at this time.", 503)
    except Exception:
        app.logger.exception("Unexpected error on novel progress for %s", novel_id)
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not save reading progress at this time.", 500)

@app.route("/api/novels/attempts/sync", methods=["POST"])
@require_auth
def student_novel_attempts_sync():
    try:
        ensure_novel_schema()
        data = json_body()
        attempts = data.get("attempts") or []
        if not isinstance(attempts, list):
            return api_error("attempts must be a list.")
        saved = 0
        accepted = []
        for item in attempts:
            if not isinstance(item, dict):
                continue
            cid = str(item.get("clientAttemptId") or item.get("id") or "").strip()[:120]
            if not cid:
                continue
            if NovelAttempt.query.filter_by(user_id=g.current_user.id, client_attempt_id=cid).first():
                accepted.append(cid)
                continue
            try:
                novel_id = int(item.get("novelId"))
            except Exception:
                continue
            novel = db.session.get(Novel, novel_id)
            if not novel_accessible_to_user(novel, g.current_user):
                continue
            try:
                score = float(item.get("score") or 0); total = float(item.get("total") or 0)
            except Exception:
                score, total = 0.0, 0.0
            completed_at = None
            if item.get("completedAt"):
                try:
                    completed_at = datetime.fromisoformat(str(item.get("completedAt")).replace("Z", "+00:00")).replace(tzinfo=None)
                except Exception:
                    completed_at = utcnow()
            row = NovelAttempt(user_id=g.current_user.id, novel_id=novel_id, client_attempt_id=cid[:120], score=score, total=total, answers=item.get("answers"), completed_at=completed_at)
            db.session.add(row)
            accepted.append(cid)
            saved += 1
        if saved:
            db.session.commit()
        return jsonify(success=True, saved=saved, accepted=accepted)
    except SQLAlchemyError:
        app.logger.exception("Failed to sync novel attempts")
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not sync novel attempts at this time.", 503)
    except Exception:
        app.logger.exception("Unexpected error syncing novel attempts")
        try:
            db.session.rollback()
        except Exception:
            pass
        return api_error("Could not sync novel attempts at this time.", 500)


# One-time Literature-in-English question bank import. Gated by an env flag so
# it only runs on the deployment where it is explicitly enabled, and the import
# itself is idempotent.
if os.environ.get("IMPORT_LITERATURE_ON_STARTUP", "").strip().lower() in {"1", "true", "yes"}:
    try:
        from literature_import import import_literature_questions
        import_literature_questions()
    except Exception:
        app.logger.exception("Literature question bank import failed")

# One-time Economics question bank import (idempotent).
if os.environ.get("IMPORT_ECONOMICS_ON_STARTUP", "").strip().lower() in {"1", "true", "yes"}:
    try:
        from economics_import import import_economics_questions
        import_economics_questions()
    except Exception:
        app.logger.exception("Economics question bank import failed")

# One-time CRK question bank import (idempotent).
if os.environ.get("IMPORT_CRK_ON_STARTUP", "").strip().lower() in {"1", "true", "yes"}:
    try:
        from crk_import import import_crk_questions
        import_crk_questions()
    except Exception:
        app.logger.exception("CRK question bank import failed")

# One-time Government question bank import (idempotent).
if os.environ.get("IMPORT_GOVERNMENT_ON_STARTUP", "").strip().lower() in {"1", "true", "yes"}:
    try:
        from government_import import import_government_questions
        import_government_questions()
    except Exception:
        app.logger.exception("Government question bank import failed")

# One-time Commerce question bank import (idempotent).
if os.environ.get("IMPORT_COMMERCE_ON_STARTUP", "").strip().lower() in {"1", "true", "yes"}:
    try:
        from commerce_import import import_commerce_questions
        import_commerce_questions()
    except Exception:
        app.logger.exception("Commerce question bank import failed")

# One-time Chemistry question bank import (idempotent).
if os.environ.get("IMPORT_CHEMISTRY_ON_STARTUP", "").strip().lower() in {"1", "true", "yes"}:
    try:
        from chemistry_import import import_chemistry_questions
        import_chemistry_questions()
    except Exception:
        app.logger.exception("Chemistry question bank import failed")


# Startup question-bank imports. These run after every model and helper used by
# the import modules is defined, so `from app import ... Question` resolves and
# a missing/broken bank cannot abort the whole serverless invocation. Each
# importer is idempotent (it deduplicates and skips when the bank already has
# enough rows), so repeated cold starts do not duplicate questions.
def _startup_question_imports():
    import importlib

    for module_name, function_name in (
        ("economics_import", "import_economics_questions"),
        ("chemistry_import", "import_chemistry_questions"),
        ("commerce_import", "import_commerce_questions"),
        ("crk_import", "import_crk_questions"),
        ("literature_import", "import_literature_questions"),
        ("government_import", "import_government_questions"),
    ):
        try:
            module = importlib.import_module(module_name)
            getattr(module, function_name)()
        except Exception:
            app.logger.exception("%s failed during startup import", function_name)


_startup_question_imports()
