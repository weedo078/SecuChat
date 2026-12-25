# ============================================================================
# Java I2P Setup Script fuer Windows (Fallback zum mitgelieferten Router)
#
# WICHTIG (Spec 007):
#   SecuChat liefert seit Spec 007 auf Windows einen eigenen i2pd-Router im
#   Paket mit und startet ihn automatisch. Dieses Skript ist nur noetig, wenn
#   du stattdessen Java I2P (den offiziellen Java-Router) verwenden willst.
#
# Java I2P hat die SAM-Bridge NICHT ab Werk aktiviert (anders als i2pd).
#   Nach der Installation muss SAM ueber die Router-Konsole aktiviert werden:
#     Browser -> http://127.0.0.1:7070/configclients -> 'Run all clients'
#   oder in der Datei clients.config:
#     samClient.0.startup=true
#   Erst danach kann SecuChat sich ueber SAM (127.0.0.1:7656) verbinden.
#
# Nach erfolgreicher Installation:
#   1. Router starten: 'i2prouter-nowrapper.bat' im Installationsordner
#   2. SAM aktivieren (siehe oben)
#   3. SecuChat Desktop starten (verbindet via SAM auf 127.0.0.1:7656)
#
# Verwendung:
#   pwsh -File setup-i2p.ps1
#   pwsh -File setup-i2p.ps1 -Uninstall
#
# Hinweise:
#   - Der NSIS-Installer unterstuetzt keinen Silent-Uninstall. -Uninstall
#     gibt nur einen Hinweis aus, wie der Nutzer manuell deinstalliert.
#   - PowerShell 5.1+ (Windows PowerShell) und PowerShell 7+ unterstuetzt.
# ============================================================================

param(
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

# ============================================================================
# KONFIGURATION
# ============================================================================

$I2P_VERSION = '2.14.1'
$INSTALLER_URL = 'https://files.i2p.net/{0}/i2pinstall_{0}_windows.exe' -f $I2P_VERSION
$INSTALLER_PATH = Join-Path $env:TEMP ('i2pinstall_{0}_windows.exe' -f $I2P_VERSION)
$SAM_HOST = '127.0.0.1'
$SAM_PORT = 7656
$SAM_PROBE_TIMEOUT_MS = 3000

# ============================================================================
# HILFSFUNKTIONEN
# ============================================================================

function Write-Info($Message) {
    Write-Host ('[setup-i2p] ' + $Message)
}

function Write-Warn($Message) {
    Write-Host ('[setup-i2p] WARNUNG: ' + $Message) -ForegroundColor Yellow
}

# ============================================================================
# UNINSTALL
# ============================================================================

if ($Uninstall) {
    Write-Info 'Entferne Java I2P...'
    $i2pDir = 'C:\Program Files\i2p'
    if (Test-Path $i2pDir) {
        Write-Info 'Manuelle Deinstallation erforderlich.'
        Write-Info ('Installationspfad: ' + $i2pDir)
        Write-Info 'Oeffne: Systemsteuerung -> Programme -> i2p deinstallieren.'
    } else {
        Write-Info ('Java I2P scheint nicht installiert zu sein (' + $i2pDir + ' fehlt).')
        Write-Info 'Manuelle Pruefung empfohlen: Systemsteuerung -> Programme.'
    }
    exit 0
}

# ============================================================================
# INSTALLER-DOWNLOAD
# ============================================================================

if (Test-Path $INSTALLER_PATH) {
    Write-Info ('Installer bereits im Cache: ' + $INSTALLER_PATH)
} else {
    Write-Info ('Lade Installer herunter: ' + $INSTALLER_URL)
    try {
        Invoke-WebRequest -Uri $INSTALLER_URL -OutFile $INSTALLER_PATH -UseBasicParsing
    } catch {
        Write-Warn ('Download fehlgeschlagen: ' + $_)
        Write-Warn ('Manuelle Installation: ' + $INSTALLER_URL)
        exit 1
    }
    Write-Info 'Download abgeschlossen.'
}

# ============================================================================
# INSTALLER-AUSFUEHRUNG (silent)
# ============================================================================

Write-Info 'Starte Installer (silent /S)...'
$proc = Start-Process -FilePath $INSTALLER_PATH -ArgumentList '/S' -PassThru -Wait
if ($proc.ExitCode -ne 0) {
    Write-Warn ('Installer fehlgeschlagen (Exit-Code {0}).' -f $proc.ExitCode)
    Write-Warn ('Manuelle Installation: ' + $INSTALLER_URL)
    exit 1
}
Write-Info 'Installer abgeschlossen.'

# ============================================================================
# SAM-PORT-PRUEFUNG (127.0.0.1:7656)
# ============================================================================

Write-Info ('Pruefe SAM-Port {0}:{1}...' -f $SAM_HOST, $SAM_PORT)
$tcpClient = New-Object System.Net.Sockets.TcpClient
try {
    $connectTask = $tcpClient.ConnectAsync($SAM_HOST, $SAM_PORT)
    if ($connectTask.Wait($SAM_PROBE_TIMEOUT_MS) -and $tcpClient.Connected) {
        Write-Info ('OK: SAM auf {0}:{1} erreichbar.' -f $SAM_HOST, $SAM_PORT)
        $tcpClient.Close()
    } else {
        Write-Warn 'SAM noch nicht erreichbar (Router startet noch oder SAM ist deaktiviert).'
        Write-Warn 'SAM aktivieren: Browser -> http://127.0.0.1:7070/configclients -> Run all clients'
    }
} catch {
    Write-Warn 'SAM noch nicht erreichbar (Router startet noch oder SAM ist deaktiviert).'
    Write-Warn 'SAM aktivieren: Browser -> http://127.0.0.1:7070/configclients -> Run all clients'
} finally {
    if ($tcpClient.Connected) {
        $tcpClient.Close()
    }
    $tcpClient.Dispose()
}

# ============================================================================
# ABSCHLUSS
# ============================================================================

Write-Info 'Fertig. Starte SecuChat Desktop.'
