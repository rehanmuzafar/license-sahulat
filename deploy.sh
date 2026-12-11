#!/usr/bin/env bash
# Build locally, ship to the server over SSH, restart the containers, check health.
#   ./deploy.sh              (or: make deploy)
# Settings come from .env.deploy (gitignored; see .env.deploy.example):
#   DEPLOY_HOST (ssh alias), EDGE_NETWORK (reverse proxy's Docker network), DEPLOY_DIR, PUBLIC_URL
# Env overrides: DOCKER ("docker" or "sudo docker"), SKIP_BUILD=1
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env.deploy ] && set -a && . ./.env.deploy && set +a

HOST="${DEPLOY_HOST:?set DEPLOY_HOST in .env.deploy (see .env.deploy.example)}"
DEST="${DEPLOY_DIR:-/opt/chatbot}"
EDGE_NETWORK="${EDGE_NETWORK:?set EDGE_NETWORK in .env.deploy}"
DOCKER="${DOCKER:-docker}"
PUBLIC_URL="${PUBLIC_URL:-}"

step() { printf '\n\033[1;35m==> %s\033[0m\n' "$*"; }
t0=$(date +%s)

step "Checking the index"
if [ -f backend/models/index.sha256 ]; then
  (cd backend/models && sha256sum -c --quiet index.sha256 && python3 -c "
import hashlib, json, sys
m = json.load(open('manifest.json'))
bad = [n for n, h in m.items() if hashlib.sha256(open(n, 'rb').read()).hexdigest() != h]
sys.exit(f'changed since indexing: {bad}' if bad else 0)") || { echo "Index files do not match their hashes. Run: make index"; exit 1; }
  MODEL_SHA=$(cut -d' ' -f1 backend/models/index.sha256)
elif [ -f backend/models/model.joblib ]; then
  (cd backend/models && sha256sum -c --quiet model.sha256) || { echo "model.sha256 does not match. Run: make index"; exit 1; }
  MODEL_SHA=$(cut -d' ' -f1 backend/models/model.sha256)
else
  echo "No index. Run: make index"; exit 1
fi
echo "index sha256 ${MODEL_SHA:0:16}…  mode $(grep -E '^mode:' dataset.yaml | awk '{print $2}')"

if [ "${SKIP_BUILD:-0}" != 1 ]; then
  step "Building the frontend"
  [ -d frontend/node_modules ] || (cd frontend && npm ci --no-audit --no-fund)
  (cd frontend && npm run build --silent)
fi

step "Embedding models on $HOST"
# ~560 MB: sent only when the server's copy differs from models.lock.json (normally once).
# On hackathon day this skips, so the 11:30 re-deploy never uploads the models over lab Wi-Fi.
need=$(python3 - <<'PY'
import json; lock = json.load(open("backend/models.lock.json"))
print(" ".join(f"{r.replace('/', '__')}:{v['safetensors_sha256']}" for r, v in lock.items()))
PY
)
missing=$(ssh "$HOST" "for pair in $need; do d=\${pair%%:*}; h=\${pair#*:}; f=$DEST/backend/hf_models/\$d/model.safetensors; [ -f \$f ] && [ \"\$(sha256sum \$f | cut -d' ' -f1)\" = \$h ] || echo \$d; done")
if [ -n "$missing" ]; then
  for d in $missing; do
    [ -d "backend/hf_models/$d" ] || { echo "backend/hf_models/$d missing locally. Run: make models"; exit 1; }
    echo "uploading $d ($(du -sh backend/hf_models/$d | cut -f1))"
    tar -cf - -C backend hf_models/$d | ssh "$HOST" "mkdir -p $DEST/backend && rm -rf $DEST/backend/hf_models/$d && tar -xf - -C $DEST/backend && chmod -R a+rX $DEST/backend/hf_models"
  done
else
  echo "already there (pinned hashes match)"
fi

step "Shipping to $HOST:$DEST"
# tar over ssh. Code and build output are replaced wholesale so deleted files do not linger;
# nothing outside $DEST is touched. Only nginx/chatbot.conf is replaced in nginx/: other files
# there (server-side scripts, cron targets) are left alone.
tar -czf - \
  backend/app backend/requirements.txt backend/Dockerfile backend/.dockerignore backend/models.lock.json nginx/chatbot.conf \
  backend/models frontend/dist docker-compose.yml dataset.yaml \
| ssh "$HOST" "set -e
    mkdir -p $DEST
    rm -rf $DEST/backend/app $DEST/backend/models $DEST/frontend/dist $DEST/nginx/chatbot.conf
    tar -xzf - -C $DEST
    # MODEL_SHA256 pins the hash a second time, outside the models folder.
    printf 'MODEL_SHA256=%s\nEDGE_NETWORK=%s\n' '$MODEL_SHA' '$EDGE_NETWORK' > $DEST/.env
    chmod -R a+rX $DEST/frontend/dist $DEST/backend/models
    # Admin password: generated ON the server once, never printed, never leaves it.
    # Read it yourself: ssh <host> cat $DEST/admin.env
    if [ ! -f $DEST/admin.env ]; then
      umask 077; printf 'ADMIN_PASSWORD=%s\n' \$(head -c 18 /dev/urandom | base64 | tr -d '/+=') > $DEST/admin.env
    fi"

# --force-recreate: the containers bind-mount files that were just replaced; a running
# container keeps the OLD files (and the API keeps the old model in memory) otherwise.
step "Starting the containers"
ssh "$HOST" "cd $DEST && $DOCKER compose up -d --build --force-recreate --remove-orphans 2>&1 | tail -5"

step "Health check (inside the web container: the same path the edge uses)"
ok=0
for _ in $(seq 1 45); do
  if out=$(ssh "$HOST" "docker exec offcon-chatbot-web wget -qO- -T 2 http://127.0.0.1:8080/api/health" 2>/dev/null); then ok=1; break; fi
  sleep 2
done
[ $ok = 1 ] || { echo "API did not become healthy. Logs:"; ssh "$HOST" "cd $DEST && $DOCKER compose logs --tail 30"; exit 1; }
echo "$out"
echo "$out" | grep -q "${MODEL_SHA:0:16}" || { echo "WARNING: the running model is not the one just shipped"; exit 1; }

step "Public check"
if [ -z "$PUBLIC_URL" ]; then
  echo "PUBLIC_URL not set: skipped"
elif curl -fsS --max-time 5 "$PUBLIC_URL/api/health" >/dev/null 2>&1; then
  echo "LIVE: $PUBLIC_URL  ($(( $(date +%s) - t0 ))s)"
else
  echo "Healthy on the VPS, but $PUBLIC_URL/api/health is not reachable yet (certificate + edge block done?)"
fi
