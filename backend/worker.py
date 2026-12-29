"""Reminder dispatcher. Runs continuously and checks due follow-ups/tasks."""
import os, time, smtplib, requests
from datetime import datetime, timedelta
from email.message import EmailMessage
from dotenv import load_dotenv
from app import create_app, db, Followup, User, Client, Notification, Task
load_dotenv(); app=create_app()

def send_email(to, subject, body):
    host=os.getenv('SMTP_HOST'); user=os.getenv('SMTP_USER'); password=os.getenv('SMTP_PASSWORD')
    if not all([host,user,password,to]): return False,'SMTP not configured or recipient missing'
    msg=EmailMessage(); msg['Subject']=subject; msg['From']=os.getenv('SMTP_FROM',user); msg['To']=to; msg.set_content(body)
    with smtplib.SMTP(host,int(os.getenv('SMTP_PORT','587'))) as s:
        s.starttls(); s.login(user,password); s.send_message(msg)
    return True,'sent'

def send_whatsapp(number, body):
    token=os.getenv('WHATSAPP_TOKEN'); phone_id=os.getenv('WHATSAPP_PHONE_NUMBER_ID')
    if not token or not phone_id or not number: return False,'WhatsApp Cloud API not configured or number missing'
    url=f'https://graph.facebook.com/v20.0/{phone_id}/messages'
    payload={'messaging_product':'whatsapp','to':number,'type':'text','text':{'body':body}}
    r=requests.post(url,json=payload,headers={'Authorization':f'Bearer {token}'},timeout=20)
    return r.ok, r.text[:500]

def record(user_id, fid, channel, message, ok):
    db.session.add(Notification(user_id=user_id,followup_id=fid,channel=channel,message=message,status='sent' if ok else 'failed',sent_at=datetime.utcnow() if ok else None))

def dispatch(f, offset_label):
    c=Client.query.get(f.client_id); u=User.query.get(f.assigned_to)
    if not c or not u: return
    message=f'Reminder: {c.business_name} — {f.title}. Scheduled: {f.scheduled_at.strftime("%d %b %Y, %I:%M %p UTC")}'
    # Email and WhatsApp are attempted only when credentials and destinations exist.
    ok,detail=send_email(u.email,'MOMO follow-up reminder',message); record(u.id,f.id,'email',message,ok)
    ok,detail=send_whatsapp(u.phone,message); record(u.id,f.id,'whatsapp',message,ok)
    # Browser notification is surfaced in the app's notification inbox; Web Push delivery can be added with VAPID keys.
    record(u.id,f.id,'browser',message,True)
    db.session.commit()

with app.app_context():
    print('MOMO reminder worker started')
    while True:
        now=datetime.utcnow()
        try:
            due=Followup.query.filter_by(status='pending',reminded_15=False).filter(Followup.scheduled_at<=now+timedelta(minutes=15),Followup.scheduled_at>now+timedelta(minutes=14)).all()
            for f in due: dispatch(f,'15 minutes'); f.reminded_15=True
            exact=Followup.query.filter_by(status='pending',reminded_now=False).filter(Followup.scheduled_at<=now,Followup.scheduled_at>now-timedelta(minutes=2)).all()
            for f in exact: dispatch(f,'now'); f.reminded_now=True
            # Task due reminders appear in the notification inbox.
            tasks=Task.query.filter_by(status='pending').filter(Task.due_at<=now,Task.due_at>now-timedelta(minutes=2)).all()
            for t in tasks:
                db.session.add(Notification(user_id=t.user_id,channel='browser',message=f'Task due: {t.title}',status='sent'))
            db.session.commit()
        except Exception as e:
            db.session.rollback(); print('Reminder worker error:',e)
        time.sleep(30)
