# SecuChat Windows Build Script
# Automatically installs missing dependencies and builds the app.
# Usage: .\build.ps1
#
# WICHTIG (Spec 007):
#   Der Installer fasst die Defender-Konfiguration NICHT an — kein Installer
#   darf den Virenschutz des Systems ausschalten. Auch dieses Build-Skript
#   schaltet ihn nicht mehr dauerhaft aus:
#   - Vorher wurde der komplette Repo-Ordner PERMANENT ausgenommen. Das ist
#     weder fuer den Build noetig (nur der Router-Ordner betroffen) noch
#     vertretbar (der ganze Arbeitsordner waere ungeschuetzt).
#   - Jetzt: opt-in per -AllowDefenderExclusion, nur fuer den Router-Ordner
#     und nur fuer die Dauer des Builds (finally-Block raeumt wieder auf).
#   - Begruendung: Defender flaggt die i2pd.exe als PUA (False Positive) und
#     quarantiniert sie waehrend des Entpackens — dann waere das ausgelieferte
#     Paket kaputt. Die Integritaet des Binaries ist ueber die SHA512-Pruefung
#     gegen die upstream SHA512SUMS gesichert (scripts/fetch-i2pd.mjs).
#
# Verwendung:
#   .\build.ps1                          # Normalfall, ohne Defender-Eingriff
#   .\build.ps1 -AllowDefenderExclusion   # falls Defender den Router quarantiniert

param(
    [switch]$All,
    [switch]$AllowDefenderExclusion
)

$ErrorActionPreference = 'Stop'
$SCRIPT_DIR   = $PSScriptRoot
$ELECTRON_DIR = Join-Path $SCRIPT_DIR 'electron'
$APP_DIR      = Join-Path $SCRIPT_DIR 'app'
$ROUTER_DIR   = Join-Path $ELECTRON_DIR 'resources/i2pd'

function Info  { param($msg) Write-Host ('[build] ' + $msg) -ForegroundColor Green }
function Warn  { param($msg) Write-Host ('[build] WARN: ' + $msg) -ForegroundColor Yellow }
function Abort { param($msg) Write-Host ('[build] ERROR: ' + $msg) -ForegroundColor Red; exit 1 }

function Refresh-Path {
    $env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' +
                [System.Environment]::GetEnvironmentVariable('Path','User')
}

# --- Defender-Ausnahme: eng, temporaer, opt-in ---
$defenderExclusionAdded = $false
if ($AllowDefenderExclusion) {
    Info 'Defender-Ausnahme fuer den Router-Ordner (temporaer)...'
    try {
        Add-MpPreference -ExclusionPath $ROUTER_DIR -ErrorAction Stop
        $defenderExclusionAdded = $true
        Info ('Ausnahme aktiv: ' + $ROUTER_DIR)
    } catch {
        Warn 'Ausnahme konnte nicht gesetzt werden (Administrator noetig).'
        Warn 'Falls Defender die i2pd.exe quarantiniert: Windows Security ->
        Warn '  Virus & threat protection -> Manage settings -> Add or remove
        Warn '  exclusions -> Add folder: ' + $ROUTER_DIR
    }
} else {
    Info 'Kein Defender-Eingriff (Standard). Bei Bedarf: -AllowDefenderExclusion'
}

try {

    # --- Node.js ---
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        Info 'Node.js nicht gefunden — Installation via winget...'
        if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
            Abort 'winget fehlt. Node.js LTS von https://nodejs.org installieren.'
        }
        winget install --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements -e
        Refresh-Path
        if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
            Abort 'Node.js-Installation fehlgeschlagen.'
        }
    }
    Info ('Node.js ' + (node --version) + ' bereit.')

    # --- I2P-Router (Spec 007) ---
    Info 'Pruefe I2P-Router... '
    Push-Location $ELECTRON_DIR
    try {
        node scripts/fetch-i2pd.mjs
        if ($LASTEXITCODE -ne 0) {
            Abort 'Router holen fehlgeschlagen (siehe fetch-i2pd-Ausgabe).'
        }
    } finally {
        Pop-Location
    }

    $certsDir = Join-Path $ROUTER_DIR 'certificates'
    if (-not (Test-Path $certsDir)) {
        Abort ('Zertifikate fehlen: ' + $certsDir)
    }
    $certCount = (Get-ChildItem $certsDir -Recurse -Filter '*.crt').Count
    Info ('Zertifikate vorhanden (' + $certCount + ' Dateien).')

    # --- Web-App bauen ---
    Info 'Installiere App-Abhaengigkeiten...'
    Push-Location $APP_DIR
    try {
        npm install --silent
        if ($LASTEXITCODE -ne 0) { Abort 'npm install fehlgeschlagen (app/).' }

        Info 'Baue Web-App...'
        npm run build
        if ($LASTEXITCODE -ne 0) { Abort 'npm run build fehlgeschlagen (app/).' }
    } finally {
        Pop-Location
    }
    Info 'Web-App gebaut -> app\dist\'

    # --- Electron bauen ---
    Info 'Installiere Electron-Abhaengigkeiten...'
    Push-Location $ELECTRON_DIR
    try {
        npm install --silent
        if ($LASTEXITCODE -ne 0) { Abort 'npm install fehlgeschlagen (electron/).' }

        Info 'Kompiliere TypeScript...'
        npm run build
        if ($LASTEXITCODE -ne 0) { Abort 'TypeScript-Kompilierung fehlgeschlagen' }

        Info 'Packe Windows-Installer (NSIS)...'
        & '.\node_modules\.bin\electron-builder.cmd' --win nsis --x64
        if ($LASTEXITCODE -ne 0) { Abort 'electron-builder fehlgeschlagen' }
    } finally {
        Pop-Location
    }

    Write-Host ''
    Info 'Build fertig! Ausgabe:'
    Get-ChildItem (Join-Path $ELECTRON_DIR 'release') -Filter '*.exe' | ForEach-Object {
        Write-Host ('  -> ' + $_.FullName + ' (' + [math]::Round($_.Length/1MB, 1) + ' MB)') -ForegroundColor Cyan
    }
    Write-Host ''
    Info 'Der Installer installiert als Benutzer (kein Admin, kein UAC) und'
    Info 'aendert die Defender-Konfiguration nicht.'
    Write-Host ''

} finally {
    if ($defenderExclusionAdded) {
        try {
            Remove-MpPreference -ExclusionPath $ROUTER_DIR -ErrorAction SilentlyContinue
            Info 'Defender-Ausnahme wieder entfernt.'
        } catch { }
    }
}
