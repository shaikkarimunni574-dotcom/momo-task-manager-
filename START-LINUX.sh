#!/usr/bin/env bash
set -e
[ -f .env ] || cp .env.example .env
echo "Edit .env and set strong passwords before running."
docker compose up --build -d
echo "Open http://localhost:8080 after the containers start."
