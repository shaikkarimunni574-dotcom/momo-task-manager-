import time, os
from app import create_app, db
app=create_app()
if __name__=='__main__':
    with app.app_context():
        for attempt in range(30):
            try: db.create_all(); break
            except Exception as e:
                print('Waiting for database:',e); time.sleep(3)
        if os.getenv('SEED_ADMIN','true').lower()=='true':
            from app import User
            from werkzeug.security import generate_password_hash
            email=os.getenv('ADMIN_EMAIL','admin@momo.local').lower()
            if not User.query.filter_by(email=email).first():
                db.session.add(User(name=os.getenv('ADMIN_NAME','MOMO Admin'),email=email,role='admin',password_hash=generate_password_hash(os.getenv('ADMIN_PASSWORD','ChangeMe123!')))); db.session.commit()
    app.run(host='0.0.0.0',port=5000)
