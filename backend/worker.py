"""Reminder dispatcher. Runs continuously and checks due follow-ups/tasks."""
import os
import time
import smtplib
import requests
from datetime import datetime, timezone, timedelta
from email.message import EmailMessage
from app import create_app, db, Followup, User, Client, Notification, Task

app = create_app(init_db=True, seed_admin=False)


def utcnow_naive():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def send_email(to, subject, body):
    host = os.getenv('SMTP_HOST')
    user = os.getenv('SMTP_USER')
    password = os.getenv('SMTP_PASSWORD')
    if not all([host, user, password, to]):
        return False, 'SMTP not configured or recipient missing'
    try:
        msg = EmailMessage()
        msg['Subject'] = subject
        msg['From'] = os.getenv('SMTP_FROM', user)
        msg['To'] = to
        msg.set_content(body)
        with smtplib.SMTP(host, int(os.getenv('SMTP_PORT', '587')), timeout=20) as s:
            s.starttls()
            s.login(user, password)
            s.send_message(msg)
        return True, 'sent'
    except Exception as exc:
        return False, str(exc)[:300]


def send_whatsapp(number, body):
    token = os.getenv('WHATSAPP_TOKEN')
    phone_id = os.getenv('WHATSAPP_PHONE_NUMBER_ID')
    if not token or not phone_id or not number:
        return False, 'WhatsApp Cloud API not configured or number missing'
    try:
        url = f'https://graph.facebook.com/v20.0/{phone_id}/messages'
        payload = {'messaging_product': 'whatsapp', 'to': number, 'type': 'text', 'text': {'body': body}}
        r = requests.post(url, json=payload, headers={'Authorization': f'Bearer {token}'}, timeout=20)
        return r.ok, r.text[:500]
    except Exception as exc:
        return False, str(exc)[:300]


def record(user_id, fid, channel, message, ok):
    db.session.add(Notification(
        user_id=user_id,
        followup_id=fid,
        channel=channel,
        message=message,
        status='sent' if ok else 'failed',
        sent_at=utcnow_naive() if ok else None
    ))


def dispatch(f, offset_label):
    c = db.session.get(Client, f.client_id)
    u = db.session.get(User, f.assigned_to)
    if not c or not u:
        return
    message = f'Reminder ({offset_label}): {c.business_name} — {f.title}. Scheduled: {f.scheduled_at.strftime("%d %b %Y, %I:%M %p UTC")}'
    # Email and WhatsApp are attempted only when credentials and destinations exist.
    ok, _ = send_email(u.email, 'MOMO follow-up reminder', message)
    record(u.id, f.id, 'email', message, ok)
    ok, _ = send_whatsapp(u.phone, message)
    record(u.id, f.id, 'whatsapp', message, ok)
    # Browser notification is surfaced in the app's notification inbox.
    record(u.id, f.id, 'browser', message, True)


def run_forever():
    with app.app_context():
        print('MOMO reminder worker started')
        while True:
            now = utcnow_naive()
            try:
                due_15 = Followup.query.filter_by(
                    status='pending',
                    reminded_15=False
                ).filter(
                    Followup.scheduled_at <= now + timedelta(minutes=15),
                    Followup.scheduled_at > now
                ).all()
                for f in due_15:
                    dispatch(f, 'in 15 min')
                    f.reminded_15 = True

                due_now = Followup.query.filter_by(
                    status='pending',
                    reminded_now=False
                ).filter(
                    Followup.scheduled_at <= now,
                    Followup.scheduled_at > now - timedelta(minutes=5)
                ).all()
                for f in due_now:
                    dispatch(f, 'now')
                    f.reminded_now = True

                # Task due reminders appear once in the notification inbox (avoid duplicate inserts).
                tasks = Task.query.filter_by(status='pending').filter(
                    Task.due_at.isnot(None),
                    Task.due_at <= now,
                    Task.due_at > now - timedelta(minutes=5)
                ).all()
                for t in tasks:
                    msg = f'Task due: {t.title}'
                    exists = Notification.query.filter_by(
                        user_id=t.user_id,
                        followup_id=None,
                        channel='browser',
                        message=msg
                    ).filter(Notification.created_at >= t.due_at - timedelta(minutes=1)).first()
                    if not exists:
                        db.session.add(Notification(
                            user_id=t.user_id,
                            channel='browser',
                            message=msg,
                            status='sent',
                            sent_at=now
                        ))

                db.session.commit()
            except Exception as e:
                db.session.rollback()
                print('Reminder worker error:', e)
            finally:
                db.session.remove()
            time.sleep(30)


if __name__ == '__main__':
    run_forever()
