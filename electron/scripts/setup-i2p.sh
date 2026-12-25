#!/bin/bash
# ============================================================================
# Java I2P Setup Script fuer Linux (Debian/Ubuntu)
#
# HINWEIS (Spec 007): SecuChat liefert auf Windows einen eigenen i2pd-Router
# im Paket mit. Auf Linux kommt der Router aus dem Systempaket — Java I2P
# bleibt der manuelle Fallback. Java I2P hat die SAM-Bridge NICHT ab Werk
# aktiviert; nach der Installation muss SAM in der Router-Konsole
# (http://127.0.0.1:7070/configclients -> 'Run all clients') aktiviert werden.
#
# Nach erfolgreicher Installation:
#   1. Router starten: 'i2prouter-nowrapper'
#   2. SAM aktivieren (siehe oben)
#   3. SecuChat Desktop starten (verbindet via SAM auf 127.0.0.1:7656)
#
# Verwendung: ./setup-i2p.sh [--uninstall]
# ============================================================================

set -euo pipefail

UNINSTALL=false
if [[ "${1:-}" == "--uninstall" ]]; then
    UNINSTALL=true
fi

echo "[setup-i2p] Entferne Java I2P..."
sudo apt-get remove -y i2p i2p-keyring 2>/dev/null || true
sudo apt-get autoremove -y 2>/dev/null || true
echo "[setup-i2p] Fertig (uninstall)."
exit 0
