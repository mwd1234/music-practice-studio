"""Package one clean, committed Studio checkout using an official Node.js runtime."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile

VERSION = '24.24.0'
NAME = 'Music Practice Studio'
# https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
TARGETS = {
    'Mac-Apple-Silicon': ('darwin-arm64', 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14'),
    'Mac-Intel': ('darwin-x64', '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272'),
    'Windows-x64': ('win-x64', '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'),
}
ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = {'backup', 'launch', 'launcher-paths', 'library', 'library-lock', 'scan', 'serve', 'setup-scanner'}
# native/build.py imports SCRIPTS. Keep the optional companion exclusive to ZIPs.
IPAD_FILES = {'scripts/ipad.mjs', 'scripts/pairing.mjs', 'scripts/ipad-screen.html', 'scripts/ipad-screen.js'}
IPAD_FILES.update('scripts/ipad-qr/' + name for name in (
    'LICENSE', 'package.json', 'index.js', 'QR8bitByte.js', 'QRBitBuffer.js', 'QRErrorCorrectLevel.js',
    'QRMaskPattern.js', 'QRMath.js', 'QRMode.js', 'QRPolynomial.js', 'QRRSBlock.js', 'QRUtil.js',
))


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)


def check_starters(files, read):
    """Check the exact public scores in the same snapshot that will be packaged."""
    ids = json.loads(read('scripts/starter-pieces.json'))
    if (not isinstance(ids, list) or not ids or ids[0] != 'first-steps'
            or any(not isinstance(key, str) or not re.fullmatch(r'[a-z0-9-]+', key) or key == 'index' for key in ids)
            or len(set(ids)) != len(ids)):
        raise ValueError('Invalid starter pieces allowlist')
    expected = [(key, f'songs/{key}.json') for key in ids]
    songs = {path for path in files if path.startswith('app/songs/')}
    if songs != {'app/songs/index.json'} | {'app/' + path for _, path in expected}:
        raise ValueError('Missing or unexpected public score files')
    catalogue = json.loads(read('app/songs/index.json'))
    if [(row['id'], row['file']) for row in catalogue] != expected:
        raise ValueError('Unexpected public score catalogue')
    for key, path in expected:
        if json.loads(read('app/' + path))['id'] != key:
            raise ValueError(f'Unexpected score ID in {path}')


def runtime(folder, target):
    system, expected = TARGETS[target]
    windows = system.startswith('win')
    base = f'node-v{VERSION}-{system}'
    asset = base + ('.zip' if windows else '.tar.gz')
    source = folder / asset
    subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error', '--retry', '3',
                    '--output', source, f'https://nodejs.org/dist/v{VERSION}/{asset}'], check=True)
    if sha256(source.read_bytes()).hexdigest() != expected:
        raise ValueError(f'Unexpected checksum for {asset}')
    if windows:
        with zipfile.ZipFile(source) as archive:
            return archive.read(base + '/node.exe'), archive.read(base + '/LICENSE')
    with tarfile.open(source) as archive:
        return archive.extractfile(base + '/bin/node').read(), archive.extractfile(base + '/LICENSE').read()


def write(archive, name, data, executable=False):
    item = zipfile.ZipInfo(NAME + '/' + name)
    item.create_system = 3
    item.external_attr = (0o100755 if executable else 0o100644) << 16
    archive.writestr(item, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=5)


def check_native(folder, archive, ext):
    if ext == '.cmd':
        # Windows PowerShell and PowerShell 7 may load incompatible versions
        # of the Archive module on the same runner. Extract the newly built ZIP
        # with the same standard library that verified it.
        with zipfile.ZipFile(archive) as package:
            package.extractall(folder)
    else:
        subprocess.run(['unzip', '-q', archive, '-d', folder], check=True)
    # Exercise the bundled QR encoder with a reserved address. Importing the
    # companion as a module leaves ngrok and the local library untouched.
    node = folder / NAME / 'runtime' / ('node.exe' if ext == '.cmd' else 'node')
    subprocess.run([node, '--check', 'scripts/ipad-screen.js'], cwd=folder / NAME, check=True, timeout=15)
    script = ("import { pairingImage } from './scripts/ipad.mjs';"
              "if (!pairingImage('https://studio.example').startsWith('<svg')) process.exit(1)")
    subprocess.run([node, '--input-type=module', '-e', script], cwd=folder / NAME, check=True, timeout=15)
    for action in ['Start Studio', 'Set Up Scanner', 'Start iPad']:
        command = action + ext
        args = ['cmd.exe', '/d', '/c', 'call', command] if ext == '.cmd' else ['./' + command]
        subprocess.run(args, cwd=folder / NAME, env={**os.environ, 'STUDIO_SMOKE': '1'}, check=True, timeout=35)


def build(target, output, files, check):
    windows = target.startswith('Windows')
    ext = '.cmd' if windows else '.command'
    binary = 'node.exe' if windows else 'node'
    destination = output / ('Music-Practice-Studio-' + target + '.zip')
    if destination.exists():
        raise FileExistsError(destination)
    required = {name + ext for name in ['Start Studio', 'Set Up Scanner', 'Start iPad']}
    required.update(IPAD_FILES)
    required.update('scripts/' + script + '.mjs' for script in SCRIPTS)
    required.update(['studio-release.json', 'package.json', 'README.md', 'START HERE.txt'])
    if not required <= files:
        raise ValueError(f'Incomplete Studio checkout: {required - files}')
    if shutil.disk_usage(output).free < 650 * 1024 ** 2:
        raise OSError('Free up at least 650 MB before packaging')
    with tempfile.TemporaryDirectory(prefix='studio-build-', dir=output) as temporary:
        print('Temporary build:', temporary, flush=True)
        folder = Path(temporary)
        path = folder / destination.name
        node, license_text = runtime(folder, target)
        with zipfile.ZipFile(path, 'w') as archive:
            for name in sorted(required | {f for f in files if f.startswith('app/')}):
                data = git('show', 'HEAD:' + name)
                if name.endswith('.cmd'):
                    data = data.replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
                write(archive, name, data, name.endswith('.command'))
            write(archive, 'runtime/' + binary, node, True)
            write(archive, 'runtime/LICENSE', license_text)
        with zipfile.ZipFile(path) as archive:
            if archive.testzip() is not None:
                raise ValueError('Failed ZIP verification')
        if check:
            check_native(folder, path, ext)
        path.rename(destination)
        print(sha256(destination.read_bytes()).hexdigest(), destination.name, flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('target', choices=[*TARGETS, 'all'])
    parser.add_argument('--output', type=Path, default=ROOT / 'releases')
    parser.add_argument('--check', action='store_true', help='Extract and launch on this platform')
    options = parser.parse_args()
    files = set(git('ls-tree', '-r', '--name-only', 'HEAD').decode().splitlines())
    check_starters(files, lambda path: git('show', 'HEAD:' + path))
    native = ('Windows-x64' if sys.platform == 'win32' else
              ('Mac-Apple-Silicon' if platform.machine() == 'arm64' else 'Mac-Intel') if sys.platform == 'darwin' else None)
    if options.check and options.target != native:
        raise ValueError('Select the matching native target for --check')
    options.output.mkdir(exist_ok=True, parents=True)
    for target in TARGETS if options.target == 'all' else [options.target]:
        build(target, options.output.resolve(), files, options.check)
