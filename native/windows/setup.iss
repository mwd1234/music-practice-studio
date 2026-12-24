; build.ps1 supplies a clean staged release, a version and (only for distribution)
; a named signing command. The account's Library and Tools are outside {app}.
#define Product "Music Practice Studio"
#define Launcher "Music Practice Studio.exe"

[Setup]
AppId={{822BF8C0-3EE2-4414-B1F3-4CD603C2349D}
AppName={#Product}
AppVersion={#StudioVersion}
AppPublisher={#Product}
AppPublisherURL=https://github.com/mwd1234/music-practice-studio
AppMutex=Local\MusicPracticeStudio.822BF8C0
VersionInfoVersion={#StudioVersion}.0
VersionInfoDescription={#Product} Setup
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\{#Product}
DisableDirPage=yes
DisableProgramGroupPage=yes
WizardStyle=modern
SetupIconFile=..\studio.ico
UninstallDisplayIcon={app}\{#Launcher}
Compression=lzma2/fast
SolidCompression=yes
#ifdef SignedBuild
SignTool=studio
SignedUninstaller=yes
#else
SignedUninstaller=no
#endif

[Tasks]
Name: desktopicon; Description: "Add a desktop shortcut"; Flags: unchecked

[Files]
Source: "{#Stage}\{#Launcher}"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Stage}\app\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs
Source: "{#Stage}\scripts\*.mjs"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "{#Stage}\runtime\node.exe"; DestDir: "{app}\runtime"; Flags: ignoreversion
Source: "{#Stage}\runtime\LICENSE"; DestDir: "{app}\runtime"; Flags: ignoreversion
Source: "{#Stage}\package.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Stage}\studio-release.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Stage}\Getting Started.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\{#Product}"; Filename: "{app}\{#Launcher}"; WorkingDir: "{app}"
Name: "{userdesktop}\{#Product}"; Filename: "{app}\{#Launcher}"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#Launcher}"; Description: "Open {#Product}"; Flags: nowait postinstall skipifsilent
