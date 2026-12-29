@echo off
copy .env.example .env
 echo.
 echo Edit .env and set strong passwords before running.
 docker compose up --build -d
 echo.
 echo Open http://localhost:8080 after the containers start.
 pause
