
import os
import ssl
import time
import json
import smtplib
import requests

from pathlib import Path
from email.message import EmailMessage
from datetime import datetime, timezone, timedelta
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode
from zoneinfo import ZoneInfo

from flask import Flask, request, jsonify
from flask_cors import CORS
from flask_sqlalchemy import SQLAlchemy
from flask_jwt_extended import (
    JWTManager,
    create_access_token,
    jwt_required,
    get_jwt_identity
)
from werkzeug.security import generate_password_hash, check_password_hash
from sqlalchemy import or_, text
from sqlalchemy.exc import IntegrityError, OperationalError, SQLAlchemyError
from dotenv import load_dotenv


# =========================================================
# ENVIRONMENT CONFIGURATION
# =========================================================

BASE_DIR = Path(__file__).resolve().parents[2]
ENV_FILE = BASE_DIR / ".env"

# Never override environment variables provided by Docker/Render/cloud hosts.
load_dotenv(ENV_FILE, override=False)

IST = ZoneInfo('Asia/Kolkata')

db = SQLAlchemy()


# =========================================================
# DATABASE MODELS
# =========================================================

class User(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(120), nullable=False)
    email = db.Column(db.String(160), unique=True, nullable=False)
    phone = db.Column(db.String(30))
    password_hash = db.Column(db.String(255), nullable=False)
    role = db.Column(db.String(20), default='employee')
    active = db.Column(db.Boolean, default=True)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    def public(self):
        return {
            'id': self.id,
            'name': self.name,
            'email': self.email,
            'phone': self.phone,
            'role': self.role
        }


class Client(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    business_name = db.Column(db.String(180), nullable=False)
    contact_name = db.Column(db.String(120))
    phone = db.Column(db.String(30))
    whatsapp_number = db.Column(db.String(30))
    email = db.Column(db.String(160))
    category = db.Column(db.String(100))
    city = db.Column(db.String(100))
    service = db.Column(db.String(140))
    source = db.Column(db.String(100))
    status = db.Column(db.String(40), default='new')
    notes = db.Column(db.Text)
    assigned_to = db.Column(db.Integer, db.ForeignKey('user.id'))
    created_by = db.Column(db.Integer, db.ForeignKey('user.id'))
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    def public(self):
        return {
            'id': self.id,
            'business_name': self.business_name,
            'contact_name': self.contact_name,
            'phone': self.phone,
            'whatsapp_number': self.whatsapp_number,
            'email': self.email,
            'category': self.category,
            'city': self.city,
            'service': self.service,
            'source': self.source,
            'status': self.status,
            'notes': self.notes,
            'assigned_to': self.assigned_to,
            'created_at': self.created_at.isoformat() + 'Z' if self.created_at else None
        }


class CallLog(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    client_id = db.Column(
        db.Integer,
        db.ForeignKey('client.id'),
        nullable=False
    )
    user_id = db.Column(
        db.Integer,
        db.ForeignKey('user.id'),
        nullable=False
    )
    call_time = db.Column(db.DateTime, default=datetime.utcnow)
    outcome = db.Column(db.String(60))
    notes = db.Column(db.Text)
    duration_minutes = db.Column(db.Integer, default=0)
    next_action = db.Column(db.String(255))

    def public(self):
        return {
            'id': self.id,
            'client_id': self.client_id,
            'user_id': self.user_id,
            'call_time': self.call_time.isoformat() + 'Z' if self.call_time else None,
            'outcome': self.outcome,
            'notes': self.notes,
            'duration_minutes': self.duration_minutes,
            'next_action': self.next_action
        }


class Task(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    title = db.Column(db.String(200), nullable=False)
    description = db.Column(db.Text)
    user_id = db.Column(
        db.Integer,
        db.ForeignKey('user.id'),
        nullable=False
    )
    created_by = db.Column(
        db.Integer,
        db.ForeignKey('user.id'),
        nullable=False
    )
    client_id = db.Column(db.Integer, db.ForeignKey('client.id'))
    due_at = db.Column(db.DateTime)
    priority = db.Column(db.String(20), default='medium')
    status = db.Column(db.String(30), default='pending')
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    def public(self):
        return {
            'id': self.id,
            'title': self.title,
            'description': self.description,
            'user_id': self.user_id,
            'client_id': self.client_id,
            'due_at': self.due_at.isoformat() + 'Z' if self.due_at else None,
            'priority': self.priority,
            'status': self.status
        }


class Followup(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    client_id = db.Column(
        db.Integer,
        db.ForeignKey('client.id'),
        nullable=False
    )
    assigned_to = db.Column(
        db.Integer,
        db.ForeignKey('user.id'),
        nullable=False
    )
    title = db.Column(db.String(200), default='Client follow-up')
    scheduled_at = db.Column(db.DateTime, nullable=False)
    status = db.Column(db.String(30), default='pending')
    notes = db.Column(db.Text)
    reminded_15 = db.Column(db.Boolean, default=False)
    reminded_now = db.Column(db.Boolean, default=False)
    created_at = db.Column(db.DateTime, default=datetime.utcnow)

    def public(self):
        c = db.session.get(Client, self.client_id)

        return {
            'id': self.id,
            'client_id': self.client_id,
            'client_name': c.business_name if c else 'Client',
            'phone': c.phone if c else None,
            'assigned_to': self.assigned_to,
            'title': self.title,
            'scheduled_at': self.scheduled_at.isoformat() + 'Z' if self.scheduled_at else None,
            'status': self.status,
            'notes': self.notes
        }


class Notification(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(
        db.Integer,
        db.ForeignKey('user.id'),
        nullable=False
    )
    followup_id = db.Column(db.Integer)
    channel = db.Column(db.String(30))
    message = db.Column(db.Text)
    status = db.Column(db.String(30), default='queued')
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    sent_at = db.Column(db.DateTime)

    def public(self):
        return {
            'id': self.id,
            'channel': self.channel,
            'message': self.message,
            'status': self.status,
            'created_at': self.created_at.isoformat() + 'Z' if self.created_at else None
        }


class PushSubscription(db.Model):
    id = db.Column(db.Integer, primary_key=True)

    user_id = db.Column(
        db.Integer,
        db.ForeignKey('user.id'),
        nullable=False
    )

    endpoint = db.Column(
        db.String(700),
        nullable=False,
        unique=True
    )

    subscription_json = db.Column(db.Text, nullable=False)


# =========================================================
# HELPERS (DATABASE URL, DATE/TIME, VALIDATION)
# =========================================================

def utcnow_naive():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def normalize_database_url(raw_url):
    """Normalize MySQL URLs and translate SSL options for PyMySQL."""
    url = (raw_url or '').strip()
    if not url:
        return url, {}

    if url.startswith('mysql2://'):
        url = 'mysql+pymysql://' + url[len('mysql2://'):]
    elif url.startswith('mysql://'):
        url = 'mysql+pymysql://' + url[len('mysql://'):]

    parts = urlsplit(url)
    query_items = parse_qsl(parts.query, keep_blank_values=True)
    cleaned_query = []
    ssl_required = os.getenv('DB_SSL', '').strip().lower() in ('1', 'true', 'yes', 'required')
    ssl_ca = os.getenv('DB_SSL_CA', '').strip() or None

    is_mysql = parts.scheme.startswith('mysql')

    for k, v in query_items:
        kl = k.lower()
        if is_mysql and kl in ('ssl-mode', 'ssl_mode'):
            if v.strip().upper() in ('REQUIRED', 'VERIFY_CA', 'VERIFY_IDENTITY', 'PREFERRED'):
                ssl_required = True
            continue
        if is_mysql and kl == 'ssl_ca' and v.strip():
            ssl_ca = v.strip()
            ssl_required = True
            continue
        cleaned_query.append((k, v))

    if is_mysql and not any(k.lower() == 'charset' for k, _ in cleaned_query):
        cleaned_query.append(('charset', 'utf8mb4'))

    connect_args = {}
    if is_mysql and ssl_required:
        if ssl_ca and os.path.exists(ssl_ca):
            connect_args['ssl'] = {'ca': ssl_ca}
        else:
            ssl_verify = os.getenv('DB_SSL_VERIFY', 'true').strip().lower() not in ('0', 'false', 'no')
            ctx = ssl.create_default_context()
            if not ssl_verify:
                ctx.check_hostname = False
                ctx.verify_mode = ssl.CERT_NONE
            connect_args['ssl'] = ctx

    normalized = urlunsplit((
        parts.scheme,
        parts.netloc,
        parts.path,
        urlencode(cleaned_query),
        parts.fragment
    ))

    return normalized, connect_args


def parse_dt(value):
    if value is None:
        return None
    if isinstance(value, str):
        value = value.strip()
        if not value:
            return None

    try:
        dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError as exc:
        raise ValueError(f'Invalid date/time format: {value}') from exc

    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=IST)

    return dt.astimezone(timezone.utc).replace(tzinfo=None)


def parse_optional_int(value, field_name='ID'):
    if value is None:
        return None
    if isinstance(value, str):
        value = value.strip()
        if not value:
            return None
    try:
        return int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f'Invalid integer for {field_name}') from exc


def parse_cors_origins(raw):
    value = (raw or '*').strip()
    if not value or value == '*':
        return '*'
    origins = [o.strip().rstrip('/') for o in value.split(',') if o.strip()]
    if '*' in origins:
        return '*'
    return origins or '*'


def ensure_admin_user():
    """Create the initial admin account if SEED_ADMIN is enabled and it doesn't exist."""
    if os.getenv('SEED_ADMIN', 'true').strip().lower() != 'true':
        return
    email = os.getenv('ADMIN_EMAIL', 'admin@momo.local').strip().lower()
    if not email:
        return
    if User.query.filter_by(email=email).first():
        return
    try:
        u = User(
            name=os.getenv('ADMIN_NAME', 'MOMO Admin').strip() or 'MOMO Admin',
            email=email,
            role='admin',
            password_hash=generate_password_hash(
                os.getenv('ADMIN_PASSWORD', 'ChangeMe123!')
            )
        )
        db.session.add(u)
        db.session.commit()
        print('Admin created:', email)
    except IntegrityError:
        db.session.rollback()


def init_database(app, seed_admin=False):
    """Initialize database tables with retry logic for container/cloud startups."""
    retries = max(1, int(os.getenv('DB_INIT_RETRIES', '5')))
    delay = max(1, int(os.getenv('DB_INIT_DELAY', '2')))

    with app.app_context():
        last_error = None
        for attempt in range(1, retries + 1):
            try:
                db.create_all()
                print('Database tables created successfully.')
                last_error = None
                break
            except Exception as exc:
                db.session.rollback()
                last_error = exc
                print(f'Database init attempt {attempt}/{retries} failed: {exc}')
                if attempt < retries:
                    time.sleep(delay)

        if last_error is not None:
            raise last_error

        if seed_admin:
            ensure_admin_user()


# =========================================================
# CREATE FLASK APPLICATION
# =========================================================

def create_app(init_db=True, seed_admin=False):

    app = Flask(__name__)

    raw_database_url = os.getenv("DATABASE_URL", "").strip()

    if not raw_database_url:
        raise RuntimeError(
            f"DATABASE_URL is missing. Please set DATABASE_URL or check: {ENV_FILE}"
        )

    database_url, connect_args = normalize_database_url(raw_database_url)

    engine_options = {
        'pool_pre_ping': True,
        'pool_recycle': 280,
    }
    if connect_args:
        engine_options['connect_args'] = connect_args

    app.config['SQLALCHEMY_DATABASE_URI'] = database_url
    app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
    app.config['SQLALCHEMY_ENGINE_OPTIONS'] = engine_options

    app.config['JWT_SECRET_KEY'] = os.getenv(
        'JWT_SECRET_KEY',
        'change-this-secret-before-production'
    )

    db.init_app(app)
    JWTManager(app)

    CORS(
        app,
        origins=parse_cors_origins(os.getenv('CORS_ORIGINS', '*'))
    )

    # =====================================================
    # ERROR HANDLERS
    # =====================================================

    @app.errorhandler(ValueError)
    def handle_value_error(exc):
        return jsonify({'error': str(exc)}), 400

    @app.errorhandler(IntegrityError)
    def handle_integrity_error(exc):
        db.session.rollback()
        return jsonify({'error': 'Database constraint error (duplicate or invalid reference)'}), 409

    @app.errorhandler(OperationalError)
    def handle_operational_error(exc):
        db.session.rollback()
        return jsonify({'error': 'Database connection unavailable. Please try again.'}), 503

    @app.errorhandler(SQLAlchemyError)
    def handle_sqlalchemy_error(exc):
        db.session.rollback()
        return jsonify({'error': 'A database error occurred'}), 500

    # =====================================================
    # AUTHENTICATION AND PERMISSIONS
    # =====================================================

    def current():
        identity = get_jwt_identity()
        if identity is None:
            return None
        try:
            return db.session.get(User, int(identity))
        except (TypeError, ValueError):
            return None

    def active_user_or_401():
        u = current()
        if not u or not u.active:
            return None, (jsonify({'error': 'Authentication required'}), 401)
        return u, None

    def admin_required():
        u, err = active_user_or_401()
        if err:
            return None, err

        if u.role != 'admin':
            return None, (
                jsonify({'error': 'Admin permission required'}),
                403
            )

        return u, None

    def can_access_client(client, u=None):
        u = u or current()
        if not u or not client:
            return False

        return (
            u.role == 'admin'
            or client.assigned_to == u.id
            or client.created_by == u.id
        )

    # =====================================================
    # HEALTH CHECK
    # =====================================================

    @app.get('/api/health')
    def health():
        return {
            'status': 'ok',
            'app': 'MOMO Task & Follow-up Manager'
        }

    @app.get('/api/health/db')
    def health_db():
        try:
            db.session.execute(text('SELECT 1'))
            return {
                'status': 'ok',
                'database': 'connected'
            }
        except Exception:
            db.session.rollback()
            return jsonify({
                'status': 'error',
                'database': 'unavailable'
            }), 503

    # =====================================================
    # AUTH LOGIN
    # =====================================================

    @app.post('/api/auth/login')
    def login():

        data = request.get_json() or {}
        email = (data.get('email') or '').strip().lower()
        password = data.get('password') or ''

        u = User.query.filter_by(email=email).first()

        if (
            not u
            or not u.active
            or not check_password_hash(u.password_hash, password)
        ):
            return jsonify({
                'error': 'Invalid email or password'
            }), 401

        token = create_access_token(identity=str(u.id))

        return jsonify({
            'access_token': token,
            'user': u.public()
        })

    @app.get('/api/auth/me')
    @jwt_required()
    def me():
        u, err = active_user_or_401()
        if err:
            return err
        return jsonify(u.public())

    # =====================================================
    # USERS
    # =====================================================

    @app.get('/api/users')
    @jwt_required()
    def users():

        u, err = active_user_or_401()
        if err:
            return err

        rows = (
            User.query.order_by(User.name).all()
            if u.role == 'admin'
            else [u]
        )

        return jsonify([x.public() for x in rows])

    @app.post('/api/users')
    @jwt_required()
    def add_user():

        _, err = admin_required()

        if err:
            return err

        d = request.get_json() or {}
        name = (d.get('name') or '').strip()
        email = (d.get('email') or '').strip().lower()
        password = d.get('password') or ''
        role = (d.get('role') or 'employee').strip().lower()

        if not name or not email or not password:
            return jsonify({
                'error': 'Name, email and password are required'
            }), 400

        if role not in ('admin', 'employee'):
            return jsonify({'error': 'Invalid role'}), 400

        if User.query.filter_by(email=email).first():
            return jsonify({'error': 'Email already exists'}), 409

        u = User(
            name=name,
            email=email,
            phone=(d.get('phone') or None),
            role=role,
            password_hash=generate_password_hash(password)
        )

        db.session.add(u)
        db.session.commit()

        return jsonify(u.public()), 201

    # =====================================================
    # CLIENTS
    # =====================================================

    @app.get('/api/clients')
    @jwt_required()
    def clients():

        u, err = active_user_or_401()
        if err:
            return err
        q = (request.args.get('q') or '').strip()

        query = Client.query

        if u.role != 'admin':
            query = query.filter(
                or_(
                    Client.assigned_to == u.id,
                    Client.created_by == u.id
                )
            )

        if q:
            query = query.filter(
                or_(
                    Client.business_name.ilike(f'%{q}%'),
                    Client.contact_name.ilike(f'%{q}%'),
                    Client.phone.ilike(f'%{q}%')
                )
            )

        return jsonify([
            x.public()
            for x in query.order_by(Client.created_at.desc()).all()
        ])

    @app.post('/api/clients')
    @jwt_required()
    def add_client():

        d = request.get_json() or {}
        u, err = active_user_or_401()
        if err:
            return err

        business_name = (d.get('business_name') or '').strip()
        if not business_name:
            return jsonify({
                'error': 'Business name is required'
            }), 400

        if u.role == 'admin':
            assigned = parse_optional_int(d.get('assigned_to'), 'assigned_to') or u.id
            if not db.session.get(User, assigned):
                return jsonify({'error': 'Assigned user not found'}), 400
        else:
            assigned = u.id

        c = Client(
            business_name=business_name,
            contact_name=d.get('contact_name') or None,
            phone=d.get('phone') or None,
            whatsapp_number=d.get('whatsapp_number') or None,
            email=d.get('email') or None,
            category=d.get('category') or None,
            city=d.get('city') or None,
            service=d.get('service') or None,
            source=d.get('source') or None,
            status=(d.get('status') or 'new').strip() or 'new',
            notes=d.get('notes') or None,
            assigned_to=assigned,
            created_by=u.id
        )

        db.session.add(c)
        db.session.commit()

        return jsonify(c.public()), 201

    @app.put('/api/clients/<int:cid>')
    @jwt_required()
    def update_client(cid):

        u, err = active_user_or_401()
        if err:
            return err

        c = db.session.get(Client, cid)
        if not c:
            return jsonify({'error': 'Client not found'}), 404

        if not can_access_client(c, u):
            return jsonify({'error': 'Not permitted'}), 403

        d = request.get_json() or {}

        allowed = [
            'business_name',
            'contact_name',
            'phone',
            'whatsapp_number',
            'email',
            'category',
            'city',
            'service',
            'source',
            'status',
            'notes'
        ]

        for k in allowed:
            if k in d:
                val = d[k]
                if k == 'business_name':
                    val = (val or '').strip()
                    if not val:
                        return jsonify({'error': 'Business name is required'}), 400
                setattr(c, k, val)

        if u.role == 'admin' and 'assigned_to' in d:
            assigned = parse_optional_int(d['assigned_to'], 'assigned_to')
            if assigned is not None and not db.session.get(User, assigned):
                return jsonify({'error': 'Assigned user not found'}), 400
            c.assigned_to = assigned

        db.session.commit()

        return jsonify(c.public())

    # =====================================================
    # CALL LOGS
    # =====================================================

    @app.get('/api/clients/<int:cid>/calls')
    @jwt_required()
    def client_calls(cid):

        u, err = active_user_or_401()
        if err:
            return err

        c = db.session.get(Client, cid)
        if not c:
            return jsonify({'error': 'Client not found'}), 404

        if not can_access_client(c, u):
            return jsonify({'error': 'Not permitted'}), 403

        rows = CallLog.query.filter_by(
            client_id=cid
        ).order_by(
            CallLog.call_time.desc()
        ).all()

        return jsonify([x.public() for x in rows])

    @app.post('/api/calls')
    @jwt_required()
    def add_call():

        u, err = active_user_or_401()
        if err:
            return err

        d = request.get_json() or {}
        client_id = parse_optional_int(d.get('client_id'), 'client_id')
        if not client_id:
            return jsonify({'error': 'Client is required'}), 400

        c = db.session.get(Client, client_id)
        if not c:
            return jsonify({'error': 'Client not found'}), 404

        if not can_access_client(c, u):
            return jsonify({'error': 'Not permitted'}), 403

        duration = parse_optional_int(d.get('duration_minutes'), 'duration_minutes')
        if duration is None or duration < 0:
            duration = 0

        log = CallLog(
            client_id=c.id,
            user_id=u.id,
            call_time=parse_dt(d.get('call_time')) or utcnow_naive(),
            outcome=d.get('outcome') or None,
            notes=d.get('notes') or None,
            duration_minutes=duration,
            next_action=d.get('next_action') or None
        )

        db.session.add(log)
        db.session.flush()

        f = None
        followup_at = parse_dt(d.get('followup_at'))

        if followup_at:
            f = Followup(
                client_id=c.id,
                assigned_to=u.id,
                title=(d.get('next_action') or '').strip() or 'Call client again',
                scheduled_at=followup_at,
                notes=d.get('notes') or None
            )

            db.session.add(f)

        db.session.commit()

        return jsonify({
            'call': log.public(),
            'followup': f.public() if f else None
        }), 201

    # =====================================================
    # TASKS
    # =====================================================

    @app.get('/api/tasks')
    @jwt_required()
    def tasks():

        u, err = active_user_or_401()
        if err:
            return err

        q = (
            Task.query
            if u.role == 'admin'
            else Task.query.filter_by(user_id=u.id)
        )

        return jsonify([
            x.public()
            for x in q.order_by(Task.due_at.is_(None), Task.due_at.asc()).all()
        ])

    @app.post('/api/tasks')
    @jwt_required()
    def add_task():

        d = request.get_json() or {}
        u, err = active_user_or_401()
        if err:
            return err

        title = (d.get('title') or '').strip()
        if not title:
            return jsonify({
                'error': 'Task title is required'
            }), 400

        if u.role == 'admin':
            assigned = parse_optional_int(d.get('user_id'), 'user_id') or u.id
            if not db.session.get(User, assigned):
                return jsonify({'error': 'Assigned user not found'}), 400
        else:
            assigned = u.id

        client_id = parse_optional_int(d.get('client_id'), 'client_id')
        if client_id is not None:
            client = db.session.get(Client, client_id)
            if not client:
                return jsonify({'error': 'Client not found'}), 400
            if not can_access_client(client, u):
                return jsonify({'error': 'Not permitted'}), 403

        t = Task(
            title=title,
            description=d.get('description') or None,
            user_id=assigned,
            created_by=u.id,
            client_id=client_id,
            due_at=parse_dt(d.get('due_at')),
            priority=(d.get('priority') or 'medium').strip() or 'medium'
        )

        db.session.add(t)
        db.session.commit()

        return jsonify(t.public()), 201

    @app.patch('/api/tasks/<int:tid>')
    @jwt_required()
    def update_task(tid):

        u, err = active_user_or_401()
        if err:
            return err

        t = db.session.get(Task, tid)
        if not t:
            return jsonify({'error': 'Task not found'}), 404

        if u.role != 'admin' and t.user_id != u.id:
            return jsonify({'error': 'Not permitted'}), 403

        d = request.get_json() or {}

        if 'status' in d and d['status']:
            t.status = str(d['status']).strip()

        if 'title' in d:
            title = (d['title'] or '').strip()
            if not title:
                return jsonify({'error': 'Task title cannot be empty'}), 400
            t.title = title

        if 'description' in d:
            t.description = d['description'] or None

        if 'priority' in d and d['priority']:
            t.priority = str(d['priority']).strip()

        if 'due_at' in d:
            t.due_at = parse_dt(d['due_at'])

        db.session.commit()

        return jsonify(t.public())

    # =====================================================
    # FOLLOW-UPS
    # =====================================================

    @app.get('/api/followups')
    @jwt_required()
    def followups():

        u, err = active_user_or_401()
        if err:
            return err

        q = (
            Followup.query
            if u.role == 'admin'
            else Followup.query.filter_by(assigned_to=u.id)
        )

        return jsonify([
            x.public()
            for x in q.order_by(Followup.scheduled_at.asc()).all()
        ])

    @app.post('/api/followups')
    @jwt_required()
    def add_followup():

        d = request.get_json() or {}
        u, err = active_user_or_401()
        if err:
            return err

        client_id = parse_optional_int(d.get('client_id'), 'client_id')
        if not client_id:
            return jsonify({'error': 'Client is required'}), 400

        c = db.session.get(Client, client_id)
        if not c:
            return jsonify({'error': 'Client not found'}), 404

        if not can_access_client(c, u):
            return jsonify({'error': 'Not permitted'}), 403

        scheduled_at = parse_dt(d.get('scheduled_at'))
        if not scheduled_at:
            return jsonify({
                'error': 'Follow-up date and time are required'
            }), 400

        if u.role == 'admin':
            assigned_to = parse_optional_int(d.get('assigned_to'), 'assigned_to') or u.id
            if not db.session.get(User, assigned_to):
                return jsonify({'error': 'Assigned user not found'}), 400
        else:
            assigned_to = u.id

        f = Followup(
            client_id=c.id,
            assigned_to=assigned_to,
            title=(d.get('title') or '').strip() or 'Client follow-up',
            scheduled_at=scheduled_at,
            notes=d.get('notes') or None
        )

        db.session.add(f)
        db.session.commit()

        return jsonify(f.public()), 201

    @app.patch('/api/followups/<int:fid>')
    @jwt_required()
    def update_followup(fid):

        u, err = active_user_or_401()
        if err:
            return err

        f = db.session.get(Followup, fid)
        if not f:
            return jsonify({'error': 'Follow-up not found'}), 404

        if u.role != 'admin' and f.assigned_to != u.id:
            return jsonify({'error': 'Not permitted'}), 403

        d = request.get_json() or {}

        if 'scheduled_at' in d:
            scheduled_at = parse_dt(d['scheduled_at'])
            if not scheduled_at:
                return jsonify({'error': 'Follow-up date and time are required'}), 400
            f.scheduled_at = scheduled_at
            f.reminded_15 = False
            f.reminded_now = False

        if 'status' in d and d['status']:
            f.status = str(d['status']).strip()

        if 'notes' in d:
            f.notes = d['notes'] or None

        db.session.commit()

        return jsonify(f.public())

    # =====================================================
    # NOTIFICATIONS
    # =====================================================

    @app.get('/api/notifications')
    @jwt_required()
    def notifications():

        u, err = active_user_or_401()
        if err:
            return err

        return jsonify([
            x.public()
            for x in Notification.query.filter_by(
                user_id=u.id
            ).order_by(
                Notification.created_at.desc()
            ).limit(100).all()
        ])

    # =====================================================
    # DASHBOARD SUMMARY
    # =====================================================

    @app.get('/api/dashboard/summary')
    @jwt_required()
    def summary():

        u, err = active_user_or_401()
        if err:
            return err

        now_utc = utcnow_naive()
        now_ist = datetime.now(IST)
        start_ist = now_ist.replace(hour=0, minute=0, second=0, microsecond=0)
        end_ist = start_ist + timedelta(days=1)
        start = start_ist.astimezone(timezone.utc).replace(tzinfo=None)
        end = end_ist.astimezone(timezone.utc).replace(tzinfo=None)

        cq = (
            Client.query
            if u.role == 'admin'
            else Client.query.filter(
                or_(
                    Client.assigned_to == u.id,
                    Client.created_by == u.id
                )
            )
        )

        fq = (
            Followup.query
            if u.role == 'admin'
            else Followup.query.filter_by(assigned_to=u.id)
        )

        tq = (
            Task.query
            if u.role == 'admin'
            else Task.query.filter_by(user_id=u.id)
        )

        return jsonify({
            'clients': cq.count(),

            'followups_today': fq.filter(
                Followup.status == 'pending',
                Followup.scheduled_at >= start,
                Followup.scheduled_at < end
            ).count(),

            'overdue': fq.filter(
                Followup.status == 'pending',
                Followup.scheduled_at < now_utc
            ).count(),

            'tasks_pending': tq.filter(
                Task.status == 'pending'
            ).count(),

            'tasks_completed': tq.filter(
                Task.status == 'completed'
            ).count()
        })

    # =====================================================
    # PUSH NOTIFICATIONS SUBSCRIPTION
    # =====================================================

    @app.post('/api/push/subscribe')
    @jwt_required()
    def push_subscribe():

        u, err = active_user_or_401()
        if err:
            return err

        d = request.get_json() or {}
        sub = d.get('subscription')

        if not sub or not sub.get('endpoint'):
            return jsonify({
                'error': 'Subscription required'
            }), 400

        row = PushSubscription.query.filter_by(
            endpoint=sub['endpoint']
        ).first()

        if not row:
            row = PushSubscription(
                user_id=u.id,
                endpoint=sub['endpoint'],
                subscription_json=json.dumps(sub)
            )

            db.session.add(row)

        else:
            row.user_id = u.id
            row.subscription_json = json.dumps(sub)

        db.session.commit()

        return {'status': 'subscribed'}

    # =====================================================
    # ADMIN SEED COMMAND
    # =====================================================

    @app.cli.command('seed-admin')
    def seed_admin_command():
        ensure_admin_user()

    # =====================================================
    # AUTOMATIC DATABASE TABLE CREATION
    # =====================================================

    if init_db:
        init_database(app, seed_admin=seed_admin)

    return app
