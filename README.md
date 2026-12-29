# MOMO Task & Follow-up Manager

A self-hostable internal CRM and task manager for MOMO IT TECHNOLOGIES. Includes a React + TypeScript dashboard, Flask REST API, MySQL storage, and a background reminder worker.

## Included features

- Admin and employee login (role-based access)
- Client / lead records and employee assignment
- Call logging with discussion notes and next action
- Follow-up scheduling, rescheduling and completion
- Personal/company task creation and completion
- Dashboard counts, upcoming and overdue follow-ups
- Notification inbox and browser notifications while the workspace is open
- SMTP email and WhatsApp Business Cloud API notification adapters (reminders are sent to the assigned employee phone number)
- Docker Compose deployment with MySQL and Redis

## Quick start (Docker)

Requirements: Docker Desktop (Windows/Mac) or Docker Engine + Docker Compose (Linux).

1. Copy `.env.example` to `.env`.
2. Change `DB_PASSWORD`, `MYSQL_ROOT_PASSWORD`, `JWT_SECRET_KEY`, and `ADMIN_PASSWORD`.
3. Run from this folder:

   ```bash
   docker compose up --build -d
   ```

4. Open `http://localhost:8080`.
5. Sign in with the `ADMIN_EMAIL` and `ADMIN_PASSWORD` values in `.env`.
6. API health check: `http://localhost:5000/api/health`.

The first API startup creates the database tables and the initial admin account. Keep `.env` private and never commit it to GitHub.

## Local development without Docker

### Backend

```bash
cd backend
python -m venv .venv
# Windows: .venv\\Scripts\\activate
# Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
```

Set `DATABASE_URL` and other variables from the root `.env`, then run `python run.py`. A local MySQL database must already exist. Run the reminder worker separately with `python worker.py`.

### Frontend

```bash
cd frontend
npm install
npm run dev
```

Set `VITE_API_URL=http://localhost:5000/api` in `frontend/.env.local` for direct local development.

## Notification setup

### Email

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` in `.env`, then restart the worker:

```bash
docker compose up -d --build worker
```

### WhatsApp

Set `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` from your Meta WhatsApp Business Platform app. Restart the worker. The current adapter sends a text message through the Cloud API. Production business-initiated notifications outside the customer-service window generally require an approved WhatsApp template and compliant opt-in. Review Meta's current policies and pricing before enabling real sends.

### Browser

The frontend asks for browser notification permission and displays new browser-channel notification inbox records while the workspace is open. This initial version does not include VAPID/Web Push delivery to a closed browser; use a Web Push service worker and VAPID keys for that production capability.

## Reminder behavior

The worker checks every 30 seconds. For each pending follow-up, it creates notification records approximately 15 minutes before the scheduled time and at the scheduled time. It sends email and WhatsApp when credentials and destinations are configured, and writes a browser notification inbox item. Delivery outcomes are recorded in the notifications table.

For reliability, keep the worker container running. The current worker is a lightweight polling implementation; before high-volume production, add a transactional outbox, idempotency keys, exponential retry/backoff, delivery preferences per user, and a dedicated queue (Celery/RQ) with monitoring.

## Important production hardening

This is a runnable first release / MVP, not a security-audited enterprise CRM. Before exposing it publicly:

- Use strong unique secrets and HTTPS.
- Restrict CORS to your actual domain.
- Add rate limiting, password reset, MFA and session revocation.
- Add full record-level authorization tests and admin audit logs.
- Add server-side validation, pagination, soft-delete and data-retention controls.
- Add a migration framework (Alembic/Flask-Migrate) instead of relying on `create_all`.
- Add true Web Push/VAPID delivery if alerts must reach closed browsers.
- Configure automated encrypted backups and test restoration.
- Review privacy, consent and applicable messaging rules before contacting clients.

## API overview

- `POST /api/auth/login`, `GET /api/auth/me`
- `GET/POST /api/clients`, `PUT /api/clients/:id`
- `GET /api/clients/:id/calls`, `POST /api/calls`
- `GET/POST /api/tasks`, `PATCH /api/tasks/:id`
- `GET/POST /api/followups`, `PATCH /api/followups/:id`
- `GET /api/notifications`, `GET /api/dashboard/summary`
- `GET/POST /api/users` (admin user creation)

All API routes except `/api/health` and `/api/auth/login` require a Bearer JWT.

## Project layout

```text
backend/       Flask API, SQLAlchemy models, reminder worker
frontend/      React + TypeScript application
nginx/         Reserved for reverse-proxy deployment configuration
docker-compose.yml
.env.example
```


## UI crash fix (App.tsx)

The UI normalizes missing user display names from the email address and uses safe fallbacks before rendering avatars and the dashboard greeting. This prevents `Cannot read properties of undefined (reading 'slice')` when an API response or existing session has no `name` field.

After replacing the project files, restart the Vite development server:
```bash
npm run dev
```
For Docker:
```bash
docker compose up --build -d
```
