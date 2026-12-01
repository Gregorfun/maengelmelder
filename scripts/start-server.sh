#!/bin/sh
# Startet den Mängelmelder im Hintergrund, falls er nicht schon läuft (z. B. per @reboot-Cron ohne systemd).
cd "$(dirname "$0")/.." || exit 1
NODE=${NODE:-/opt/node22/bin/node}
if pgrep -u "$(id -u)" -f "node server/index.js" >/dev/null 2>&1; then
  echo "Mängelmelder läuft bereits."
  exit 0
fi
mkdir -p data
nohup setsid "$NODE" server/index.js >> data/server.log 2>&1 < /dev/null &
echo "Mängelmelder gestartet (Log: data/server.log)."
