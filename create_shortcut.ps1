param(
    [ValidateSet("Auto", "Standalone", "Source")]
    [string]$Mode = "Auto"
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$LocalExe = Join-Path $RootDir "PaperPrism.exe"
$DistExe = Join-Path $RootDir "dist\PaperPrism\PaperPrism.exe"
$PythonwPath = Join-Path $RootDir "backend\.venv\Scripts\pythonw.exe"
$DesktopScript = Join-Path $RootDir "desktop_app.py"
$IconPath = Join-Path $RootDir "assets\paperprism.ico"
$DesktopDir = [Environment]::GetFolderPath("Desktop")
$ShortcutPath = Join-Path $DesktopDir "PaperPrism.lnk"

$ResolvedMode = $Mode
$TargetExe = $null

if ($ResolvedMode -eq "Auto") {
    if (Test-Path $LocalExe) {
        $ResolvedMode = "Standalone"
        $TargetExe = $LocalExe
    } elseif (Test-Path $DistExe) {
        $ResolvedMode = "Standalone"
        $TargetExe = $DistExe
    } else {
        $ResolvedMode = "Source"
    }
} elseif ($ResolvedMode -eq "Standalone") {
    if (Test-Path $LocalExe) {
        $TargetExe = $LocalExe
    } elseif (Test-Path $DistExe) {
        $TargetExe = $DistExe
    } else {
        throw "未找到独立可执行文件 PaperPrism.exe（检查了 $LocalExe 与 $DistExe）。请先运行 .\scripts\build_release.ps1。"
    }
}

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.Description = "PaperPrism — 多学科论文精读工作台"
$Shortcut.WindowStyle = 1

if ($ResolvedMode -eq "Standalone") {
    $ExeDir = Split-Path -Parent $TargetExe
    $Shortcut.TargetPath = $TargetExe
    $Shortcut.Arguments = ""
    $Shortcut.WorkingDirectory = $ExeDir
    $BundledIcon = Join-Path $ExeDir "_internal\assets\paperprism.ico"
    if (Test-Path $IconPath) {
        $Shortcut.IconLocation = "$IconPath,0"
    } elseif (Test-Path $BundledIcon) {
        $Shortcut.IconLocation = "$BundledIcon,0"
    } else {
        $Shortcut.IconLocation = "$TargetExe,0"
    }
    $Shortcut.Save()

    Write-Host "[PaperPrism] Desktop shortcut created (Standalone EXE mode):" -ForegroundColor Green
    Write-Host "  Shortcut : $ShortcutPath" -ForegroundColor White
    Write-Host "  Target   : $TargetExe" -ForegroundColor Gray
    Write-Host "  WorkDir  : $ExeDir" -ForegroundColor Gray
} else {
    if (-not (Test-Path $PythonwPath)) {
        throw "未找到虚拟环境 pythonw.exe: $PythonwPath，请先初始化 backend\.venv 或运行 .\scripts\install_and_run.ps1。"
    }
    if (-not (Test-Path $DesktopScript)) {
        throw "未找到桌面启动脚本: $DesktopScript。"
    }
    if (-not (Test-Path $IconPath)) {
        $GenScript = Join-Path $RootDir "backend\scripts\generate_icon.py"
        if (Test-Path $GenScript) {
            Write-Host "[PaperPrism] Icon not found, generating assets\paperprism.ico..." -ForegroundColor Cyan
            $PythonPath = Join-Path $RootDir "backend\.venv\Scripts\python.exe"
            & $PythonPath $GenScript
        }
    }

    $Shortcut.TargetPath = $PythonwPath
    $Shortcut.Arguments = "`"$DesktopScript`""
    $Shortcut.WorkingDirectory = $RootDir
    if (Test-Path $IconPath) {
        $Shortcut.IconLocation = "$IconPath,0"
    }
    $Shortcut.Save()

    Write-Host "[PaperPrism] Desktop shortcut created (Source venv mode):" -ForegroundColor Green
    Write-Host "  Shortcut : $ShortcutPath" -ForegroundColor White
    Write-Host "  Target   : $PythonwPath" -ForegroundColor Gray
    Write-Host "  Args     : `"$DesktopScript`"" -ForegroundColor Gray
    Write-Host "  Icon     : $IconPath" -ForegroundColor Gray
}
