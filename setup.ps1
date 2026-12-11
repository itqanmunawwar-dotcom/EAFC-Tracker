# One-step setup for the gaming PC. Safe to run again after every `git pull`.
#
#   setup.bat                 install / update, then check this PC
#   setup.bat -SkipTests      install / update only
#   setup.bat -Startup        also start the tracker automatically when Windows starts
param([switch]$SkipTests, [switch]$Startup)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

function Say($text) { Write-Host "`n== $text" -ForegroundColor Cyan }

# 1. Python 3.10 or newer
Say "Checking Python"
$py = $null
foreach ($cand in @(@("py", "-3"), @("python"))) {
    try {
        $v = & $cand[0] $cand[1..9] -c "import sys; print('%d.%d' % sys.version_info[:2])" 2>$null
        if ($LASTEXITCODE -eq 0 -and $v) {
            $major, $minor = $v.Trim().Split(".")
            if ([int]$major -eq 3 -and [int]$minor -ge 10) { $py = $cand; break }
        }
    } catch { }
}
if (-not $py) {
    Write-Host "Python 3.10+ not found. Install it from https://www.python.org/downloads/ (tick 'Add python.exe to PATH'), then run setup.bat again." -ForegroundColor Red
    exit 1
}
Write-Host "Using Python $v"

# 2. Virtual environment + packages
if (-not (Test-Path ".venv\Scripts\python.exe")) {
    Say "Creating .venv"
    & $py[0] $py[1..9] -m venv .venv
}
Say "Installing packages"
& .venv\Scripts\python -m pip install --upgrade pip --quiet
& .venv\Scripts\python -m pip install -r requirements.txt --quiet
if ($LASTEXITCODE -ne 0) { Write-Host "pip install failed (see above)." -ForegroundColor Red; exit 1 }

# 3. config.yaml (players + Supabase secret key; never committed)
if (-not (Test-Path "config.yaml")) {
    Say "Creating config.yaml"
    Copy-Item config.example.yaml config.yaml
    Write-Host "Fill in the players and the Supabase url + SECRET key, then save." -ForegroundColor Yellow
    Start-Process notepad config.yaml -Wait
} else {
    Write-Host "`nconfig.yaml already exists: kept as is."
}

# 4. Check this PC: config, Windows OCR, screen capture, Supabase connection
if (-not $SkipTests) {
    Say "Checking this PC"
    & .venv\Scripts\python -m tools.check_setup
    if ($LASTEXITCODE -ne 0) { Write-Host "Fix the FAIL lines above, then run setup.bat again." -ForegroundColor Red; exit 1 }
}

# 5. Optional: start with Windows
if ($Startup) {
    $lnk = Join-Path ([Environment]::GetFolderPath("Startup")) "FIFA tracker.lnk"
    $sh = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
    $sh.TargetPath = Join-Path $PSScriptRoot "start.bat"
    $sh.Arguments = "tracker"
    $sh.WorkingDirectory = $PSScriptRoot
    $sh.WindowStyle = 7
    $sh.Save()
    Write-Host "`nThe tracker now starts when Windows starts ($lnk)."
}

Say "Done"
Write-Host "Start the tracker: double-click start.bat (green tray icon = it sees the game)."
Write-Host "In FC 26 use Settings > Display > Borderless windowed."
