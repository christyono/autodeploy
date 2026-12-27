#!/usr/bin/env bash
# The parts that need a real Linux machine: the services, the restarts, and an update that is killed halfway.
# It installs services, so run it only on a machine you can throw away, such as a CI runner.
set -euo pipefail
[[ -n "${CI:-}" ]] || { echo "This installs services. It's meant for CI."; exit 1; }
tool="$(cd "$(dirname "$0")/.." && pwd)/autodeploy"
cd "$(mktemp -d)"; export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com

git init -q --bare -b main origin.git; git clone -q origin.git dev; git -C dev checkout -q -B main
cat > dev/autodeploy.conf <<'CONF'
name=trial
test='grep -q . page/index.html'
install='bash install.sh'
health=http://127.0.0.1:3999/healthz
CONF
cat > dev/install.sh <<'INSTALL'
set -e
sudo tee /etc/systemd/system/trial.service >/dev/null <<UNIT
[Service]
User=$(id -un)
WorkingDirectory=$PWD/page
ExecStart=$(cat start)
Restart=always
UNIT
sudo systemctl daemon-reload; sudo systemctl restart trial
if [[ -e slow ]]; then sleep 60; fi
INSTALL
mkdir dev/page; echo ok > dev/page/healthz; echo "/usr/bin/python3 -m http.server 3999 --bind 127.0.0.1" > dev/start
push() { echo "$1" > dev/page/index.html; git -C dev add -A; git -C dev commit -qm "$1"; git -C dev push -q origin main; echo "pushed: $1"; }
shows() { for _ in $(seq 60); do [[ "$(curl -fs http://127.0.0.1:3999/ || true)" == "$1" ]] && { echo "live: $1"; return 0; }; sleep 1; done; fail "expected $1"; }
says() { for _ in $(seq 120); do if [[ "$(autodeploy status || true)" == *"$1"* ]]; then echo "status: $1"; return 0; fi; sleep 1; done; fail "expected status: $1"; }
fail() { echo "FAILED: $1"; autodeploy status || true; autodeploy log trial || true; sudo journalctl -u autodeploy-trial -u trial -n 60 --no-pager; exit 1; }

push one; git clone -q origin.git live; (cd live && bash install.sh); shows one
sudo mkdir -p /etc/systemd/system/autodeploy-trial.service.d
printf '[Service]\nEnvironment=AUTODEPLOY_EVERY=2 AUTODEPLOY_WAIT=8\n' | sudo tee /etc/systemd/system/autodeploy-trial.service.d/fast.conf >/dev/null
"$tool" add live
push two; shows two
echo /bin/false > dev/start; push crashes; says "didn't start or didn't answer. The previous version is back"; shows two
echo "/usr/bin/python3 -m http.server 3999 --bind 127.0.0.1" > dev/start; push three; shows three
touch dev/slow; push slow; shows slow; sudo systemctl kill --signal=KILL autodeploy-trial; says "was cut off"; shows three
git -C dev rm -q slow; push four; shows four
sleep 12; lines="$(sudo journalctl -u autodeploy-trial --since '-5s' --no-pager -q | wc -l)"; [[ "$lines" == 0 ]] || fail "it writes to the journal with nothing to do"
autodeploy status
autodeploy remove trial; shows four; ! systemctl is-active --quiet autodeploy-trial
echo "All good."
