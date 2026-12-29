#!/usr/bin/env bash
# Sites that bring no settings: `add` has to find out by itself how they run.
# It installs services, so run it only on a machine you can throw away, such as a CI runner.
set -euo pipefail
[[ -n "${CI:-}" ]] || { echo "This installs services. It's meant for CI."; exit 1; }
tool="$(cd "$(dirname "$0")/.." && pwd)/autodeploy"
cd "$(mktemp -d)"; export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
fail() { echo "FAILED: $1"; autodeploy status || true; autodeploy log my-site | tail -60 || true; sudo journalctl -u autodeploy-my-site -u web -n 40 --no-pager; exit 1; }
service() { # <name> <folder> <command>
  printf '[Service]\nUser=%s\nWorkingDirectory=%s\nExecStart=%s\nRestart=always\nRestartSec=1\n[Install]\nWantedBy=multi-user.target\n' "$(id -un)" "$2" "$3" | sudo tee "/etc/systemd/system/$1.service" >/dev/null
  sudo systemctl daemon-reload; sudo systemctl enable --quiet "$1"; sudo systemctl restart "$1"
}
bun="$(command -v bun)"

# A site in a folder of its repository, with a database, a build step, tests, and a second service without an address.
git init -q --bare -b main My.Site.git; git clone -q My.Site.git dev; git -C dev checkout -q -B main; mkdir -p dev/server
cat > dev/server/index.ts <<'TS'
import { Database } from "bun:sqlite";
const db = new Database("data.db", { create: true }); db.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS visits (at INTEGER)"); db.exec("INSERT INTO visits VALUES (1)");
Bun.serve({ port: 4100, fetch: async (req) => new URL(req.url).pathname === "/" ? new Response(await Bun.file("dist/version").text()) : new Response("", { status: 404 }) });
TS
echo 'setInterval(() => {}, 1000);' > dev/server/worker.ts
echo 'import { expect, test } from "bun:test"; test("version", async () => expect(await Bun.file("version").text()).not.toContain("untested"));' > dev/server/site.test.ts
echo '{ "name": "site", "scripts": { "build": "mkdir -p dist && cp version dist/version", "test": "bun test" }, "dependencies": { "is-number": "7.0.0" } }' > dev/server/package.json
printf 'node_modules\ndist\ndata.db*\n' > dev/.gitignore
(cd dev/server && bun install >/dev/null 2>&1)
push() { echo "$1" > dev/server/version; git -C dev add -A; git -C dev commit -qm "$1"; git -C dev push -q origin main; echo "pushed: $1"; }
shows() { for _ in $(seq 60); do [[ "$(curl -fs http://127.0.0.1:4100/ || true)" == "$1" ]] && { echo "live: $1"; return 0; }; sleep 1; done; fail "expected $1"; }
says() { for _ in $(seq 90); do if [[ "$(autodeploy status || true)" == *"$1"* ]]; then echo "status: $1"; return 0; fi; sleep 1; done; fail "expected status: $1"; }

push one; git clone -q My.Site.git live
out="$("$tool" add live 2>&1 || true)"; [[ "$out" == *"No running systemd service"* ]] || fail "it should ask for a service: $out"
(cd live/server && bun install --frozen-lockfile >/dev/null 2>&1 && bun run build >/dev/null)
service web "$PWD/live/server" "$bun index.ts"; service web-worker "$PWD/live/server" "$bun worker.ts"; shows one
sudo mkdir -p /etc/systemd/system/autodeploy-my-site.service.d
printf '[Service]\nEnvironment=AUTODEPLOY_EVERY=2 AUTODEPLOY_WAIT=8\n' | sudo tee /etc/systemd/system/autodeploy-my-site.service.d/fast.conf >/dev/null

(cd live && "$tool" add) || fail "add didn't finish"
settings="$(cat ~/.local/state/autodeploy/my-site/settings)"; echo "$settings"
for line in 'folder=server' 'health=http://127.0.0.1:4100/' 'data.db' 'web' 'web-worker'; do [[ "$settings" == *"$line"* ]] || fail "the settings should have $line"; done
[[ "$(autodeploy status)" != *PROBLEM* ]] || fail "it should be fine"
ls ~/autodeploy-backups/my-site/*/data.db
push two; shows two
push untested; says "its tests failed"; shows two
echo 'throw new Error("no");' >> dev/server/index.ts; push crashes; says "The previous version is back"; shows two
sed -i '$d' dev/server/index.ts; push three; shows three
systemctl is-active --quiet web-worker || fail "the second service should run"

# Adding a site whose tests fail says so right away, instead of leaving it to be found out later.
autodeploy remove my-site; push untested
if out="$("$tool" add live 2>&1)"; then fail "add should fail"; fi
[[ "$out" == *"its tests failed"*"isn't set up yet"* ]] || fail "it should say why: $out"
push four; shows four
echo "All good."
