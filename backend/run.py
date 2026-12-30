import os
from app import create_app

# Works for both `gunicorn run:app` (Render/Docker) and `python run.py` (local dev).
app = create_app(init_db=True, seed_admin=True)

if __name__ == '__main__':
    port = int(os.getenv('PORT', '5000'))
    app.run(host='0.0.0.0', port=port)
