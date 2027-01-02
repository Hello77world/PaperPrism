param(
    [switch]$SkipFrontendBuild,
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
if (-not (Test-Path $VenvPython)) {
    $VenvPython = "python"
}
$FrontendDir = Join-Path $RootDir "frontend"
$FrontendIndex = Join-Path $RootDir "frontend\dist\index.html"
$PrivacyGate = Join-Path $RootDir "scripts\privacy_gate.py"
$BuildDir = Join-Path $RootDir "build"
$StageRoot = Join-Path $BuildDir "portable_source_stage"
$BundleFolderName = "PaperPrism-v$Version-source"
$StageDir = Join-Path $StageRoot $BundleFolderName
$ReleaseDir = Join-Path $RootDir "release"
$ZipName = "PaperPrism-v$Version-source-bundle.zip"
$ZipPath = Join-Path $ReleaseDir $ZipName
$ChecksumsPath = Join-Path $ReleaseDir "SHA256SUMS.txt"

function Update-ReleaseChecksums {
    param([string]$Dir, [string]$OutFile)
    $artifacts = Get-ChildItem -Path $Dir -File | Where-Object {
        $_.Name -like "PaperPrism-*.zip" -or $_.Name -like "PaperPrism-*.exe"
    } | Sort-Object Name
    $lines = @()
    foreach ($a in $artifacts) {
        $hash = (Get-FileHash -Path $a.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        $lines += "$hash  $($a.Name)"
    }
    Set-Content -Path $OutFile -Value ($lines -join "`n") -Encoding UTF8
}

function Remove-IfExists {
    param([string]$PathToRemove)
    if (Test-Path $PathToRemove) {
        Remove-Item -Path $PathToRemove -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Copy-WhitelistedFile {
    param([string]$RelPath)
    $src = Join-Path $RootDir $RelPath
    if (-not (Test-Path $src -PathType Leaf)) {
        throw "白名单必需文件缺失: $RelPath"
    }
    $dst = Join-Path $StageDir $RelPath
    $dstParent = Split-Path -Parent $dst
    if (-not (Test-Path $dstParent)) {
        New-Item -ItemType Directory -Path $dstParent -Force | Out-Null
    }
    Copy-Item -Path $src -Destination $dst -Force
}

function Copy-WhitelistedPythonDir {
    param([string]$RelDir)
    $srcDir = Join-Path $RootDir $RelDir
    if (-not (Test-Path $srcDir -PathType Container)) {
        return
    }
    $pyFiles = Get-ChildItem -Path $srcDir -Filter "*.py" -File -Recurse | Where-Object {
        $_.FullName -notmatch "[\\/]__pycache__[\\/]"
    }
    foreach ($file in $pyFiles) {
        $rel = $file.FullName.Substring($RootDir.Length).TrimStart("\", "/")
        Copy-WhitelistedFile -RelPath $rel
    }
}

Write-Host "[PaperPrism] === Clean Portable Source Bundle Builder (v$Version) ===" -ForegroundColor Cyan

# 1. Frontend build
if (-not $SkipFrontendBuild) {
    Write-Host "[1/5] Building production frontend (npm run build)..." -ForegroundColor Cyan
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
    Write-Host "[1/5] Skipping frontend build (-SkipFrontendBuild)." -ForegroundColor Yellow
}

if (-not (Test-Path $FrontendIndex)) {
    throw "未找到前端生产构建产物: $FrontendIndex。请先在 frontend 目录执行 npm run build。"
}

# 2. Strict whitelist copy into staging folder
Write-Host "[2/5] Copying strictly whitelisted clean source + frontend/dist + assets..." -ForegroundColor Cyan
Remove-IfExists $StageRoot
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null

# Root files (from shared packaging_manifest.json)
foreach ($rootFile in @($Manifest.portable_source_root_files)) {
    Copy-WhitelistedFile -RelPath (([string]$rootFile).Replace("/", "\"))
}

# Backend root files (NEVER .env, .venv, data, tests)
foreach ($backendFile in @($Manifest.backend_root_files)) {
    Copy-WhitelistedFile -RelPath (([string]$backendFile).Replace("/", "\"))
}

# Backend source packages (strictly *.py, excluding __pycache__)
foreach ($pkgDir in @($Manifest.backend_packages)) {
    Copy-WhitelistedPythonDir -RelDir (([string]$pkgDir).Replace("/", "\"))
}

# Static data directories (e.g. demo paper JSON payloads)
foreach ($staticDir in @($Manifest.static_data_dirs)) {
    $srcRel = ([string]$staticDir.src).Replace("/", "\")
    $dstRel = ([string]$staticDir.dest).Replace("/", "\")
    $globPat = if ($staticDir.glob) { [string]$staticDir.glob } else { "*" }
    $minFiles = if ($staticDir.required_min_files) { [int]$staticDir.required_min_files } else { 1 }
    $srcFull = Join-Path $RootDir $srcRel
    $matched = if (Test-Path $srcFull -PathType Container) { @(Get-ChildItem -Path $srcFull -Filter $globPat -File) } else { @() }
    if ($matched.Count -lt $minFiles) {
        throw "缺少必需静态数据文件: $srcFull (pattern=$globPat, found=$($matched.Count), required>=$minFiles)"
    }
    $dstFull = Join-Path $StageDir $dstRel
    New-Item -ItemType Directory -Path $dstFull -Force | Out-Null
    Copy-Item -Path (Join-Path $srcFull $globPat) -Destination $dstFull -Force
}

# Scripts for recipient setup & privacy verification
foreach ($scriptFile in @($Manifest.portable_source_scripts)) {
    Copy-WhitelistedFile -RelPath (([string]$scriptFile).Replace("/", "\"))
}

# Assets (icon)
$AssetsSrc = Join-Path $RootDir "assets"
$AssetsDst = Join-Path $StageDir "assets"
New-Item -ItemType Directory -Path $AssetsDst -Force | Out-Null
Get-ChildItem -Path $AssetsSrc -File | Where-Object { $_.Extension -in @(".ico", ".png", ".svg") } | ForEach-Object {
    Copy-Item -Path $_.FullName -Destination (Join-Path $AssetsDst $_.Name) -Force
}

# Built frontend/dist (zero node_modules, zero .vite cache)
$DistSrc = Join-Path $RootDir "frontend\dist"
$DistDst = Join-Path $StageDir "frontend\dist"
New-Item -ItemType Directory -Path $DistDst -Force | Out-Null
Copy-Item -Path (Join-Path $DistSrc "*") -Destination $DistDst -Recurse -Force

# 3. Fail-closed privacy gate on staging directory
Write-Host "[3/5] Running fail-closed privacy gate (--mode release)..." -ForegroundColor Cyan
& $VenvPython $PrivacyGate --mode release $StageDir
if ($LASTEXITCODE -ne 0) {
    Write-Host "[PaperPrism] 隐私门禁失败！立即删除临时产物并中止。" -ForegroundColor Red
    Remove-IfExists $StageRoot
    exit 1
}

# 4. Isolated smoke test on staged source bundle
if (-not $SkipSmokeTest) {
    Write-Host "[4/5] Running isolated startup smoke test (--smoke-test)..." -ForegroundColor Cyan
    & $VenvPython $PrivacyGate --smoke-test $StageDir
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[PaperPrism] 隔离冒烟校验失败！立即删除临时产物并中止。" -ForegroundColor Red
        Remove-IfExists $StageRoot
        exit 1
    }
} else {
    Write-Host "[4/5] Skipping smoke test (-SkipSmokeTest)." -ForegroundColor Yellow
}

# 5. Compress ZIP, re-verify ZIP with privacy gate, update SHA256SUMS.txt
Write-Host "[5/5] Creating source bundle ZIP archive & SHA256SUMS.txt..." -ForegroundColor Cyan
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
Write-Host "[PaperPrism] Clean source bundle built & verified successfully!" -ForegroundColor Green
Write-Host "  Archive  : $ZipPath ($ZipSizeMB MB)" -ForegroundColor White
Write-Host "  SHA256   : $ZipHash" -ForegroundColor Gray
Write-Host "  Checksum : $ChecksumsPath" -ForegroundColor Gray
