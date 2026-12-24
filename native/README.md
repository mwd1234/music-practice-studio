# Desktop builds

Use this directory in a clean, committed Music Practice Studio checkout. The
[portable downloads](../README.md#download-and-play) are independent of TestFlight
and Windows publisher signing. Both desktop builds ship the runtime and lessons
from this checkout. End users do not install development tools.

## Mac beta

Open the invitation on a Mac with macOS 13.5 or newer, install Apple's
[TestFlight](https://apps.apple.com/app/testflight/id899247664) and choose Install.
Open Music Practice Studio from Applications. Use the View menu to switch between
Piano and Guitar. The microphone is optional. Allow access in System Settings
under Privacy & Security when you want live feedback.

This version keeps its own library in the app sandbox. Before moving from a ZIP,
choose **Backup & restore** in the existing copy, download a backup and quit that
copy. Open the Mac beta, choose **Backup & restore** and review the preview.
Restoring replaces the destination library. Backups include private music and
history, so keep them somewhere safe. Save another backup before the beta expires.

The beta reads PDFs and photos and can pair a page with matching MusicXML or MIDI
for playback. The optional scanner installer is omitted from this app. Automatic
recognition is available in the portable edition. The embedded practice window
uses WebKit, which may support different input devices from Chrome.

### Build and submit

Use a Mac with Xcode, [XcodeGen](https://github.com/yonaskolb/XcodeGen), Python
3.10+, Git and curl. From the repository root run the following.

```sh
python3 native/build.py test
```

This creates a local test app with a separate bundle identifier. Both the app and
its bundled helper must contain Intel and Apple silicon code. The build verifies
the sandbox entitlements, launches a temporary practice session and checks both
instruments and an actual backup download. A test build must stay local.

To archive with a team signed in to Xcode, supply the Apple Developer Team ID
and a new positive build number. Add `--provision` only when authorized to let
Xcode register the identifier and manage the team's certificates and profiles.

```sh
python3 native/build.py archive --team "$DEVELOPMENT_TEAM" --build 1 --provision
```

The output is an Xcode archive, not an installer. Keep it and the debug symbols.
Open the archive in Xcode Organizer and choose **Distribute App → App Store
Connect**. Verify the team, bundle ID, version and build. Create the app record
when prompted if authorized. Upload for processing, then check the build in
[App Store Connect](https://appstoreconnect.apple.com/). Have the account holder
review export compliance and any agreements. Keep review, invitations and
publication separate from upload. Use a regular App Store Connect upload if
external testers will be invited later. An internal-only build cannot go external.

Apple's [TestFlight guide](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/)
covers external beta review and the 90-day lifetime of each build.

## Windows setup

The installer places Studio under the current user's Local AppData Programs
folder. It adds a Start menu entry and optionally a desktop shortcut. A small
native window opens your browser and lets you reopen Studio, set up the scanner
or quit. Windows Settings → Apps → Installed apps removes the program. The
existing library under Local AppData → Music Practice Studio stays in place.

Build on Windows x64 with PowerShell 7, Python 3.10+, Git, curl, .NET Framework
4.8 and a current Inno Setup 6 compiler. Run the lifecycle check in an unused
test account. It creates a temporary install, launches it twice, reinstalls,
uninstalls, and verifies that practice data survives.

```powershell
python native/build.py test
./native/windows/test.ps1 -Installer ./releases/Music-Practice-Studio-Windows-x64-Setup-TEST.exe
```

Never distribute a file marked TEST. For distribution install the Windows SDK
signing tools. Use a fresh PowerShell process and choose **one** provider.
The publisher must exactly match the full subject of the public certificate.
Do not put credentials, tokens, signing metadata or private keys in Git.

For a public code-signing certificate backed by a token or provider available
in the current user's personal certificate store, select the intended identity.

```powershell
$cert = Get-Item 'Cert:\CurrentUser\My\<40 digit certificate thumbprint>'
$env:MPS_WINDOWS_CERT_SHA1 = $cert.Thumbprint
$env:MPS_WINDOWS_PUBLISHER = $cert.Subject
```

For [Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations)
use a Public Trust profile with a validated identity, the Certificate Profile
Signer role, an authorized Azure sign-in, x64 .NET 8 and the Microsoft client.
Keep the metadata JSON outside the checkout with the account's regional
`Endpoint`, `CodeSigningAccountName` and `CertificateProfileName`.

```powershell
$env:MPS_ARTIFACT_DLIB = 'C:\path\to\bin\x64\Azure.CodeSigning.Dlib.dll'
$env:MPS_ARTIFACT_METADATA = 'C:\path\to\metadata.json'
$env:MPS_WINDOWS_PUBLISHER = '<full subject from the public certificate>'
```

Build the installer, then verify it in a clean account with the same publisher
setting. Set `MPS_SIGNTOOL` to the full path to x64 signtool.exe if needed.

```powershell
python native/build.py sign-windows
./native/windows/test.ps1 -Signed -Installer ./releases/Music-Practice-Studio-Windows-x64-Setup.exe
```

The launcher, installer and uninstaller must all have a trusted timestamp and
matching Authenticode publisher. Keep the verified file and SHA-256 checksum
together. Only attach a tested signed installer to a matching release. A new
download may still prompt [SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation).
