#!/usr/bin/env bash
# Start the exact live bundle on Amazon Linux 2023 with Node 22, like Elastic Beanstalk
# does, and read its pages. Costs nothing and sends nothing: a stand-in replaces `aws`.
#
# Usage: scripts/verify-eb-stack.sh   (needs Docker)
set -euo pipefail
cd "$(dirname "$0")/.."

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/app" "$WORK/bucket/co-define/stories/demo"
# What git holds plus what is not committed yet, minus what .ebignore leaves out.
git ls-files -co --exclude-standard | grep -vE '^(\.claude|\.elasticbeanstalk|\.git)/' | while read -r f; do [ -f "$f" ] && echo "$f"; done | tar -cf - -T - | tar -xf - -C "$WORK/app"
echo '{"at":"2026-01-01T00:00:00.000Z"}' > "$WORK/bucket/live.json"
printf 'goal: Goal\nheadline: It arrived\n' > "$WORK/bucket/co-define/stories/home.yaml"
printf 'title: Demo story\nline: One line.\nwho: For shops.\nrank: 1\nquestions: [{ id: may, ask: May you?, permission: true }]\ncan: [It works.]\n' > "$WORK/bucket/co-define/stories/demo/story.yaml"
cat > "$WORK/aws" <<'A'
#!/bin/sh
case "$1 $2" in
  "sts get-caller-identity") echo 123456789012 ;;
  "s3 cp") cat /bucket/live.json ;;
  "s3 sync") cp -R /bucket/. "$4"/ && rm -f "$4/live.json" ;;
esac
A
chmod +x "$WORK/aws"

docker run --rm --platform "${PLATFORM:-linux/amd64}" -v "$WORK/app:/src:ro" -v "$WORK/bucket:/bucket:ro" -v "$WORK/aws:/usr/local/bin/aws:ro" amazonlinux:2023 bash -c '
set -eE; trap '\''echo "failed at: $BASH_COMMAND"'\'' ERR
dnf install -y -q nodejs22 nodejs22-npm tar shadow-utils util-linux >/dev/null 2>&1
export PATH=/usr/lib/nodejs22/bin:$PATH; command -v node >/dev/null || ln -s "$(ls /usr/bin/node-22)" /usr/bin/node
node --version
useradd webapp; mkdir -p /var/app/current /var/app/live/output; cp -R /src/. /var/app/current; cd /var/app/current
npm install --omit=dev --no-audit --no-fund --loglevel=error || npm-22 install --omit=dev --no-audit --no-fund
chown -R webapp /var/app
CMD=$(sed "s/^web: //" Procfile)
su webapp -s /bin/bash -c "cd /var/app/current; PATH=$PATH VIEW_ONLY=yes AWS_DEFAULT_REGION=ap-southeast-2 OUTPUT_DIR=/var/app/live/output DATABASE_PATH=/var/app/live/empty.db DASHBOARD_PASSWORD=only-in-this-test PORT=8080 exec $CMD" &
for i in $(seq 60); do sleep 1; curl -fs localhost:8080/health | grep -q "\"copy\":\"2026" && break; done
curl -fs localhost:8080/health; echo
curl -s -c /tmp/c -o /dev/null -d password=only-in-this-test localhost:8080/login
curl -s -b /tmp/c localhost:8080/ | grep -q "It arrived"
[ "$(curl -s -b /tmp/c -o /dev/null -w "%{http_code}" -X POST localhost:8080/plan/demo)" = 403 ]
[ "$(curl -s -b /tmp/c -o /dev/null -w "%{http_code}" localhost:8080/enquiries)" = 404 ]
'
echo "✅ the live bundle starts on Amazon Linux 2023, shows the copy and refuses changes"
