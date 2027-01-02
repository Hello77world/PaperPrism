; Inno Setup 6 Script for PaperPrism (PSF-Signed Embeddable Python Runtime)
; Build via: .\scripts\build_installer.ps1 (reads version from packaging_manifest.json)

#ifndef AppVersion
  #define AppVersion "1.5.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\dist\PaperPrism"
#endif
#ifndef OutputDir
  #define OutputDir "..\release"
#endif
#ifndef IconFile
  #define IconFile "..\assets\paperprism.ico"
#endif

[Setup]
AppId={{8C7E2D4A-9B31-4E5F-A123-7D6C5B4A9E01}}
AppName=PaperPrism
AppVersion={#AppVersion}
AppVerName=PaperPrism {#AppVersion}
AppPublisher=PaperPrism
AppPublisherURL=https://github.com/Hello77world/PaperPrism
AppSupportURL=https://github.com/Hello77world/PaperPrism/issues
AppUpdatesURL=https://github.com/Hello77world/PaperPrism/releases
DefaultDirName={autopf}\PaperPrism
DefaultGroupName=PaperPrism
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir={#OutputDir}
OutputBaseFilename=PaperPrism-v{#AppVersion}-win64-setup
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\assets\paperprism.ico
UninstallDisplayName=PaperPrism {#AppVersion}
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
ChangesAssociations=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "japanese"; MessagesFile: "compiler:Languages\Japanese.isl"

[CustomMessages]
english.CreateDesktopIcon=Create a desktop shortcut (创建桌面快捷方式)
english.LaunchAfterInstall=Launch PaperPrism (立即启动 PaperPrism)
japanese.CreateDesktopIcon=デスクトップにショートカットを作成する
japanese.LaunchAfterInstall=PaperPrism を今すぐ起動する

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; Clean previous runtime/app code on upgrade while never touching %LOCALAPPDATA%\PaperPrism user data
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\backend"
Type: filesandordirs; Name: "{app}\frontend"
Type: filesandordirs; Name: "{app}\_internal"
Type: files; Name: "{app}\PaperPrism.exe"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\PaperPrism"; Filename: "{app}\runtime\pythonw.exe"; Parameters: "-B ""{app}\desktop_app.py"""; WorkingDir: "{app}"; IconFilename: "{app}\assets\paperprism.ico"; Comment: "PaperPrism — Academic Paper Reading Workbench"; AppUserModelID: "PaperPrism.Desktop.V{#AppVersion}"
Name: "{autodesktop}\PaperPrism"; Filename: "{app}\runtime\pythonw.exe"; Parameters: "-B ""{app}\desktop_app.py"""; WorkingDir: "{app}"; IconFilename: "{app}\assets\paperprism.ico"; Comment: "PaperPrism — Academic Paper Reading Workbench"; AppUserModelID: "PaperPrism.Desktop.V{#AppVersion}"; Tasks: desktopicon

[Run]
Filename: "{app}\runtime\pythonw.exe"; Parameters: "-B ""{app}\desktop_app.py"""; WorkingDir: "{app}"; Description: "{cm:LaunchAfterInstall}"; Flags: nowait postinstall skipifsilent
