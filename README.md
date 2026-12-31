# Music Practice Studio

[Visit Music Practice Studio](https://musicpracticestudio.vercel.app/) · [Try online](https://musicpracticestudio.vercel.app/play/studio/) · [Download for Mac or Windows](#download-and-play)

Learn piano and guitar at home. Follow a score, play along with a lesson, or get microphone feedback on your own instrument. Open **Quick setup** to choose your first lesson. No account or subscription required.

## Try it in a browser

Open [Studio](https://musicpracticestudio.vercel.app/play/studio/) on a computer or iPad. **Guest practice** keeps music and progress in that browser profile. Clearing site data or closing a private session can remove them. Keep your original files.

On sites with **Sign in** enabled, use the same account on each device. Saved scores, folders, finger choices, practice history, guitar lessons and circle of fifths progress sync through Supabase. Reopen Pieces or History to fetch recent changes. If two people edit the same score, reopen the latest copy before saving. Allow a save to finish before closing the page. Calibration and microphone audio stay on the device.

If the account service is unavailable, you can still practice bundled lessons. Piano keeps completed rounds on this device for your account. Reopen **History** or reload after reconnecting to retry the sync. If your last saved score couldn’t be downloaded, Studio tries it again on your next visit unless you choose another piece.

Sign out on shared computers. You can sign out without a connection. If Studio can’t confirm sign-out, reload and try again before leaving the device.

- **From a guest browser**, sign in and choose **Account → Review what to copy**. Check the destination before you confirm. The guest originals remain on that device.
- **From a downloaded Studio**, export your library with **Backup & restore**. In your online account, select **Import Studio backup**. Review the counts before importing. The browser checks backups up to 64 MB locally. Only the selected library’s supported scores and progress are copied. This is a one-time copy. Further practice in the downloaded app stays local.

Play MusicXML or MIDI, read PDFs and photos, or attach a matching score to hear a piece. The download adds automatic sheet music recognition with an optional scanner, offline practice, a library shared between browsers on your computer, and backups.

## Download and play

| Your computer | Download | After extracting the ZIP, double-click |
| --- | --- | --- |
| Windows 10 or 11, x64 | [Windows ZIP](https://github.com/mwd1234/music-practice-studio/releases/latest/download/Music-Practice-Studio-Windows-x64.zip) | **Start Studio.cmd** |
| Mac with an Apple chip (M1 or newer) | [Apple silicon ZIP](https://github.com/mwd1234/music-practice-studio/releases/latest/download/Music-Practice-Studio-Mac-Apple-Silicon.zip) | **Start Studio.command** |
| Mac with an Intel processor | [Intel Mac ZIP](https://github.com/mwd1234/music-practice-studio/releases/latest/download/Music-Practice-Studio-Mac-Intel.zip) | **Start Studio.command** |

Both Mac downloads require macOS 13.5 or later. Check the Apple menu → **About This Mac** if you’re unsure which one to choose. The [latest release](https://github.com/mwd1234/music-practice-studio/releases/latest) contains the ready-to-run downloads. GitHub’s automatic source archives are for developers.

1. Extract the **entire folder**. On Windows, right-click the ZIP and select **Extract All**. On Mac, double-click the ZIP in Finder.
2. Open **Start Studio** inside the extracted folder. Keep the small terminal window open while you practice. Your browser should open automatically. If it doesn’t, use the local address printed in that window.
3. Choose **Piano** or **Guitar**. To quit, return to the terminal and press **Ctrl+C**. Open **Start Studio** again next time.

![Choose Piano or Guitar in Music Practice Studio](docs/studio.png)

## Your first five minutes

- **Piano** opens with *First Steps*. Press **Play** and follow the highlighted keys. Open **Pieces** to choose from ten built-in scores. Try the five-finger melody of *Ode to Joy*, then play both hands in *Twinkle, Twinkle, Little Star* or *Minuet in G*.
- **Learn** lets you pick a named section, a single hand or the whole piece. *Für Elise* and *The Entertainer* each have a short version and a full version with separate practice histories. You can also work through Bach’s *Prelude in C major* or Satie’s *Gymnopédie No. 1*.
- **Guitar** starts with Guitar 101. Tune up, try the open strings, then practice a chord change. Use Strum Run for guided rhythm practice or open My songs to use a chord chart.
- **Play your own instrument** by allowing microphone access when you choose a listening exercise. Headphones help prevent the microphone picking up the app. Calibrate for your instrument and room. Chord feedback is an estimate. You can also play on screen.
- **Bring sheet music** through Piano → Pieces. MusicXML and MIDI are playable directly. PDF and image files can be saved for reading. For local note recognition, double-click **Set Up Scanner** once with internet access and follow the installer prompts. On Windows, keep the default installation folder. Check recognized notes against your original before practicing.

## Optional iPad practice

To practice with a separate iPad library, simply open [Try online](https://musicpracticestudio.vercel.app/play/studio/) in Safari. To reach the library on your laptop, choose **Practice on iPad** in the downloaded Studio for instructions. Sharing requires internet and a configured [ngrok CLI](https://ngrok.com/download) on your laptop. The QR code generator is built in.

1. Double-click **Start iPad** on your laptop. Keep the launch windows open and the laptop awake. If the pairing screen doesn’t open, use the local address printed in the terminal.
2. Scan the QR with the iPad Camera or copy the link into Safari. Tap **Visit Site** if asked. Enter the eight digits shown on the laptop. Use **New code** after ten minutes or five incorrect attempts.
3. Choose **Piano → Pieces → Sheet → Read full page** or open a listening exercise and allow microphone access. **Disconnect** on the Studio page signs out the iPad. **Stop sharing** on your laptop ends the connection. It also stops after four hours.

On a Mac, Studio prevents idle sleep only while a device is paired. The display can turn off. Leave the lid open. If the computer sleeps and the pairing screen stops responding, open **Start iPad** again.

The pairing page is public and works outside your Wi-Fi. Keep the one-time code private. One paired browser can read, change and delete music and practice records on your laptop. Files and requests pass through ngrok. Microphone audio stays on the device you play on. Backups and restores are available on the laptop only.

## Save, move and update

**Start Studio** starts a server on the loopback interface only. The library belongs to your computer’s user account. Anyone able to access this running local app can use that library. With iPad sharing off, your sheet music and microphone audio stay on your computer. The optional scanner setup downloads a separate program.

- Windows stores data in `%LOCALAPPDATA%\Music Practice Studio\Library`.
- Mac stores data in `~/Library/Application Support/Music Practice Studio/Library`.

Browsers connecting to the same local Studio share saved music, folders, practice records and instrument calibration. Reload to see changes from another browser. Preferences such as playback volume stay in each browser. Keep original files separately. There’s no cloud sync.

**Backup & restore** on the Studio home screen downloads a private, unencrypted `.mpsbackup` file. Close other Studio tabs before restoring. Review the preview carefully. Confirming replaces the shared library and keeps a recovery copy of the previous data when available. A restore leaves browser settings alone. Older browser progress may merge again when that browser next opens Studio.

Choose **Updates → Check now** on the downloaded Studio home screen. You can opt into a daily check when you open Studio in that browser. Checks contact GitHub for the latest version. They don’t send your music or progress, or install anything.

To update, make a backup, quit the old copy and extract the new download to a fresh folder. Launch the new copy from the same computer account. Your library stays in its original location.

## If something gets in the way

- **Can’t open Start Studio?** Confirm you’re running it from the extracted folder. These are unsigned launcher scripts. If your device blocks them, follow your organization’s policy. You can also use the source instructions below. Avoid disabling system protections.
- **No sound or no microphone?** Press Play once, check the tab and output volume, and check your browser’s microphone permission for the exact localhost address. Try current Chrome if your default browser has trouble.
- **Setup or scanner error?** Make sure you have free space, internet for setup, and permission to install software. You can still use the lessons, reader, MusicXML and MIDI without the scanner.

## Run from source

With [Node.js](https://nodejs.org/) 24 installed, run `npm run launch` in this folder. No dependency install is needed to play. For a terminal-only start use `npm start` and open the displayed URL. Use `npm run setup:scanner` for optional local recognition. Set `AUDIVERIS_PATH` to use an existing Audiveris executable.

For development, install Chrome, run `npm ci` and then `npm run check`. Run `npm run test:scanner` with Audiveris installed. To package a committed checkout use `python3 scripts/pack.py all` with Python 3.10+, Git and curl. The script verifies the official runtime checksums and writes ZIPs to `releases/`. The CI workflow builds and runs each target’s launchers in smoke mode on its native OS.

The web and desktop builds check the piano catalogue against `scripts/starter-pieces.json`. Run `python3 -B -m unittest discover -s tests` to test desktop packaging rules.

## Website and desktop development

Run `npm run preview:web` for the website and guest Studio at [127.0.0.1:8787](http://127.0.0.1:8787/). Follow the [Supabase account setup and testing guide](supabase/README.md) to enable sign-in. The static build (`npm run build:web`) writes only public assets to `web-dist/`. The local library, scanner and pairing server stay out of the build.

Work on the [native desktop apps](native/README.md) is paused. The Mac and Windows downloads above open the web app locally in your browser.

## Credits

- The piano library pairs the original *First Steps* study with practice arrangements of seven classics. The [score files](app/songs) include practice notes and source details. The opening of Petzold’s *Minuet in G* was entered by hand and has not been checked against a printed edition.
- iPad pairing uses [Kazuhiko Arase’s QR code generator](scripts/ipad-qr/LICENSE) from qrcode-terminal.

- The grand piano uses edited [Salamander Grand Piano](https://github.com/sfzinstruments/SalamanderGrandPiano) recordings by Alexander Holm under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). The classical guitar uses [FreePats](https://github.com/freepats/spanish-classical-guitar) recordings by Roberto under CC0. See [sample sources, modifications and credits](app/sound/CREDITS.txt).
- DM Sans, Playfair Display and Noto Music use the [SIL Open Font License](app/fonts). The viewer includes [PDF.js and third-party notices](app/vendor/pdfjs/README.md).
- Packaged downloads include [Node.js](https://nodejs.org/) with its notices in `runtime/LICENSE`. The optional scanner is [Audiveris](https://github.com/Audiveris/audiveris), installed separately under AGPL-3.0.
