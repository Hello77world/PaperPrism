param(
    [switch]$Portable,
    [switch]$CreateShortcut,
    [switch]$Reinstall,
    [switch]$NoLaunch,
    [string]$PipMirror = ""
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (Test-Path (Join-Path $ScriptDir "desktop_app.py")) {
    $RootDir = $ScriptDir
} else {
    $RootDir = Split-Path -Parent $ScriptDir
}

$DesktopScript = Join-Path $RootDir "desktop_app.py"
$FrontendIndex = Join-Path $RootDir "frontend\dist\index.html"
$RequirementsFile = Join-Path $RootDir "backend\requirements.txt"
$VenvDir = Join-Path $RootDir "backend\.venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$VenvPythonw = Join-Path $VenvDir "Scripts\pythonw.exe"
$InstalledMarker = Join-Path $VenvDir ".paperprism_deps_installed"

function Find-SystemPython {
    $candidates = @(
        @{ Exe = "py"; Args = @("-3") },
        @{ Exe = "python"; Args = @() },
        @{ Exe = "python3"; Args = @() }
    )
    foreach ($c in $candidates) {
        $cmd = Get-Command $c.Exe -ErrorAction SilentlyContinue
        if ($null -eq $cmd) { continue }
        try {
            $ver = & $c.Exe @($c.Args + @("-c", "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')")) 2>$null
            if ($LASTEXITCODE -eq 0 -and $ver) {
                $parts = $ver.Trim().Split(".")
                if ([int]$parts[0] -eq 3 -and [int]$parts[1] -ge 10) {
                    return @{ Exe = $c.Exe; Args = $c.Args; Version = $ver.Trim() }
                }
            }
        } catch {}
    }
    return $null
}

Write-Host ""
Write-Host "  ======================================================" -ForegroundColor DarkCyan
Write-Host "    PaperPrism V1.3 — 一键初始化与桌面端启动脚本" -ForegroundColor Cyan
Write-Host "  ======================================================" -ForegroundColor DarkCyan
Write-Host ""

if (-not (Test-Path $DesktopScript)) {
    throw "未找到 desktop_app.py，请在 PaperPrism 解压目录内运行本脚本。"
}
if (-not (Test-Path $FrontendIndex)) {
    throw "未找到前端生产构建文件 (frontend\dist\index.html)，分发包可能不完整。"
}

# 1. Create virtual environment if missing
if (-not (Test-Path $VenvPython)) {
    $sysPy = Find-SystemPython
    if ($null -eq $sysPy) {
        throw "未检测到 Python 3.10+。请先从 https://www.python.org/downloads/ 安装 Python 3.10 或更高版本（勾选 Add Python to PATH），然后重新运行本脚本。"
    }
    Write-Host "[1/3] 检测到 Python $($sysPy.Version)，正在创建隔离虚拟环境 backend\.venv..." -ForegroundColor Cyan
    & $sysPy.Exe @($sysPy.Args + @("-m", "venv", $VenvDir))
    if ($LASTEXITCODE -ne 0) {
        throw "创建虚拟环境失败。"
    }
} else {
    Write-Host "[1/3] 已检测到虚拟环境 backend\.venv。" -ForegroundColor Green
}

# 2. Install Python dependencies (idempotent)
$needInstall = $Reinstall -or (-not (Test-Path $InstalledMarker))
if (-not $needInstall) {
    & $VenvPython -c "import fastapi, uvicorn, pymupdf, openai, dotenv, webview" 2>$null
    if ($LASTEXITCODE -ne 0) {
        $needInstall = $true
    }
}

if ($needInstall) {
    Write-Host "[2/3] 正在安装 PaperPrism 依赖（首次约需 1-2 分钟）..." -ForegroundColor Cyan
    & $VenvPython -m pip install --upgrade pip
    $pipArgs = @("-m", "pip", "install", "-r", $RequirementsFile)
    if ($PipMirror) {
        $pipArgs += @("-i", $PipMirror)
    }
    & $VenvPython @pipArgs
    if ($LASTEXITCODE -ne 0) {
        throw "依赖安装失败。如网络受限，可附加参数 -PipMirror https://pypi.tuna.tsinghua.edu.cn/simple 重试。"
    }
    Set-Content -Path $InstalledMarker -Value (Get-Date -Format "o") -Encoding UTF8
    Write-Host "[2/3] 依赖安装完成。" -ForegroundColor Green
} else {
    Write-Host "[2/3] 依赖已就绪，跳过重复安装（如需重装请加 -Reinstall）。" -ForegroundColor Green
}

# 3. Optional portable mode flag & desktop shortcut
if ($Portable) {
    $flagPath = Join-Path $RootDir "portable.flag"
    if (-not (Test-Path $flagPath)) {
        New-Item -ItemType File -Path $flagPath -Force | Out-Null
    }
    Write-Host "[PaperPrism] 已启用便携隔离模式：个人数据将保存在 $RootDir\.paperprism_user_data" -ForegroundColor Yellow
}

if ($CreateShortcut) {
    $shortcutScript = Join-Path $RootDir "create_shortcut.ps1"
    if (Test-Path $shortcutScript) {
        & $shortcutScript -Mode Source
    }
}

# 4. Launch PaperPrism Desktop App silently (no console window)
if ($NoLaunch) {
    Write-Host "[3/3] 初始化完成（已指定 -NoLaunch，未自动启动窗口）。" -ForegroundColor Green
    exit 0
}

Write-Host "[3/3] 正在启动 PaperPrism 桌面端（个人数据将隔离保存于用户目录，绝不污染软件目录）..." -ForegroundColor Cyan
if (Test-Path $VenvPythonw) {
    Start-Process -FilePath $VenvPythonw -ArgumentList "`"$DesktopScript`"" -WorkingDirectory $RootDir
} else {
    Start-Process -FilePath $VenvPython -ArgumentList "`"$DesktopScript`"" -WorkingDirectory $RootDir -WindowStyle Hidden
}
Write-Host "[PaperPrism] 启动指令已发送，请稍候桌面窗口打开。" -ForegroundColor Green
