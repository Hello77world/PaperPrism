param(
    [switch]$SkipFrontendBuild,
    [switch]$SkipSmokeTest,
    [switch]$SkipInstaller,
    [switch]$SkipZip,
    [string]$Version = "",
    [string]$PythonVersion = ""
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
if ([string]::IsNullOrWhiteSpace($PythonVersion)) {
    $PythonVersion = [string]$Manifest.python_embeddable_version
}
$VenvPython = Join-Path $RootDir "backend\.venv\Scripts\python.exe"
if (-not (Test-Path $VenvPython)) {
    $VenvPython = "python"
}
$FrontendDir = Join-Path $RootDir "frontend"
$FrontendIndex = Join-Path $RootDir "frontend\dist\index.html"
$IconPath = Join-Path $RootDir "assets\paperprism.ico"
$PrivacyGate = Join-Path $RootDir "scripts\privacy_gate.py"
$IssPath = Join-Path $RootDir "installer\paperprism.iss"
$CacheDir = Join-Path $RootDir "build\cache"
$EmbedZipName = "python-$PythonVersion-embed-amd64.zip"
$EmbedZipPath = Join-Path $CacheDir $EmbedZipName
$EmbedUrl = "https://www.python.org/ftp/python/$PythonVersion/$EmbedZipName"

$DistAppDir = Join-Path $RootDir "dist\PaperPrism"
$StageRoot = Join-Path $RootDir "build\installer_stage"
$StageDir = Join-Path $StageRoot "PaperPrism"
$ReleaseDir = Join-Path $RootDir "release"
$ZipName = "PaperPrism-v$Version-win64-standalone.zip"
$ZipPath = Join-Path $ReleaseDir $ZipName
$SetupExeName = "PaperPrism-v$Version-win64-setup.exe"
$SetupExePath = Join-Path $ReleaseDir $SetupExeName
$ChecksumsPath = Join-Path $ReleaseDir "SHA256SUMS.txt"

# Production-only runtime dependencies read from shared packaging_manifest.json
$RuntimePackages = @($Manifest.runtime_packages)

function Remove-IfExists {
    param([string]$PathToRemove)
    if (Test-Path $PathToRemove) {
        Remove-Item -Path $PathToRemove -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Find-IsccExecutable {
    $cmd = Get-Command iscc -ErrorAction SilentlyContinue
    if ($cmd) {
        return $cmd.Source
    }
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"),
        "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
        "C:\Program Files\Inno Setup 6\ISCC.exe"
    )
    foreach ($p in $candidates) {
        if ($p -and (Test-Path $p -PathType Leaf)) {
            return $p
        }
    }
    return $null
}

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

function Copy-WhitelistedFile {
    param([string]$RelPath, [string]$DestRoot)
    $src = Join-Path $RootDir $RelPath
    if (-not (Test-Path $src -PathType Leaf)) {
        throw "白名单必需文件缺失: $RelPath"
    }
    $dst = Join-Path $DestRoot $RelPath
    $dstParent = Split-Path -Parent $dst
    if (-not (Test-Path $dstParent)) {
        New-Item -ItemType Directory -Path $dstParent -Force | Out-Null
    }
    Copy-Item -Path $src -Destination $dst -Force
}

function Copy-WhitelistedPythonDir {
    param([string]$RelDir, [string]$DestRoot)
    $srcDir = Join-Path $RootDir $RelDir
    if (-not (Test-Path $srcDir -PathType Container)) {
        return
    }
    $pyFiles = Get-ChildItem -Path $srcDir -Filter "*.py" -File -Recurse | Where-Object {
        $_.FullName -notmatch "[\\/]__pycache__[\\/]" -and
        $_.FullName -notmatch "[\\/]\.venv[\\/]" -and
        $_.FullName -notmatch "[\\/]venv[\\/]" -and
        $_.FullName -notmatch "[\\/]backend[\\/]tests[\\/]" -and
        $_.FullName -notmatch "[\\/]backend[\\/]data[\\/]"
    }
    foreach ($file in $pyFiles) {
        $rel = $file.FullName.Substring($RootDir.Length).TrimStart("\", "/")
        Copy-WhitelistedFile -RelPath $rel -DestRoot $DestRoot
    }
}

Write-Host "[PaperPrism] === Signed Embeddable Python + Windows Installer Builder (v$Version) ===" -ForegroundColor Cyan

# 1. Pre-flight Git privacy check
Write-Host "[1/8] Running pre-flight privacy gate (--mode git)..." -ForegroundColor Cyan
& $VenvPython $PrivacyGate --mode git
if ($LASTEXITCODE -ne 0) {
    throw "仓库隐私门禁未通过，已中止构建。"
}

# 2. Frontend build
if (-not $SkipFrontendBuild) {
    Write-Host "[2/8] Building production frontend (npm run build)..." -ForegroundColor Cyan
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
    Write-Host "[2/8] Skipping frontend build (-SkipFrontendBuild)." -ForegroundColor Yellow
}

if (-not (Test-Path $FrontendIndex)) {
    throw "未找到前端构建产物: $FrontendIndex。请先在 frontend 目录执行 npm run build。"
}

if (-not (Test-Path $IconPath)) {
    throw "未找到应用图标: $IconPath。"
}

# 3. Download & verify official PSF-signed Python Embeddable Package
Write-Host "[3/8] Preparing official PSF-signed Python $PythonVersion Embeddable runtime..." -ForegroundColor Cyan
New-Item -ItemType Directory -Path $CacheDir -Force | Out-Null
if (-not (Test-Path $EmbedZipPath)) {
    Write-Host "  Downloading $EmbedUrl ..." -ForegroundColor Gray
    Invoke-WebRequest -Uri $EmbedUrl -OutFile $EmbedZipPath
}

Remove-IfExists $StageRoot
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null
$RuntimeDir = Join-Path $StageDir "runtime"
New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
[System.IO.Compression.ZipFile]::ExtractToDirectory($EmbedZipPath, $RuntimeDir)

# Verify PSF Authenticode signatures on pythonw.exe and python313.dll
$PyMajorMinor = ($PythonVersion.Split(".")[0..1] -join "")
$PythonwExe = Join-Path $RuntimeDir "pythonw.exe"
$PythonDll = Join-Path $RuntimeDir "python$PyMajorMinor.dll"
foreach ($signedBin in @($PythonwExe, $PythonDll)) {
    $sig = Get-AuthenticodeSignature -FilePath $signedBin
    if ($sig.Status -ne "Valid") {
        throw "官方嵌入式 Python 签名校验失败: $signedBin (Status=$($sig.Status))"
    }
    Write-Host "  Verified signature: $(Split-Path -Leaf $signedBin) -> $($sig.SignerCertificate.Subject)" -ForegroundColor Green
}

# Configure ._pth so Embeddable Python loads stdlib zip, runtime dir, app root (..), and Lib\site-packages
$PthFile = Join-Path $RuntimeDir "python$PyMajorMinor._pth"
$PthContent = @(
    "python$PyMajorMinor.zip",
    ".",
    "..",
    "Lib\site-packages",
    "import site"
) -join "`r`n"
Set-Content -Path $PthFile -Value $PthContent -Encoding ASCII

# 4. Install pure production dependencies into runtime\Lib\site-packages
# Pass --no-warn-conflicts so dev-only packages in backend\.venv (e.g. pymupdf4llm / pymupdf-layout)
# never trigger spurious red conflict warnings when installing into the isolated --target directory.
Write-Host "[4/8] Installing production Python dependencies into runtime\Lib\site-packages..." -ForegroundColor Cyan
$SitePackagesDir = Join-Path $RuntimeDir "Lib\site-packages"
New-Item -ItemType Directory -Path $SitePackagesDir -Force | Out-Null
& $VenvPython -m pip install `
    --no-compile `
    --prefer-binary `
    --upgrade `
    --no-warn-conflicts `
    --disable-pip-version-check `
    --target $SitePackagesDir `
    @RuntimePackages
if ($LASTEXITCODE -ne 0) {
    throw "安装独立运行时 Python 依赖失败 (exit=$LASTEXITCODE)。"
}

# Remove any accidental bytecode caches or CLI bin wrappers inside site-packages
Get-ChildItem -Path $RuntimeDir -Directory -Recurse -Filter "__pycache__" -ErrorAction SilentlyContinue |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem -Path $RuntimeDir -File -Recurse -Include "*.pyc", "*.pyo" -ErrorAction SilentlyContinue |
    Remove-Item -Force -ErrorAction SilentlyContinue
Remove-IfExists (Join-Path $SitePackagesDir "bin")

# 5. Copy strictly whitelisted application code, frontend/dist, and static assets (from packaging_manifest.json)
Write-Host "[5/8] Assembling clean PaperPrism application directory..." -ForegroundColor Cyan
Copy-WhitelistedPythonDir -RelDir "backend" -DestRoot $StageDir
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
foreach ($rootFile in @($Manifest.installer_root_files)) {
    Copy-WhitelistedFile -RelPath (([string]$rootFile).Replace("/", "\")) -DestRoot $StageDir
}

$DstFrontendDist = Join-Path $StageDir "frontend\dist"
New-Item -ItemType Directory -Path $DstFrontendDist -Force | Out-Null
Copy-Item -Path (Join-Path $RootDir "frontend\dist\*") -Destination $DstFrontendDist -Recurse -Force

# Write standalone.flag so runtime_paths.py enforces strict user-data isolation (never reads install-dir .env)
Set-Content -Path (Join-Path $StageDir "standalone.flag") -Value "PaperPrism standalone embeddable runtime v$Version" -Encoding ASCII

# Sync staged clean folder to dist\PaperPrism
Remove-IfExists $DistAppDir
New-Item -ItemType Directory -Path $DistAppDir -Force | Out-Null
Copy-Item -Path (Join-Path $StageDir "*") -Destination $DistAppDir -Recurse -Force

# 6. Fail-closed privacy gate + isolated runtime smoke test
Write-Host "[6/8] Running fail-closed privacy gate (--mode release)..." -ForegroundColor Cyan
& $VenvPython $PrivacyGate --mode release $DistAppDir
if ($LASTEXITCODE -ne 0) {
    Write-Host "[PaperPrism] 隐私门禁失败！立即清理产物并中止。" -ForegroundColor Red
    Remove-IfExists $StageRoot
    Remove-IfExists $DistAppDir
    exit 1
}

if (-not $SkipSmokeTest) {
    Write-Host "[6b/8] Running isolated runtime smoke test (--smoke-test)..." -ForegroundColor Cyan
    & $VenvPython $PrivacyGate --smoke-test $DistAppDir
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[PaperPrism] 隔离冒烟校验失败！立即清理产物并中止。" -ForegroundColor Red
        Remove-IfExists $StageRoot
        Remove-IfExists $DistAppDir
        exit 1
    }
} else {
    Write-Host "[6b/8] Skipping smoke test (-SkipSmokeTest)." -ForegroundColor Yellow
}

# 7. Compile Windows Setup Installer via Inno Setup 6
New-Item -ItemType Directory -Path $ReleaseDir -Force | Out-Null
if (-not $SkipInstaller) {
    Write-Host "[7/8] Compiling Windows Setup Installer via Inno Setup 6..." -ForegroundColor Cyan
    $Iscc = Find-IsccExecutable
    if (-not $Iscc) {
        throw "未找到 Inno Setup 6 (ISCC.exe)。请先安装：winget install JRSoftware.InnoSetup"
    }
    Remove-IfExists $SetupExePath
    & $Iscc `
        "/DAppVersion=$Version" `
        "/DSourceDir=$DistAppDir" `
        "/DOutputDir=$ReleaseDir" `
        "/DIconFile=$IconPath" `
        $IssPath
    if ($LASTEXITCODE -ne 0) {
        throw "Inno Setup 编译失败 (exit=$LASTEXITCODE)。"
    }
    if (-not (Test-Path $SetupExePath)) {
        throw "未生成预期安装程序: $SetupExePath。"
    }
} else {
    Write-Host "[7/8] Skipping Inno Setup installer (-SkipInstaller)." -ForegroundColor Yellow
}

# 8. Optional Portable Standalone ZIP + SHA256SUMS.txt
if (-not $SkipZip) {
    Write-Host "[8/8] Creating portable standalone ZIP & updating SHA256SUMS.txt..." -ForegroundColor Cyan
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
} else {
    Write-Host "[8/8] Skipping portable ZIP (-SkipZip)." -ForegroundColor Yellow
}

Update-ReleaseChecksums -Dir $ReleaseDir -OutFile $ChecksumsPath
Remove-IfExists $StageRoot

Write-Host ""
Write-Host "[PaperPrism] Signed Embeddable Runtime & Windows Installer built successfully!" -ForegroundColor Green
Write-Host "  Runtime Dir : $DistAppDir" -ForegroundColor White
if (-not $SkipInstaller -and (Test-Path $SetupExePath)) {
    $SetupSizeMB = [Math]::Round((Get-Item $SetupExePath).Length / 1MB, 2)
    $SetupHash = (Get-FileHash -Path $SetupExePath -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-Host "  Installer   : $SetupExePath ($SetupSizeMB MB)" -ForegroundColor White
    Write-Host "  Setup SHA256: $SetupHash" -ForegroundColor Gray
}
if (-not $SkipZip -and (Test-Path $ZipPath)) {
    $ZipSizeMB = [Math]::Round((Get-Item $ZipPath).Length / 1MB, 2)
    Write-Host "  Portable ZIP: $ZipPath ($ZipSizeMB MB)" -ForegroundColor White
}
Write-Host "  Checksums   : $ChecksumsPath" -ForegroundColor Gray
