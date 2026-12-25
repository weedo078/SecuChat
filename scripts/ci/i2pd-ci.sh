#!/usr/bin/env bash
#
# CI-Hilfe (Spec 003): zwei i2pd-Router mit getrenntem Datadir starten und
# warten, bis die SAM-Ports tatsaechlich lauschen.
#
# Hintergrund — der Job war ohne diese Logik flaky:
#
#   1. Die SAM-Bridge startet in i2pd 2.59.0 HINTER dem NetDB-Reseed:
#      daemon/Daemon.cpp:309 startet die NetDB, :366 den Client-Kontext, und
#      ERST dort laeuft die SAM-Bridge (libi2pd_client/ClientContext.cpp:62-80,
#      "Clients: Starting SAM bridge at ...").
#      NetDb::Start() loest den Reseed sofort aus, wenn die NetDB leer ist
#      (libi2pd/NetDb.cpp:66-72: m_RouterInfos.size() < reseed.threshold
#      ODER m_Floodfills.GetSize() < NETDB_MIN_FLOODFILLS) — bei frischem
#      Datadir also IMMER, unabhaengig vom Schwellwert.
#      Reseeder::ReseedFromServers() (libi2pd/Reseed.cpp) versucht danach bis
#      zu 10 HTTPS-Abrufe der Reseed-Server ("while (reseedRetries < 10)").
#      Ist reseed.diva.exchange vom Runner nicht erreichbar, haengt jeder
#      Versuch in einem langen TCP-/TLS-Timeout — die SAM-Bridge startet in
#      dieser Zeit nicht: "connect ECONNREFUSED 127.0.0.1:7657".
#
#      Gegenmittel: "--reseed.file=" auf einen Pfad, den es nicht gibt.
#      Reseeder::Bootstrap() nimmt dann den Dateizweig (libi2pd/Reseed.cpp),
#      ProcessSU3File() scheitert sofort ("Can't open file") — der Reseed endet
#      ohne einen einzigen Netzwerkzugriff. Der Router laeuft danach genau wie
#      im fehlgeschlagenen Fall weiter, nur ohne Verzoegerung.
#      (Ein leeres "--reseed.urls=" ist nicht moeglich: boost::program_options
#      lehnt auf der Kommandozeile einen leeren Wert nach "=" ab — "the
#      argument for option '--reseed.urls' should follow immediately after
#      the equal sign".)
#      So bleibt der Gate-Job netzunabhaengig — Spec 003 nimmt das echte
#      I2P-Netz ausdruecklich aus dem scope ("nur localhost").
#
#   2. Ein offener Port beweist nichts, ein akzeptierter schon: deshalb wird
#      per /dev/tcp wirklich verbunden statt nur der Socket-Status gelesen.
#
#   3. Sollte ein Port trotzdem ausbleiben, werden beide Router einmal neu
#      gestartet — der Gate-Job soll nicht am ersten Versuch scheitern.
#
#   5. "apt-get install i2pd" kann einen Distro-Dienst starten, der den
#      SAM-Port 7656 belegt. Dann bindet unser Router-A den Port nicht
#      ("Clients: Exception in SAM bridge: bind: Address already in use")
#      — und der Client spricht mit dem Fremdprozess statt mit unserem
#      Router. Der Nachweis waere damit wertlos. Deshalb stoppen wir den
#      Dienst, beenden ALLE i2pd-Prozesse vor dem Start und pruefen nach
#      dem Boot, dass die SAM-Ports von unseren eigenen PIDs gehalten werden.
#
#   4. Die SAM-Bridge laeuft in i2pd 2.59.0 in einem eigenen Thread
#      (SAMBridge erbt von RunnableService, libi2pd/util.h:176-201 — eigener
#      io_context + eigener std::thread). Mit der Voreinstellung
#      "sam.singlethread=true" wird die Destination DORT erzeugt
#      (libi2pd_client/SAM.cpp:1527-1529: CreateNewLocalDestination
#      (GetIOService (), keys, true, &params)) — inklusive Tunnel-Pool.
#      Ohne Peers (frisches Datadir, kein Reseed) dreht die Tunnelsuche auf
#      diesem Thread ("Can't select first hop for a tunnel", "Can't find any
#      router, skip creating tunnel") und der SAM-Thread antwortet nicht
#      mehr: SESSION CREATE lief in den 70-s-Timeout ("SAM request timed out
#      after 70000ms: SESSION"). Mit "--sam.singlethread=false" laeuft die
#      Destination im Service des Routers, der SAM-Thread bleibt frei und
#      antwortet sofort.
#
# Aufruf:
#   bash scripts/ci/i2pd-ci.sh boot      # Override + beide Router + warten
#   bash scripts/ci/i2pd-ci.sh restart   # Router stoppen, neu starten, warten
#   bash scripts/ci/i2pd-ci.sh wait      # nur auf die SAM-Ports warten
#
# Zeilenenden: LF. CRLF waere auf dem Linux-Runner ein Syntaxfehler.
#
set -euo pipefail

SAM_PORT_A=7656
SAM_PORT_B=7657
SAM_WAIT_SECS=60
RUNNER_TMP="${RUNNER_TEMP:-$HOME}"
ROUTER_GROUP=""

die() { echo "::error::$*"; exit 1; }

# ── AppArmor ────────────────────────────────────────────────────────────────
# Das Ubuntu-Paket-Profil /etc/apparmor.d/usr.bin.i2pd erlaubt
# "/var/lib/i2pd/** rw" — Anlegen und Schreiben der PID-Datei, aber KEIN
# file_lock (k). i2pd 2.59 legt die PID-Datei immer ins Datadir
# (daemon/UnixDaemon.cpp: pidfile == "" -> DataDirPath("i2pd.pid")) und bricht
# den Start ab, wenn lockf() scheitert — genau der beobachtete Abbruch
# "Could not lock pid file ...: Permission denied"
# (apparmor="DENIED" operation="file_lock" requested_mask="k").
# Das Profil hat dafuer den vorgesehenen Hook
# "#include if exists <local/usr.bin.i2pd>" — dort ergaenzen wir "k" und die
# Netzwerk-Regeln (abstractions/base enthaelt keine) und laden das Profil neu.
install_apparmor_override() {
  if ! command -v apparmor_parser >/dev/null 2>&1; then
    echo "::warning::apparmor_parser nicht gefunden — AppArmor-Profil bleibt unveraendert"
    return 0
  fi
  sudo mkdir -p /etc/apparmor.d/local
  {
    echo '# CI-Override (Runner-only, scripts/ci/i2pd-ci.sh)'
    echo '/var/lib/i2pd/** rwk,'
    echo 'network inet stream,'
    echo 'network inet dgram,'
    echo 'network inet6 stream,'
    echo 'network inet6 dgram,'
  } > "$RUNNER_TMP/i2pd-aa-local"
  sudo install -m 644 "$RUNNER_TMP/i2pd-aa-local" /etc/apparmor.d/local/usr.bin.i2pd
  if sudo apparmor_parser -r /etc/apparmor.d/usr.bin.i2pd; then
    echo "AppArmor-Profil mit lokalem Override neu geladen (file_lock + network erlaubt)"
  else
    echo "::warning::apparmor_parser -r fehlgeschlagen — Profil wird ersatzweise entladen"
    sudo apparmor_parser -R /etc/apparmor.d/usr.bin.i2pd || true
  fi
}

# ── Prozess-Hilfen ──────────────────────────────────────────────────────────
# Der Router laeuft als eigener Linux-User ("i2pd"). Ohne sudo sieht der
# Runner den Prozess nicht (procfs-Sichtbarkeit), und "kill -0" gegen
# einen Prozess eines fremden Users scheitert an EPERM. Genau daran
# scheiterte der Nachweis: der Router laeuft, wurde aber als tot
# gemeldet ("i2pd-a laeuft nicht (PID='')"), der Fallback startete einen
# zweiten Router auf denselben Ports ("bind: Address already in use") —
# und der Job wurde rot. Deshalb: Prozesssuche UND Lebenszeichen per sudo.
router_pid() {
  # Eigene Variablennamen (rp_*): unter "set -u" kollidiert ein Name, den
  # der Aufrufer ebenfalls benutzt, mit "unbound variable".
  rp_datadir="$1"
  rp_pid=""
  # Primaerquelle: die PID-Datei, die i2pd selbst in sein Datadir schreibt.
  if sudo test -f "$rp_datadir/i2pd.pid"; then
    rp_pid="$(sudo cat "$rp_datadir/i2pd.pid" 2>/dev/null | tr -cd '0-9')"
  fi
  # Fallback: Prozessliste. "ps -C i2pd" filtert nach dem Prozessnamen
  # und trifft damit weder sudo noch das Suchkommando selbst.
  if [ -z "$rp_pid" ]; then
    rp_pid="$(sudo ps -o pid=,args= -C i2pd 2>/dev/null | grep -F -- "--datadir=$rp_datadir" | head -n 1 | awk '{print $1}' || true)"
  fi
  echo "$rp_pid"
}

# Lebenszeichen des Routers (sudo noetig, s. router_pid).
router_alive() {
  ra_pid="$1"
  [ -n "$ra_pid" ] || return 1
  sudo kill -0 "$ra_pid" 2>/dev/null
}

# Beendet alle i2pd-Prozesse, die zu einem Datadir gehoeren.
stop_router_for_datadir() {
  sr_datadir="$1"
  # Primaerquelle: die PID-Datei, die i2pd selbst in sein Datadir schreibt.
  if sudo test -f "$sr_datadir/i2pd.pid"; then
    sr_pid="$(sudo cat "$sr_datadir/i2pd.pid" 2>/dev/null | tr -cd '0-9')"
    if [ -n "$sr_pid" ]; then
      echo "::warning::Vorgaenger-Router fuer $sr_datadir wird beendet (PID $sr_pid)"
      sudo kill "$sr_pid" 2>/dev/null || true
    fi
  fi
  sr_pids="$(sudo ps -o pid=,args= -C i2pd 2>/dev/null | grep -F -- "--datadir=$sr_datadir" | awk '{print $1}' || true)"
  [ -n "$sr_pids" ] || return 0
  echo "::warning::Reste eines Vorgaenger-Routers fuer $sr_datadir werden beendet (PID: $sr_pids)"
  for sr_p in $sr_pids; do
    sudo kill "$sr_p" 2>/dev/null || true
  done
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    sr_pids="$(sudo ps -o pid=,args= -C i2pd 2>/dev/null | grep -F -- "--datadir=$sr_datadir" | awk '{print $1}' || true)"
    [ -z "$sr_pids" ] && return 0
    sleep 1
  done
  for sr_p in $sr_pids; do
    sudo kill -9 "$sr_p" 2>/dev/null || true
  done
  sleep 1
}

# Beendet jeden Prozess, der einen der uebergebenen Ports haelt.
# Sicherheitsnetz gegen Reste eines Vorgaenger-Routers: sonst bindet der
# neue Router die Ports nicht ("bind: Address already in use") und der
# Job scheitert doppelt. "ss" sieht auch Prozesse eines fremden Users.
kill_port_holders() {
  for kph_port in "$@"; do
    kph_pids="$(sudo ss -lntup 2>/dev/null | grep -E ":${kph_port}[[:space:]]" | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u || true)"
    for kph_pid in $kph_pids; do
      echo "::warning::Port $kph_port wird von PID $kph_pid gehalten — Prozess wird beendet"
      sudo kill "$kph_pid" 2>/dev/null || true
    done
  done
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    kph_busy=""
    for kph_port in "$@"; do
      if sudo ss -lntup 2>/dev/null | grep -qE ":${kph_port}[[:space:]]"; then
        kph_busy="$kph_busy $kph_port"
      fi
    done
    [ -z "$kph_busy" ] && return 0
    sleep 1
  done
  for kph_port in "$@"; do
    kph_pids="$(sudo ss -lntup 2>/dev/null | grep -E ":${kph_port}[[:space:]]" | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u || true)"
    for kph_pid in $kph_pids; do
      sudo kill -9 "$kph_pid" 2>/dev/null || true
    done
  done
  sleep 1
}

# ── Router ──────────────────────────────────────────────────────────────────
# Startet einen Router. Rueckgabe 0 = laeuft, 1 = innerhalb der 3-s-Kontrolle
# gestorben.
boot_router() {
  name="$1"; sam_port="$2"; udp_port="$3"; tcp_port="$4"; ssu_port="$5"
  datadir="/var/lib/i2pd/ct-$name"
  # Reste eines Vorgaenger-Routers mit diesem Datadir beenden, BEVOR das
  # Datadir neu belegt wird: sonst bindet der neue Router die Ports
  # nicht ("bind: Address already in use") und der Nachweis wuerde gegen
  # den alten Prozess laufen.
  stop_router_for_datadir "$datadir"
  kill_port_holders "$sam_port" "$udp_port" "$tcp_port" "$ssu_port"
  sudo rm -rf "$datadir"
  sudo install -d -o i2pd -g "$ROUTER_GROUP" -m 750 "$datadir"
  # Leere Config-Datei: so wird keine Distro-Config (/etc/i2pd/i2pd.conf)
  # nachgeladen und der Kommandozeilen-Stand bleibt unveraendert.
  sudo -u i2pd touch "$datadir/i2pd.conf"
  echo "datadir $datadir ($(sudo stat -c '%U:%G %a' "$datadir"))"
  # --reseed.file=<Pfad, den es nicht gibt> : siehe Kopfkommentar. Ohne
  # diese Sperre haengt der Reseed in langen HTTPS-Timeouts und die
  # SAM-Bridge startet nicht.
  # --sam.singlethread=false : siehe Kopfkommentar. Mit der Voreinstellung
  # blockiert die Tunnelsuche ohne Peers den SAM-Thread — SESSION CREATE
  # antwortet dann nie.
  # --loglevel=debug : protokolliert den empfangenen SESSION-CREATE-Befehl
  # ("SAM: Session create: ...") — ohne das ist nicht erkennbar, ob der
  # Router die Anfrage ueberhaupt verarbeitet.
  sudo -u i2pd i2pd --datadir="$datadir" --conf="$datadir/i2pd.conf" --certsdir=/usr/share/i2pd/certificates --sam.enabled=true --sam.address=127.0.0.1 --sam.port="$sam_port" --sam.portudp="$udp_port" --sam.singlethread=false --httpproxy.enabled=false --socksproxy.enabled=false --http.enabled=false --i2cp.enabled=false --bob.enabled=false --ntcp2.published=false --ssu2.published=false --port="$tcp_port" --ntcp2.port="$tcp_port" --ssu2.port="$ssu_port" --notransit --loglevel=debug --reseed.file="$datadir/no-reseed.su3" > "$HOME/i2pd-$name.log" 2>&1 &
  pid=$!
  echo "$pid" > "$RUNNER_TMP/i2pd-$name.pid"
  # Echte i2pd-PID (nicht die sudo-PID): "sudo -u i2pd i2pd ..." startet
  # sudo als Vorgaenger, darum ist $! nicht der Router-Prozess. Die PID
  # wird jetzt per sudo ermittelt (router_pid) und bis zu 10 s auf den
  # Prozess gewartet — nach dem Start braucht der Router kurz, bis er
  # als Prozess sichtbar ist.
  i2pd_pid=""
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    i2pd_pid="$(router_pid "$datadir")"
    if [ -n "$i2pd_pid" ] && router_alive "$i2pd_pid"; then
      break
    fi
    sleep 1
  done
  if [ -z "$i2pd_pid" ] || ! router_alive "$i2pd_pid"; then
    echo "::error::i2pd-$name laeuft nicht (PID='$i2pd_pid')"
    grep -E "SAM bridge|bind:|Exception|Clients:|critical" "$HOME/i2pd-$name.log" | tail -10 || true
    return 1
  fi
  echo "$i2pd_pid" > "$RUNNER_TMP/i2pd-$name.i2pd.pid"
  # Nachweis, dass UNSER Router den SAM-Port gebunden hat: die SAM-Bridge
  # meldet das im Log. Ohne diesen Beleg lauscht evtl. ein Fremdprozess.
  # Format beachten: i2pd 2.59 schreibt "Starting SAM bridge at
  # 127.0.0.1:[7656|7655]" (TCP|UDP), aeltere Versionen
  # "Starting SAM bridge at 127.0.0.1:7656". Deshalb den Port aus der
  # Zeile lesen statt auf einen exakten String zu pruefen — sonst wird ein
  # gesundes Router als "keine SAM-Bridge" gemeldet und der Fallback
  # startet einen zweiten Router auf denselben Ports.
  sam_bridge_port=""
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    sam_bridge_port="$(grep -oE 'Starting SAM bridge at 127\.0\.0\.1:\[?[0-9]+' "$HOME/i2pd-$name.log" 2>/dev/null | grep -oE '[0-9]+$' | head -n 1 || true)"
    [ -n "$sam_bridge_port" ] && break
    sleep 1
  done
  if [ "$sam_bridge_port" != "$sam_port" ]; then
    echo "::error::i2pd-$name hat keine SAM-Bridge auf $sam_port gestartet (Log meldet: '$sam_bridge_port')"
    grep -E "SAM bridge|bind:|Exception" "$HOME/i2pd-$name.log" | tail -5 || true
    return 1
  fi
  if grep -q "bind: Address already in use" "$HOME/i2pd-$name.log"; then
    echo "::error::i2pd-$name konnte den SAM-Port $sam_port nicht binden (Fremdprozess?)"
    return 1
  fi
  echo "i2pd-$name gestartet (PID $i2pd_pid, SAM $sam_port, UDP $udp_port, NTCP2 $tcp_port)"
  return 0
}

start_routers() {
  if ! id i2pd >/dev/null 2>&1; then
    die "System-User 'i2pd' fehlt — Paket 'i2pd' nicht korrekt installiert"
  fi
  if ! command -v i2pd >/dev/null 2>&1; then
    die "i2pd-Binary fehlt — Paket 'i2pd' nicht korrekt installiert"
  fi
  ROUTER_GROUP="$(id -gn i2pd)"
  for name in a b; do
    if [ "$name" = "a" ]; then
      sam_port=$SAM_PORT_A; udp_port=7655; tcp_port=23101; ssu_port=23102
    else
      sam_port=$SAM_PORT_B; udp_port=7658; tcp_port=23111; ssu_port=23112
    fi
    if boot_router "$name" "$sam_port" "$udp_port" "$tcp_port" "$ssu_port"; then
      continue
    fi
    # Einmaliger Fallback: unbekannte AppArmor-Denials abfangen, ohne den
    # Job zu blockieren — Profil entladen und denselben Router neu starten.
    echo "::warning::i2pd-$name beim ersten Start gestorben — AppArmor-Verdacht:"
    cat "$HOME/i2pd-$name.log" || true
    sudo dmesg 2>/dev/null | grep -i apparmor | tail -20 || true
    # Das AppArmor-Profil nur entladen, wenn der Log dafuer einen Beleg
    # enthaelt — sonst bleibt der Schutz aktiv und die Ursache sichtbar.
    if grep -qi 'apparmor\|Permission denied' "$HOME/i2pd-$name.log"; then
      if command -v apparmor_parser >/dev/null 2>&1; then
        echo "::warning::Fallback: AppArmor-Profil entladen und Start wiederholen"
        sudo apparmor_parser -R /etc/apparmor.d/usr.bin.i2pd || true
      fi
    else
      echo "::warning::Kein AppArmor-Hinweis im Router-Log — Profil bleibt aktiv"
    fi
    if ! boot_router "$name" "$sam_port" "$udp_port" "$tcp_port" "$ssu_port"; then
      echo "::error::i2pd-$name ist beim Start gestorben (Flag-Fehler? Rechte? AppArmor?)"
      cat "$HOME/i2pd-$name.log" || true
      exit 1
    fi
  done
}

stop_routers() {
  # -x vergleicht den Prozessnamen statt der Kommandozeile: sonst wuerde das
  # Muster auch den sudo-Prozess treffen, der pkill selbst aufruft.
  sudo pkill -x i2pd || true
  sleep 2
}

# Beendet jeden i2pd, der nicht von uns gestartet wurde. "apt-get install
# i2pd" kann einen Distro-Dienst starten, der den SAM-Port 7656 belegt —
# dann bindet unser Router-A den Port nicht und der Client spricht mit dem
# Fremdprozess (siehe Kopfkommentar Punkt 5).
stop_foreign_i2pd() {
  sudo systemctl stop i2pd 2>/dev/null || true
  sudo systemctl disable i2pd 2>/dev/null || true
  sudo service i2pd stop 2>/dev/null || true
  sudo pkill -x i2pd 2>/dev/null || true
  sleep 1
  if pgrep -x i2pd >/dev/null 2>&1; then
    echo "::error::Ein fremder i2pd-Prozess laeuft noch — er wuerde den SAM-Port belegen"
    ps -o pid=,args= -C i2pd || true
    exit 1
  fi
  echo "Kein fremder i2pd-Prozess aktiv (Distro-Dienst gestoppt)"
}

# Wartet, bis beide SAM-Ports lauschen (echter Verbindungsversuch, kein
# blinder Sleep — ein offener Port beweist nichts, ein akzeptierter schon).
sam_listening() {
  port="$1"
  (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null
}

# Prueft, dass der SAM-Port von unserem Router-Prozess gehalten wird.
# "ss -ltnp" nennt die PID des Sockets — nur so ist belegt, dass die
# Antworten im CI von unseren Routern kommen und nicht von einem
# Fremdprozess auf demselben Port.
port_owned_by() {
  port="$1"; pid="$2"
  [ -n "$pid" ] || return 1
  sudo ss -ltnp 2>/dev/null | grep -E "127\.0\.0\.1:$port[[:space:]]" | grep -q "pid=$pid,"
}

wait_for_sam() {
  deadline=$((SECONDS + SAM_WAIT_SECS))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if sam_listening "$SAM_PORT_A" && sam_listening "$SAM_PORT_B"; then
      pid_a="$(cat "$RUNNER_TMP/i2pd-a.i2pd.pid" 2>/dev/null || true)"
      pid_b="$(cat "$RUNNER_TMP/i2pd-b.i2pd.pid" 2>/dev/null || true)"
      if port_owned_by "$SAM_PORT_A" "$pid_a" && port_owned_by "$SAM_PORT_B" "$pid_b"; then
        echo "SAM-Ports $SAM_PORT_A/$SAM_PORT_B erreichbar — gehalten von unseren Routern (PID $pid_a/$pid_b)"
        return 0
      fi
      echo "::warning::SAM-Port noch nicht von unseren Router-PIDs gehalten (a=$pid_a b=$pid_b)"
    fi
    sleep 2
  done
  echo "::warning::SAM-Ports $SAM_PORT_A/$SAM_PORT_B nach $SAM_WAIT_SECS s nicht erreichbar"
  return 1
}

case "${1:-}" in
  boot)
    install_apparmor_override
    stop_foreign_i2pd
    start_routers
    if ! wait_for_sam; then
      echo "::warning::SAM-Port nicht rechtzeitig offen — beide Router neu starten"
      stop_routers
      start_routers
      wait_for_sam || die "SAM-Ports $SAM_PORT_A/$SAM_PORT_B nicht erreichbar"
    fi
    ;;
  restart)
    stop_foreign_i2pd
    stop_routers
    start_routers
    wait_for_sam || die "SAM-Ports $SAM_PORT_A/$SAM_PORT_B nach Neustart nicht erreichbar"
    ;;
  wait)
    wait_for_sam || die "SAM-Ports $SAM_PORT_A/$SAM_PORT_B nicht erreichbar"
    ;;
  *)
    echo "Usage: $0 {boot|restart|wait}" >&2
    exit 2
    ;;
esac
