param(
    [ValidateSet("Auto", "Standalone", "Source")]
    [string]$Mode = "Auto"
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$LocalEmbedPythonw = Join-Path $RootDir "runtime\pythonw.exe"
$LocalDesktopScript = Join-Path $RootDir "desktop_app.py"
$DistDir = Join-Path $RootDir "dist\PaperPrism"
$DistEmbedPythonw = Join-Path $DistDir "runtime\pythonw.exe"
$DistDesktopScript = Join-Path $DistDir "desktop_app.py"
$LocalExe = Join-Path $RootDir "PaperPrism.exe"
$DistExe = Join-Path $DistDir "PaperPrism.exe"
$VenvPythonwPath = Join-Path $RootDir "backend\.venv\Scripts\pythonw.exe"
$IconPath = Join-Path $RootDir "assets\paperprism.ico"
$DesktopDir = [Environment]::GetFolderPath("Desktop")
$ShortcutPath = Join-Path $DesktopDir "PaperPrism.lnk"

$ResolvedMode = $Mode
$LaunchKind = $null   # "Embeddable" | "PyInstallerExe" | "SourceVenv"
$TargetExe = $null
$TargetScript = $null
$TargetWorkDir = $null

if ($ResolvedMode -eq "Auto") {
    if ((Test-Path $LocalEmbedPythonw) -and (Test-Path $LocalDesktopScript)) {
        $LaunchKind = "Embeddable"
        $TargetExe = $LocalEmbedPythonw
        $TargetScript = $LocalDesktopScript
        $TargetWorkDir = $RootDir
    } elseif ((Test-Path $DistEmbedPythonw) -and (Test-Path $DistDesktopScript)) {
        $LaunchKind = "Embeddable"
        $TargetExe = $DistEmbedPythonw
        $TargetScript = $DistDesktopScript
        $TargetWorkDir = $DistDir
    } elseif (Test-Path $LocalExe) {
        $LaunchKind = "PyInstallerExe"
        $TargetExe = $LocalExe
        $TargetWorkDir = $RootDir
    } elseif (Test-Path $DistExe) {
        $LaunchKind = "PyInstallerExe"
        $TargetExe = $DistExe
        $TargetWorkDir = $DistDir
    } else {
        $LaunchKind = "SourceVenv"
        $TargetExe = $VenvPythonwPath
        $TargetScript = $LocalDesktopScript
        $TargetWorkDir = $RootDir
    }
} elseif ($ResolvedMode -eq "Standalone") {
    if ((Test-Path $LocalEmbedPythonw) -and (Test-Path $LocalDesktopScript)) {
        $LaunchKind = "Embeddable"
        $TargetExe = $LocalEmbedPythonw
        $TargetScript = $LocalDesktopScript
        $TargetWorkDir = $RootDir
    } elseif ((Test-Path $DistEmbedPythonw) -and (Test-Path $DistDesktopScript)) {
        $LaunchKind = "Embeddable"
        $TargetExe = $DistEmbedPythonw
        $TargetScript = $DistDesktopScript
        $TargetWorkDir = $DistDir
    } elseif (Test-Path $LocalExe) {
        $LaunchKind = "PyInstallerExe"
        $TargetExe = $LocalExe
        $TargetWorkDir = $RootDir
    } elseif (Test-Path $DistExe) {
        $LaunchKind = "PyInstallerExe"
        $TargetExe = $DistExe
        $TargetWorkDir = $DistDir
    } else {
        throw "未找到独立运行时（runtime\pythonw.exe 或 PaperPrism.exe）。请先运行 .\scripts\build_installer.ps1。"
    }
} else {
    $LaunchKind = "SourceVenv"
    $TargetExe = $VenvPythonwPath
    $TargetScript = $LocalDesktopScript
    $TargetWorkDir = $RootDir
}

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.Description = "PaperPrism — 多学科论文精读工作台"
$Shortcut.WindowStyle = 1

if ($LaunchKind -eq "Embeddable") {
    $Shortcut.TargetPath = $TargetExe
    $Shortcut.Arguments = "-B `"$TargetScript`""
    $Shortcut.WorkingDirectory = $TargetWorkDir
    $WorkDirIcon = Join-Path $TargetWorkDir "assets\paperprism.ico"
    if (Test-Path $WorkDirIcon) {
        $Shortcut.IconLocation = "$WorkDirIcon,0"
    } elseif (Test-Path $IconPath) {
        $Shortcut.IconLocation = "$IconPath,0"
    }
    $Shortcut.Save()

    Write-Host "[PaperPrism] Desktop shortcut created (Signed Embeddable Python mode):" -ForegroundColor Green
    Write-Host "  Shortcut : $ShortcutPath" -ForegroundColor White
    Write-Host "  Target   : $TargetExe" -ForegroundColor Gray
    Write-Host "  Args     : -B `"$TargetScript`"" -ForegroundColor Gray
    Write-Host "  WorkDir  : $TargetWorkDir" -ForegroundColor Gray
} elseif ($LaunchKind -eq "PyInstallerExe") {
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

    Write-Host "[PaperPrism] Desktop shortcut created (Legacy PyInstaller EXE mode):" -ForegroundColor Green
    Write-Host "  Shortcut : $ShortcutPath" -ForegroundColor White
    Write-Host "  Target   : $TargetExe" -ForegroundColor Gray
    Write-Host "  WorkDir  : $ExeDir" -ForegroundColor Gray
} else {
    if (-not (Test-Path $TargetExe)) {
        throw "未找到虚拟环境 pythonw.exe: $TargetExe，请先初始化 backend\.venv 或运行 .\scripts\install_and_run.ps1。"
    }
    if (-not (Test-Path $TargetScript)) {
        throw "未找到桌面启动脚本: $TargetScript。"
    }
    if (-not (Test-Path $IconPath)) {
        $GenScript = Join-Path $RootDir "backend\scripts\generate_icon.py"
        if (Test-Path $GenScript) {
            Write-Host "[PaperPrism] Icon not found, generating assets\paperprism.ico..." -ForegroundColor Cyan
            $PythonPath = Join-Path $RootDir "backend\.venv\Scripts\python.exe"
            & $PythonPath $GenScript
        }
    }

    $Shortcut.TargetPath = $TargetExe
    $Shortcut.Arguments = "-B `"$TargetScript`""
    $Shortcut.WorkingDirectory = $TargetWorkDir
    if (Test-Path $IconPath) {
        $Shortcut.IconLocation = "$IconPath,0"
    }
    $Shortcut.Save()

    Write-Host "[PaperPrism] Desktop shortcut created (Source venv mode):" -ForegroundColor Green
    Write-Host "  Shortcut : $ShortcutPath" -ForegroundColor White
    Write-Host "  Target   : $TargetExe" -ForegroundColor Gray
    Write-Host "  Args     : -B `"$TargetScript`"" -ForegroundColor Gray
    Write-Host "  Icon     : $IconPath" -ForegroundColor Gray
}
