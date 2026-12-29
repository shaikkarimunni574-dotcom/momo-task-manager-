
import os
import json
import smtplib
import requests

from pathlib import Path
from email.message import EmailMessage
from datetime import datetime, timezone, timedelta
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
from sqlalchemy import or_
from dotenv import load_dotenv


# =========================================================
# ENVIRONMENT CONFIGURATION
# =========================================================

BASE_DIR = Path(__file__).resolve().parents[2]
ENV_FILE = BASE_DIR / ".env"

load_dotenv(ENV_FILE, override=True)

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
            'created_at': self.created_at.isoformat() + 'Z'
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
            'call_time': self.call_time.isoformat() + 'Z',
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
            'scheduled_at': self.scheduled_at.isoformat() + 'Z',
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
            'created_at': self.created_at.isoformat() + 'Z'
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
# DATE AND TIME HELPER
# =========================================================

def parse_dt(value):
    if not value:
        return None

    dt = datetime.fromisoformat(value.replace('Z', '+00:00'))

    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=ZoneInfo('Asia/Kolkata'))

    return dt.astimezone(timezone.utc).replace(tzinfo=None)


# =========================================================
# CREATE FLASK APPLICATION
# =========================================================

def create_app():

    app = Flask(__name__)

    database_url = os.getenv("DATABASE_URL", "").strip()

    if not database_url:
        raise RuntimeError(
            f"DATABASE_URL is missing. Please check: {ENV_FILE}"
        )

    app.config['SQLALCHEMY_DATABASE_URI'] = database_url
    app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False

    app.config['JWT_SECRET_KEY'] = os.getenv(
        'JWT_SECRET_KEY',
        'change-this-secret-before-production'
    )

    db.init_app(app)
    JWTManager(app)

    CORS(
        app,
        origins=os.getenv('CORS_ORIGINS', '*').split(',')
    )

    # =====================================================
    # AUTHENTICATION AND PERMISSIONS
    # =====================================================

    def current():
        return db.session.get(
            User,
            int(get_jwt_identity())
        )

    def admin_required():
        u = current()

        if not u or u.role != 'admin':
            return None, (
                jsonify({'error': 'Admin permission required'}),
                403
            )

        return u, None

    def can_access_client(client):
        u = current()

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

    # =====================================================
    # AUTH LOGIN
    # =====================================================

    @app.post('/api/auth/login')
    def login():

        data = request.get_json() or {}

        u = User.query.filter_by(
            email=(data.get('email') or '').lower()
        ).first()

        if (
            not u
            or not u.active
            or not check_password_hash(
                u.password_hash,
                data.get('password', '')
            )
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
        return jsonify(current().public())

    # =====================================================
    # USERS
    # =====================================================

    @app.get('/api/users')
    @jwt_required()
    def users():

        u = current()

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

        if not d.get('name') or not d.get('email') or not d.get('password'):
            return jsonify({
                'error': 'Name, email and password are required'
            }), 400

        email = d['email'].lower().strip()

        if User.query.filter_by(email=email).first():
            return jsonify({'error': 'Email already exists'}), 409

        u = User(
            name=d['name'],
            email=email,
            phone=d.get('phone'),
            role=d.get('role', 'employee'),
            password_hash=generate_password_hash(d['password'])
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

        u = current()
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
        u = current()

        if not d.get('business_name'):
            return jsonify({
                'error': 'Business name is required'
            }), 400

        assigned = int(d.get('assigned_to') or u.id)

        if u.role != 'admin':
            assigned = u.id

        c = Client(
            business_name=d['business_name'],
            contact_name=d.get('contact_name'),
            phone=d.get('phone'),
            whatsapp_number=d.get('whatsapp_number'),
            email=d.get('email'),
            category=d.get('category'),
            city=d.get('city'),
            service=d.get('service'),
            source=d.get('source'),
            status=d.get('status', 'new'),
            notes=d.get('notes'),
            assigned_to=assigned,
            created_by=u.id
        )

        db.session.add(c)
        db.session.commit()

        return jsonify(c.public()), 201

    @app.put('/api/clients/<int:cid>')
    @jwt_required()
    def update_client(cid):

        c = Client.query.get_or_404(cid)
        u = current()

        if not can_access_client(c):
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
                setattr(c, k, d[k])

        if u.role == 'admin' and 'assigned_to' in d:
            c.assigned_to = int(d['assigned_to'])

        db.session.commit()

        return jsonify(c.public())

    # =====================================================
    # CALL LOGS
    # =====================================================

    @app.get('/api/clients/<int:cid>/calls')
    @jwt_required()
    def client_calls(cid):

        c = Client.query.get_or_404(cid)

        if not can_access_client(c):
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

        d = request.get_json() or {}

        c = Client.query.get_or_404(d.get('client_id'))

        if not can_access_client(c):
            return jsonify({'error': 'Not permitted'}), 403

        u = current()

        log = CallLog(
            client_id=c.id,
            user_id=u.id,
            call_time=parse_dt(d.get('call_time')) or datetime.utcnow(),
            outcome=d.get('outcome'),
            notes=d.get('notes'),
            duration_minutes=int(d.get('duration_minutes') or 0),
            next_action=d.get('next_action')
        )

        db.session.add(log)
        db.session.flush()

        f = None

        if d.get('followup_at'):
            f = Followup(
                client_id=c.id,
                assigned_to=u.id,
                title=d.get('next_action') or 'Call client again',
                scheduled_at=parse_dt(d['followup_at']),
                notes=d.get('notes')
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

        u = current()

        q = (
            Task.query
            if u.role == 'admin'
            else Task.query.filter_by(user_id=u.id)
        )

        return jsonify([
            x.public()
            for x in q.order_by(Task.due_at.asc()).all()
        ])

    @app.post('/api/tasks')
    @jwt_required()
    def add_task():

        d = request.get_json() or {}
        u = current()

        assigned = int(d.get('user_id') or u.id)

        if u.role != 'admin':
            assigned = u.id

        if not d.get('title'):
            return jsonify({
                'error': 'Task title is required'
            }), 400

        t = Task(
            title=d['title'],
            description=d.get('description'),
            user_id=assigned,
            created_by=u.id,
            client_id=d.get('client_id'),
            due_at=parse_dt(d.get('due_at')),
            priority=d.get('priority', 'medium')
        )

        db.session.add(t)
        db.session.commit()

        return jsonify(t.public()), 201

    @app.patch('/api/tasks/<int:tid>')
    @jwt_required()
    def update_task(tid):

        t = Task.query.get_or_404(tid)
        u = current()

        if u.role != 'admin' and t.user_id != u.id:
            return jsonify({'error': 'Not permitted'}), 403

        d = request.get_json() or {}

        if 'status' in d:
            t.status = d['status']

        if 'title' in d:
            t.title = d['title']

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

        u = current()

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
        u = current()

        c = Client.query.get_or_404(d.get('client_id'))

        if not can_access_client(c):
            return jsonify({'error': 'Not permitted'}), 403

        if not d.get('scheduled_at'):
            return jsonify({
                'error': 'Follow-up date and time are required'
            }), 400

        f = Followup(
            client_id=c.id,
            assigned_to=(
                int(d.get('assigned_to') or u.id)
                if u.role == 'admin'
                else u.id
            ),
            title=d.get('title') or 'Client follow-up',
            scheduled_at=parse_dt(d['scheduled_at']),
            notes=d.get('notes')
        )

        db.session.add(f)
        db.session.commit()

        return jsonify(f.public()), 201

    @app.patch('/api/followups/<int:fid>')
    @jwt_required()
    def update_followup(fid):

        f = Followup.query.get_or_404(fid)
        u = current()

        if u.role != 'admin' and f.assigned_to != u.id:
            return jsonify({'error': 'Not permitted'}), 403

        d = request.get_json() or {}

        if 'scheduled_at' in d:
            f.scheduled_at = parse_dt(d['scheduled_at'])
            f.reminded_15 = False
            f.reminded_now = False

        if 'status' in d:
            f.status = d['status']

        if 'notes' in d:
            f.notes = d['notes']

        db.session.commit()

        return jsonify(f.public())

    # =====================================================
    # NOTIFICATIONS
    # =====================================================

    @app.get('/api/notifications')
    @jwt_required()
    def notifications():

        return jsonify([
            x.public()
            for x in Notification.query.filter_by(
                user_id=current().id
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

        u = current()
        now = datetime.utcnow()

        start = now.replace(
            hour=0,
            minute=0,
            second=0,
            microsecond=0
        )

        end = start + timedelta(days=1)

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
                Followup.scheduled_at < now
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
                user_id=current().id,
                endpoint=sub['endpoint'],
                subscription_json=json.dumps(sub)
            )

            db.session.add(row)

        else:
            row.user_id = current().id
            row.subscription_json = json.dumps(sub)

        db.session.commit()

        return {'status': 'subscribed'}

    # =====================================================
    # ADMIN SEED COMMAND
    # =====================================================

    @app.cli.command('seed-admin')
    def seed_admin():

        email = os.getenv(
            'ADMIN_EMAIL',
            'admin@momo.local'
        ).lower()

        if not User.query.filter_by(email=email).first():

            u = User(
                name=os.getenv('ADMIN_NAME', 'MOMO Admin'),
                email=email,
                role='admin',
                password_hash=generate_password_hash(
                    os.getenv('ADMIN_PASSWORD', 'ChangeMe123!')
                )
            )

            db.session.add(u)
            db.session.commit()

            print('Admin created:', email)

        else:
            print('Admin already exists')

    # =====================================================
    # AUTOMATIC DATABASE TABLE CREATION
    # =====================================================

    with app.app_context():
        db.create_all()
        print("Database tables created successfully.")

    return app
