param(
    [switch]$SkipFrontendBuild,
    [switch]$InstallPyInstaller,
    [switch]$SkipSmokeTest,
    [string]$Version = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem

$RootDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$ManifestPath = Join-Path $RootDir "packaging_manifest.json"
if (-not (Test-Path $ManifestPath -PathType Leaf)) {
    throw "缺少共享打包清单: $ManifestPath"
}
$Manifest = Get-Content -Path $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace($Version)) {
    $Version = [string]$Manifest.version
}
$VenvPython = Join-Path $RootDir "backend\.venv\Scripts\python.exe"
$FrontendDir = Join-Path $RootDir "frontend"
$FrontendIndex = Join-Path $RootDir "frontend\dist\index.html"
$IconPath = Join-Path $RootDir "assets\paperprism.ico"
$SpecPath = Join-Path $RootDir "paperprism.spec"
$PrivacyGate = Join-Path $RootDir "scripts\privacy_gate.py"
$BuildDir = Join-Path $RootDir "build"
$DistAppDir = Join-Path $RootDir "dist\PaperPrism"
$StageRoot = Join-Path $BuildDir "release_stage"
$StageDir = Join-Path $StageRoot "PaperPrism"
$ReleaseDir = Join-Path $RootDir "release"
$ZipName = "PaperPrism-v$Version-win64-standalone.zip"
$ZipPath = Join-Path $ReleaseDir $ZipName
$ChecksumsPath = Join-Path $ReleaseDir "SHA256SUMS.txt"

function Update-ReleaseChecksums {
    param([string]$Dir, [string]$OutFile)
    $zips = Get-ChildItem -Path $Dir -Filter "PaperPrism-*.zip" -File | Sort-Object Name
    $lines = @()
    foreach ($z in $zips) {
        $hash = (Get-FileHash -Path $z.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        $lines += "$hash  $($z.Name)"
    }
    Set-Content -Path $OutFile -Value ($lines -join "`n") -Encoding UTF8
}

function Remove-IfExists {
    param([string]$PathToRemove)
    if (Test-Path $PathToRemove) {
        Remove-Item -Path $PathToRemove -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "[PaperPrism] === Standalone Windows Release Builder (v$Version) ===" -ForegroundColor Cyan

if (-not (Test-Path $VenvPython)) {
    throw "未找到后端虚拟环境 Python: $VenvPython。请先初始化 backend\.venv。"
}
if (-not (Test-Path $SpecPath)) {
    throw "未找到 PyInstaller 规格文件: $SpecPath。"
}

# 1. Pre-flight Git privacy check
Write-Host "[1/7] Running pre-flight privacy gate (--mode git)..." -ForegroundColor Cyan
& $VenvPython $PrivacyGate --mode git
if ($LASTEXITCODE -ne 0) {
    throw "仓库隐私门禁未通过，已中止打包。"
}

# 2. Frontend build
if (-not $SkipFrontendBuild) {
    Write-Host "[2/7] Building production frontend (npm run build)..." -ForegroundColor Cyan
    Push-Location $FrontendDir
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) {
            throw "前端构建失败 (exit=$LASTEXITCODE)。"
        }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "[2/7] Skipping frontend build (-SkipFrontendBuild)." -ForegroundColor Yellow
}

if (-not (Test-Path $FrontendIndex)) {
    throw "未找到前端构建产物: $FrontendIndex。请先在 frontend 目录执行 npm run build。"
}

if (-not (Test-Path $IconPath)) {
    Write-Host "[PaperPrism] Generating missing icon assets\paperprism.ico..." -ForegroundColor Yellow
    & $VenvPython (Join-Path $RootDir "backend\scripts\generate_icon.py")
    if ($LASTEXITCODE -ne 0) {
        throw "生成应用图标失败。"
    }
}

# 3. Ensure PyInstaller is available
Write-Host "[3/7] Checking PyInstaller in backend\.venv..." -ForegroundColor Cyan
& $VenvPython -c "import PyInstaller" 2>$null
if ($LASTEXITCODE -ne 0) {
    if ($InstallPyInstaller) {
        Write-Host "[PaperPrism] Installing PyInstaller into backend\.venv..." -ForegroundColor Yellow
        & $VenvPython -m pip install pyinstaller
        if ($LASTEXITCODE -ne 0) {
            throw "PyInstaller 自动安装失败。"
        }
    } else {
        Write-Host "[PaperPrism] 未检测到 PyInstaller。" -ForegroundColor Red
        Write-Host "  请使用以下任一方式后重试：" -ForegroundColor Yellow
        Write-Host "    1) 重新运行并附加 -InstallPyInstaller 参数：" -ForegroundColor White
        Write-Host "       .\scripts\build_release.ps1 -InstallPyInstaller" -ForegroundColor Gray
        Write-Host "    2) 或手动安装：" -ForegroundColor White
        Write-Host "       backend\.venv\Scripts\python.exe -m pip install pyinstaller" -ForegroundColor Gray
        exit 1
    }
}

# 4. Run PyInstaller build
Write-Host "[4/7] Running PyInstaller with paperprism.spec..." -ForegroundColor Cyan
Remove-IfExists $DistAppDir
Remove-IfExists $StageRoot

Push-Location $RootDir
try {
    & $VenvPython -m PyInstaller --clean --noconfirm $SpecPath
    if ($LASTEXITCODE -ne 0) {
        throw "PyInstaller 打包失败 (exit=$LASTEXITCODE)。"
    }
} finally {
    Pop-Location
}

$BuiltExe = Join-Path $DistAppDir "PaperPrism.exe"
if (-not (Test-Path $BuiltExe)) {
    throw "未生成预期可执行文件: $BuiltExe。"
}

# 5. Assemble clean staging folder (zero private files)
Write-Host "[5/7] Staging clean release directory..." -ForegroundColor Cyan
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null
Copy-Item -Path (Join-Path $DistAppDir "*") -Destination $StageDir -Recurse -Force
Copy-Item -Path (Join-Path $RootDir "README.md") -Destination (Join-Path $StageDir "README.md") -Force
Copy-Item -Path (Join-Path $RootDir "create_shortcut.ps1") -Destination (Join-Path $StageDir "create_shortcut.ps1") -Force

# 6. Fail-closed privacy gate + isolated smoke test
Write-Host "[6/7] Running fail-closed privacy gate (--mode release)..." -ForegroundColor Cyan
& $VenvPython $PrivacyGate --mode release $StageDir
if ($LASTEXITCODE -ne 0) {
    Write-Host "[PaperPrism] 隐私门禁失败！立即清理产物并中止。" -ForegroundColor Red
    Remove-IfExists $StageRoot
    Remove-IfExists $DistAppDir
    exit 1
}

if (-not $SkipSmokeTest) {
    Write-Host "[6b/7] Running isolated runtime smoke test (--smoke-test)..." -ForegroundColor Cyan
    & $VenvPython $PrivacyGate --smoke-test (Join-Path $StageDir "PaperPrism.exe")
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[PaperPrism] 隔离冒烟校验失败！立即清理产物并中止。" -ForegroundColor Red
        Remove-IfExists $StageRoot
        Remove-IfExists $DistAppDir
        exit 1
    }
} else {
    Write-Host "[6b/7] Skipping smoke test (-SkipSmokeTest)." -ForegroundColor Yellow
}

# 7. Compress ZIP, re-verify ZIP with privacy gate, generate SHA256SUMS.txt
Write-Host "[7/7] Creating standalone ZIP archive & SHA256SUMS.txt..." -ForegroundColor Cyan
New-Item -ItemType Directory -Path $ReleaseDir -Force | Out-Null
Remove-IfExists $ZipPath
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $StageDir,
    $ZipPath,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $true
)

& $VenvPython $PrivacyGate --mode release $ZipPath
if ($LASTEXITCODE -ne 0) {
    Write-Host "[PaperPrism] ZIP 压缩包隐私复检失败！立即删除产物并中止。" -ForegroundColor Red
    Remove-IfExists $ZipPath
    Remove-IfExists $StageRoot
    exit 1
}

Update-ReleaseChecksums -Dir $ReleaseDir -OutFile $ChecksumsPath
Remove-IfExists $StageRoot

$ZipSizeMB = [Math]::Round((Get-Item $ZipPath).Length / 1MB, 2)
$ZipHash = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()

Write-Host ""
Write-Host "[PaperPrism] Standalone Windows release built & verified successfully!" -ForegroundColor Green
Write-Host "  Archive  : $ZipPath ($ZipSizeMB MB)" -ForegroundColor White
Write-Host "  SHA256   : $ZipHash" -ForegroundColor Gray
Write-Host "  Checksum : $ChecksumsPath" -ForegroundColor Gray
