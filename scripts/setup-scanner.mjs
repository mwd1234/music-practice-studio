// Optional, explicit setup. No installer runs when starting Studio or opening a score.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statfsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scannerPath, toolsPath } from './launcher-paths.mjs';

// SHA-256 digests published by GitHub for the official 5.11.0 release assets.
const version = '5.11.0';
const releases = {
  'darwin-arm64': ['macosx-arm64.dmg', '17491af8b6d40153b031dd1f0815e37213f0999ef23f10586af46706e59b2eb6'],
  'darwin-x64': ['macosx-x86_64.dmg', '11794424c6f1698617836a77d2c5818c46405a3fe7388281c623c4e383fa33cb'],
  'win32-x64': ['windowsConsole-x86_64.msi', '5f1b4e96a12c53c7da426814b76e599363c4181e291855996e0a6878dda95f71'],
};
const name = 'Audiveris.app';
const executable = 'Contents/MacOS/Audiveris';

export function scannerRelease(platform, arch) {
  const release = releases[`${platform}-${arch}`];
  if (!release) {
    throw new Error('Automatic setup supports Intel and Apple Silicon Macs and x64 Windows. For other installations, set AUDIVERIS_PATH to the Audiveris executable.');
  }
  const [file, digest] = release;
  return { url: `https://github.com/Audiveris/audiveris/releases/download/${version}/Audiveris-${version}-${file}`, digest };
}

function install() {
  const command = scannerPath();
  if (process.env.STUDIO_SMOKE === '1') {
    console.log('Scanner launcher check passed.', scannerRelease(process.platform, process.arch).url);
    return;
  }
  if (existsSync(command) && statSync(command).isFile()) {
    console.log(`Audiveris is already installed at ${command}.`);
    return;
  }
  if (process.env.AUDIVERIS_PATH) throw new Error('Check that AUDIVERIS_PATH points to the Audiveris executable.');
  const { url, digest } = scannerRelease(process.platform, process.arch);
  const windows = process.platform === 'win32';
  const tools = toolsPath();
  mkdirSync(tools, { recursive: true, mode: 0o700 });
  if (!lstatSync(tools).isDirectory()) throw new Error(`Expected a local directory at ${tools}.`);
  const root = realpathSync(tools);
  const app = join(root, name);
  if (!windows && existsSync(app)) throw new Error(`Incomplete installation. Check ${app} before retrying.`);

  const { bavail, bsize } = statfsSync(root);
  if (bavail * bsize < 300 * 1024 * 1024) throw new Error('Free at least 300 MB before installing the scanner.');

  const work = mkdtempSync(join(root, 'setup-'));
  const disk = join(work, windows ? 'scanner.msi' : 'scanner.dmg');
  const mount = join(work, 'volume');
  const copy = join(work, name);
  const owner = lstatSync(work);
  const run = (file, args) => execFileSync(file, args, { stdio: 'inherit' });
  try {
    console.log(`Downloading Audiveris ${version} from GitHub…`);
    const curl = windows ? join(process.env.SystemRoot, 'System32', 'curl.exe') : '/usr/bin/curl';
    run(curl, ['-q', '--fail', '--location', '--proto', '=https', '--silent', '--show-error',
      '--max-time', '300', '--max-filesize', '100000000', '--retry', '2', '--output', disk, url]);
    if (createHash('sha256').update(readFileSync(disk)).digest('hex') !== digest) {
      throw new Error('Audiveris download did not match the release checksum.');
    }
    if (windows) {
      console.log('Follow the Windows Installer prompts. Keep the default Audiveris installation folder.');
      try { run(join(process.env.SystemRoot, 'System32', 'msiexec.exe'), ['/i', disk, '/norestart']); }
      catch (error) {
        if (!(error instanceof Error) || !('status' in error)) throw error;
        if (error.status === 1602) throw new Error('Scanner setup was canceled.');
        if (error.status !== 3010) throw error;
        console.log('Windows requests a restart to complete setup.');
      }
      if (!existsSync(command)) throw new Error(`Could not find ${command}. For a custom folder, set AUDIVERIS_PATH to Audiveris.exe and restart Studio.`);
      console.log(`Scanner ready at ${command}. You can now retry the scan in Studio.`);
      return;
    }
    mkdirSync(mount);
    console.log('macOS will show the Audiveris license. Review it and respond at the Y/N prompt.');
    run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, disk]);
    run('/usr/bin/ditto', [join(mount, name), copy]);
    if (!existsSync(join(copy, executable))) throw new Error('The Audiveris executable was missing.');
    renameSync(copy, app);
    console.log(`Installed Audiveris ${version} locally in ${app}.`);
  } finally {
    // Only clean this invocation's private directory after the copy has exited
    // and the volume has detached. Leave a busy volume untouched.
    const current = lstatSync(work);
    if (current.isDirectory() && current.dev === owner.dev && current.ino === owner.ino && realpathSync(work) === work) {
      if (!windows && existsSync(mount) && lstatSync(mount).dev !== owner.dev) {
        run('/usr/bin/hdiutil', ['detach', '-quiet', mount]);
      }
      rmSync(work, { recursive: true, maxRetries: 3 });
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // Let the foreground subprocess exit and finally detach the volume on Ctrl-C.
  process.once('SIGINT', () => { process.exitCode = 130; });
  process.once('SIGTERM', () => { process.exitCode = 143; });
  try { install(); }
  catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
