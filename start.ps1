param(
    [switch]$BackendOnly,
    [switch]$FrontendOnly,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendPython = Join-Path $RootDir "backend\.venv\Scripts\python.exe"
$FrontendDir = Join-Path $RootDir "frontend"
$LogsDir = Join-Path $RootDir "logs"
$BackendLog = Join-Path $LogsDir "backend.log"
$FrontendLog = Join-Path $LogsDir "frontend.log"

if (-not $FrontendOnly) {
    if (-not (Test-Path $BackendPython)) {
        Write-Host "[PaperPrism] Creating Python virtual environment and installing backend dependencies..." -ForegroundColor Cyan
        python -m venv (Join-Path $RootDir "backend\.venv")
        & $BackendPython -m pip install -r (Join-Path $RootDir "backend\requirements.txt")
    }
}

if (-not $BackendOnly) {
    if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
        Write-Host "[PaperPrism] Installing frontend npm dependencies..." -ForegroundColor Cyan
        Push-Location $FrontendDir
        try {
            npm install
        } finally {
            Pop-Location
        }
    }
}

if ($BackendOnly) {
    Write-Host "[PaperPrism] Starting FastAPI backend on http://127.0.0.1:8000 ..." -ForegroundColor Green
    Push-Location $RootDir
    try {
        & $BackendPython -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload
    } finally {
        Pop-Location
    }
    exit 0
}

if ($FrontendOnly) {
    Write-Host "[PaperPrism] Starting Vite frontend on http://localhost:5173 ..." -ForegroundColor Green
    Push-Location $FrontendDir
    try {
        npm run dev
    } finally {
        Pop-Location
    }
    exit 0
}

function Stop-ProcessTree {
    param([System.Diagnostics.Process]$Proc)
    if ($null -ne $Proc -and -not $Proc.HasExited) {
        try {
            & cmd.exe /c "taskkill /PID $($Proc.Id) /T /F >nul 2>&1"
        } catch {
            try { $Proc.Kill() } catch {}
        }
    }
}

function Test-TcpPortOpen {
    param([string]$TargetHost, [int]$Port, [int]$TimeoutMs = 150)
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect($TargetHost, $Port, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            $client.EndConnect($iar)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Test-HttpReady {
    param([string]$Url)
    try {
        $uri = [System.Uri]$Url
        if (-not (Test-TcpPortOpen -TargetHost $uri.Host -Port $uri.Port -TimeoutMs 150)) {
            return $false
        }
        $req = [System.Net.WebRequest]::Create($Url)
        $req.Timeout = 1000
        $req.Proxy = $null
        $resp = $req.GetResponse()
        try {
            $code = [int]$resp.StatusCode
            return ($code -ge 200 -and $code -lt 500)
        } finally {
            $resp.Close()
        }
    } catch [System.Net.WebException] {
        if ($null -ne $_.Exception.Response) {
            $code = [int]$_.Exception.Response.StatusCode
            $_.Exception.Response.Close()
            return ($code -ge 200 -and $code -lt 500)
        }
        return $false
    } catch {
        return $false
    }
}

New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null
Set-Content -Path $BackendLog -Value "" -Encoding UTF8
Set-Content -Path $FrontendLog -Value "" -Encoding UTF8

$backendProc = $null
$frontendProc = $null

Write-Host ""
Write-Host "  PaperPrism - Starting backend and frontend in single-window mode..." -ForegroundColor Cyan

try {
    $backendCmd = "cd /d `"$RootDir`" && `"$BackendPython`" -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --ws none --reload > `"$BackendLog`" 2>&1"
    $frontendCmd = "cd /d `"$FrontendDir`" && npm run dev -- --port 5173 > `"$FrontendLog`" 2>&1"

    $backendProc = Start-Process -FilePath "cmd.exe" -ArgumentList "/c", $backendCmd -WindowStyle Hidden -PassThru
    $frontendProc = Start-Process -FilePath "cmd.exe" -ArgumentList "/c", $frontendCmd -WindowStyle Hidden -PassThru

    $backendReady = $false
    $frontendReady = $false
    $deadline = (Get-Date).AddSeconds(35)

    while ((Get-Date) -lt $deadline -and (-not $backendReady -or -not $frontendReady)) {
        if ($backendProc.HasExited) {
            Write-Host "[PaperPrism] Backend exited unexpectedly! Recent log:" -ForegroundColor Red
            Get-Content -Path $BackendLog -Tail 25 -ErrorAction SilentlyContinue
            throw "Backend startup failed."
        }
        if ($frontendProc.HasExited) {
            Write-Host "[PaperPrism] Frontend exited unexpectedly! Recent log:" -ForegroundColor Red
            Get-Content -Path $FrontendLog -Tail 25 -ErrorAction SilentlyContinue
            throw "Frontend startup failed."
        }
        if (-not $backendReady) {
            $backendReady = Test-HttpReady "http://127.0.0.1:8000/api/health"
        }
        if (-not $frontendReady) {
            $frontendReady = Test-HttpReady "http://localhost:5173"
        }
        if (-not $backendReady -or -not $frontendReady) {
            Start-Sleep -Milliseconds 150
        }
    }

    if (-not $backendReady -or -not $frontendReady) {
        Write-Host "[PaperPrism] Timed out waiting for services (BackendReady=$backendReady, FrontendReady=$frontendReady)." -ForegroundColor Yellow
        Write-Host "  Check logs: $BackendLog / $FrontendLog" -ForegroundColor Yellow
    }

    Write-Host ""
    Write-Host "  ============================================================" -ForegroundColor DarkCyan
    Write-Host "    PaperPrism Academic Paper Workbench is Running" -ForegroundColor Green
    Write-Host "  ============================================================" -ForegroundColor DarkCyan
    Write-Host "    Frontend  : http://localhost:5173" -ForegroundColor White
    Write-Host "    Backend   : http://127.0.0.1:8000  (Docs: /docs)" -ForegroundColor White
    Write-Host "    Logs      : logs\backend.log | logs\frontend.log" -ForegroundColor Gray
    Write-Host "    Control   : Press Ctrl+C in this window to stop all services" -ForegroundColor Yellow
    Write-Host "  ============================================================" -ForegroundColor DarkCyan
    Write-Host ""

    if (-not $NoBrowser -and $frontendReady) {
        Start-Process "http://localhost:5173"
    }

    while (-not $backendProc.HasExited -and -not $frontendProc.HasExited) {
        Start-Sleep -Milliseconds 600
    }

    if ($backendProc.HasExited) {
        Write-Host "[PaperPrism] Backend stopped unexpectedly. Check $BackendLog" -ForegroundColor Red
    }
    if ($frontendProc.HasExited) {
        Write-Host "[PaperPrism] Frontend stopped unexpectedly. Check $FrontendLog" -ForegroundColor Red
    }
} finally {
    Write-Host ""
    Write-Host "[PaperPrism] Stopping backend and frontend services..." -ForegroundColor Yellow
    Stop-ProcessTree -Proc $frontendProc
    Stop-ProcessTree -Proc $backendProc
    Write-Host "[PaperPrism] All services stopped cleanly." -ForegroundColor Green
}
