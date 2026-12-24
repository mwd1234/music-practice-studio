"""Build and verify the Windows installer or a sandboxed Mac app for TestFlight."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'scripts'))
from pack import NAME, ROOT, SCRIPTS, git, runtime

MAC = HERE / 'mac'
WINDOWS = HERE / 'windows'
APP_ID = 'com.mwd1234.MusicPracticeStudio'


def run(*args, **kw):
    subprocess.run(args, check=True, **kw)


def product():
    release = json.loads((ROOT / 'studio-release.json').read_bytes())
    manifest = json.loads((ROOT / 'package.json').read_bytes())
    if release['name'] != 'music-practice-studio' or not re.fullmatch(r'\d+\.\d+\.\d+', release['version']):
        raise ValueError('Use the Studio release checkout and a numeric version')
    if any(release[k] != manifest[k] for k in ('name', 'version')):
        raise ValueError('Product metadata does not match package.json')
    return release['version']


def stage(dest, windows):
    # Only tracked public assets, the product identity and required server modules.
    assets = set(git('ls-files', '-z', '--', 'app/').decode().split('\0')) - {''}
    songs = {f for f in assets if f.startswith('app/songs/')}
    if songs != {'app/songs/index.json', 'app/songs/first-steps.json'}:
        raise ValueError('Unexpected song catalogue')
    if [item['id'] for item in json.loads((ROOT / 'app/songs/index.json').read_bytes())] != ['first-steps']:
        raise ValueError('Unexpected score in the public index')
    scripts = SCRIPTS if windows else SCRIPTS - {'scan', 'setup-scanner'}
    files = assets | {'package.json', 'studio-release.json'} | {'scripts/' + name + '.mjs' for name in scripts}
    for name in sorted(files):
        source = ROOT / name
        if source.resolve() != source or not source.is_file():
            raise ValueError(f'Unexpected input: {source}')
        target = dest / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    (dest / 'runtime').mkdir()


def windows(work, signed):
    payload = work / 'Studio'
    stage(payload, True)
    shutil.copyfile(HERE / 'Getting Started.txt', payload / 'Getting Started.txt')
    node, license_text = runtime(work, 'Windows-x64')
    (payload / 'runtime/node.exe').write_bytes(node)
    (payload / 'runtime/LICENSE').write_bytes(license_text)
    sign = ['-Signer', WINDOWS / 'sign-one.ps1'] if signed else []
    run('pwsh', '-NoProfile', '-File', WINDOWS / 'build.ps1', '-Stage', payload, '-Output', work, *sign)
    return work / ('Music-Practice-Studio-Windows-x64-Setup' + ('' if signed else '-TEST') + '.exe')


def mac_project(work):
    project = work / 'project'
    project.mkdir()
    stage(project / 'Studio', False)
    for path in ('Studio.swift', 'App.entitlements', 'Helper.entitlements', 'Info.plist',
                 'PrivacyInfo.xcprivacy', 'project.yml'):
        shutil.copyfile(MAC / path, project / ('main.swift' if path == 'Studio.swift' else path))
    shutil.copyfile(HERE / 'Studio.icns', project / 'Studio.icns')
    parts = []
    for target in ('Mac-Apple-Silicon', 'Mac-Intel'):
        binary, license_text = runtime(work, target)
        part = work / target
        part.write_bytes(binary)
        part.chmod(0o755)
        parts.append(part)
        (project / 'Studio/runtime/LICENSE').write_bytes(license_text)
    run('xcrun', 'lipo', '-create', *parts, '-output', project / 'node')
    # Preserve the helper's inheritance entitlements as Xcode signs the embedded copy.
    run('codesign', '-f', '-s', '-', '-i', APP_ID + '.helper', '-o', 'runtime',
        '--entitlements', MAC / 'Helper.entitlements', project / 'node')
    run('xcodegen', 'generate', cwd=project)
    return project


def verify_mac(app, identifier):
    contents = app / 'Contents'
    run('codesign', '--verify', '--deep', '--strict', '--verbose=2', app)
    info = plistlib.loads((contents / 'Info.plist').read_bytes())
    if info['CFBundleIdentifier'] != identifier:
        raise ValueError('Unexpected bundle identifier')
    for binary, source in [('Studio', 'App.entitlements'), ('node', 'Helper.entitlements')]:
        path = contents / 'MacOS' / binary
        architectures = subprocess.check_output(['xcrun', 'lipo', '-archs', path], text=True).split()
        if set(architectures) != {'arm64', 'x86_64'}:
            raise ValueError(f'Expected universal {binary}, found {architectures}')
        signed = plistlib.loads(subprocess.check_output(['codesign', '-d', '--entitlements', '-', '--xml', path]))
        required = plistlib.loads((MAC / source).read_bytes())
        if any(signed.get(k) != v for k, v in required.items()) or (binary == 'node' and signed != required):
            raise ValueError(f'Unexpected {binary} entitlements')
    data = contents / 'Resources/Studio'
    if not (data / 'runtime/LICENSE').is_file() or any((data / 'scripts').glob('*scan*')):
        raise ValueError('Unexpected Mac resources')
    run(contents / 'MacOS/Studio', '--smoke-test', timeout=90)


def mac(work, options, version):
    archive = options.action == 'archive'
    project = mac_project(work)
    identifier = APP_ID if archive else APP_ID + '.test'
    derived = work / 'DerivedData'
    command = ['xcodebuild', '-project', project / 'Studio.xcodeproj', '-scheme', 'Studio',
               '-configuration', 'Release', '-destination', 'generic/platform=macOS',
               '-derivedDataPath', derived, '-quiet', 'MARKETING_VERSION=' + version,
               'CURRENT_PROJECT_VERSION=' + str(options.build), 'PRODUCT_BUNDLE_IDENTIFIER=' + identifier]
    if archive:
        # Keep the archive and symbols even if a post-build check needs investigation.
        result = work.parent / f'Studio-{version}-{options.build}.xcarchive'
        if result.exists() or result.is_symlink():
            raise FileExistsError(result)
        command += ['-archivePath', result, 'DEVELOPMENT_TEAM=' + options.team]
        if options.provision:
            command.append('-allowProvisioningUpdates')
        run(*command, 'archive')
        app = result / 'Products/Applications' / (NAME + '.app')
    else:
        run(*command, 'CODE_SIGN_IDENTITY=-', 'CODE_SIGNING_REQUIRED=YES', 'build')
        app = derived / 'Build/Products/Release' / (NAME + '.app')
        result = work / 'Music Practice Studio-TEST.app'
    verify_mac(app, identifier)
    if not archive:
        run('/usr/bin/ditto', app, result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['test', 'archive', 'sign-windows'])
    parser.add_argument('--team', help='Apple Developer Team ID (archive only)')
    parser.add_argument('--build', type=int, default=1, help='Mac build number')
    parser.add_argument('--provision', action='store_true', help='Allow Xcode to manage Apple signing profiles')
    parser.add_argument('--output', type=Path, default=ROOT / 'releases')
    options = parser.parse_args()
    windows_host = sys.platform == 'win32'
    if sys.platform not in ('darwin', 'win32') or (options.action != 'test' and
            windows_host != (options.action == 'sign-windows')):
        parser.error('Build on the target operating system')
    if options.action == 'archive':
        if not re.fullmatch(r'[A-Z0-9]{10}', options.team or '') or options.build < 1:
            parser.error('Archive requires --team and a positive --build')
    elif options.team or options.provision:
        parser.error('Apple signing options require archive')
    version = product()
    commit = git('rev-parse', 'HEAD').decode().strip()
    if options.action != 'test' and git('status', '--porcelain'):
        parser.error('Commit and verify the Studio checkout before signing')
    if options.action == 'sign-windows' and not os.environ.get('MPS_WINDOWS_PUBLISHER'):
        parser.error('Configure a Windows signing provider and publisher first')
    output = options.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    if shutil.disk_usage(output).free < 3 * 1024 ** 3:
        raise OSError('Free at least 3 GiB before building')
    with tempfile.TemporaryDirectory(prefix='studio-native-', dir=output) as folder:
        print('Temporary build:', folder, 'Source:', commit, flush=True)
        work = Path(folder)
        result = windows(work, options.action == 'sign-windows') if windows_host else mac(work, options, version)
        if options.action != 'test' and (git('status', '--porcelain') or git('rev-parse', 'HEAD').decode().strip() != commit):
            raise ValueError('Checkout changed during the build')
        final = output / result.name
        if result != final:
            if final.exists() or final.is_symlink():
                raise FileExistsError(final)
            result.rename(final)
        if final.is_file():
            print(sha256(final.read_bytes()).hexdigest(), final.name)
        print('Built', final)


if __name__ == '__main__':
    main()
