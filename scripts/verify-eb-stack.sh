#!/usr/bin/env bash
#
# Verify the Elastic Beanstalk stack WITHOUT spending money on AWS.
#
# Reproduces the server on the official amazonlinux:2023 image: installs the
# exact package list from .ebextensions/20-chromium.config, the same Node major
# version as the EB platform, our dependencies, Playwright's Chromium, and then
# runs the full test suite (which renders real PNGs in that Chromium).
#
# If this passes, the only unknown left on AWS is Elastic Beanstalk itself.
#
# Usage: scripts/verify-eb-stack.sh
set -euo pipefail

cd "$(dirname "$0")/.."

# --- package list comes from the deploy config, so the two cannot drift -------
PKGS=$(awk '
  /^packages:/            { f = 1; next }
  f && /^[^ ]/            { exit }
  f && /^    [A-Za-z0-9]/ { sub(/:.*/, "", $1); print $1 }
' .ebextensions/20-chromium.config)

echo "packages: $(echo "$PKGS" | wc -l | tr -d ' ')"

# --- same Node major version as the EB Node.js 22 platform -------------------
NODE_TARBALL=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt \
  | grep -o 'node-v[0-9.]*-linux-'"$(uname -m | sed 's/x86_64/x64/')"'\.tar\.xz' \
  | head -1)
echo "node: $NODE_TARBALL"

docker run --rm \
  -v "$PWD":/src:ro \
  -v "$PWD/.cache/playwright-linux":/opt/pw \
  -e NODE_TARBALL="$NODE_TARBALL" \
  -e PKGS="$PKGS" \
  -w /work \
  amazonlinux:2023 \
  bash -euxo pipefail -c '
    # tar/xz/gzip are absent from the base image; curl is already there as
    # curl-minimal and explicitly requesting it would conflict with it.
    # procps-ng supplies pgrep, which scripts/render-test.ts uses to count
    # browser processes (tests only — src/ never shells out).
    dnf -y install --setopt=install_weak_deps=False $PKGS tar xz gzip procps-ng

    curl -fsSL "https://nodejs.org/dist/latest-v22.x/$NODE_TARBALL" \
      | tar -xJ -C /usr/local --strip-components=1
    node --version && npm --version

    # Must be exported for BOTH the install and the tests: Playwright resolves
    # the browser path at launch time, so a value scoped to the install line
    # alone makes the renderer look in the wrong cache directory.
    export PLAYWRIGHT_BROWSERS_PATH=/opt/pw

    mkdir -p /work
    tar --exclude=node_modules --exclude=data --exclude=output \
        --exclude=.env --exclude=.git --exclude=.ebignore --exclude=.cache \
        -cf - -C /src . | tar -xf - -C /work

    # The suite writes data/test.db and output/ — same dirs the server creates.
    mkdir -p /work/data /work/output

    npm install --no-audit --no-fund
    npx playwright install chromium

    # Full suite: typecheck, smoke, pipeline, and real PNG rendering in the
    # Chromium that would run on the server.
    npm test
  '

echo "AL2023 stack verified."
