$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PythonwPath = Join-Path $RootDir "backend\.venv\Scripts\pythonw.exe"
$DesktopScript = Join-Path $RootDir "desktop_app.py"
$IconPath = Join-Path $RootDir "assets\paperlens.ico"
$DesktopDir = [Environment]::GetFolderPath("Desktop")
$ShortcutPath = Join-Path $DesktopDir "PaperLens.lnk"

if (-not (Test-Path $PythonwPath)) {
    throw "未找到虚拟环境 pythonw.exe: $PythonwPath，请先初始化 backend\.venv。"
}
if (-not (Test-Path $DesktopScript)) {
    throw "未找到桌面启动脚本: $DesktopScript。"
}
if (-not (Test-Path $IconPath)) {
    Write-Host "[PaperLens] Icon not found, generating assets\paperlens.ico..." -ForegroundColor Cyan
    $PythonPath = Join-Path $RootDir "backend\.venv\Scripts\python.exe"
    & $PythonPath (Join-Path $RootDir "backend\scripts\generate_icon.py")
}

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = $PythonwPath
$Shortcut.Arguments = "`"$DesktopScript`""
$Shortcut.WorkingDirectory = $RootDir
$Shortcut.IconLocation = "$IconPath,0"
$Shortcut.Description = "PaperLens — 深度学习论文精读工作台"
$Shortcut.WindowStyle = 1
$Shortcut.Save()

Write-Host "[PaperLens] Desktop shortcut created successfully:" -ForegroundColor Green
Write-Host "  Shortcut : $ShortcutPath" -ForegroundColor White
Write-Host "  Target   : $PythonwPath" -ForegroundColor Gray
Write-Host "  Args     : `"$DesktopScript`"" -ForegroundColor Gray
Write-Host "  Icon     : $IconPath" -ForegroundColor Gray
