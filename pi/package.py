"""Bundle only runtime files and the documented optional tools, never local state."""
import argparse
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import gzip
import os
import tarfile

base = Path(__file__).resolve().parent
release = Path(os.environ.get('GROWBOSS_RELEASE_DIR', base / 'release'))
target = Path(os.environ.get('CARGO_TARGET_DIR', base / 'target'))
targets = {'arm64': 'aarch64-unknown-linux-musl', 'armv7': 'armv7-unknown-linux-musleabihf',
           'amd64': 'x86_64-unknown-linux-musl'}
executables = {'growboss-pi', 'deploy/install.sh', 'tools/firmware-builder/bin/ninja',
               'docker/init-env.py', 'infrastructure/mosquitto/entrypoint.sh',
               'infrastructure/mosquitto/healthcheck.sh'}
# Keep source archives buildable without .git. Never collect generated ESP-IDF
# output, local firmware configuration or untracked helpers from the checkout.
originals = [
    'firmware/CMakeLists.txt', 'firmware/README.md', 'firmware/sdkconfig.defaults',
    'firmware/main/CMakeLists.txt', 'firmware/main/growboss.c', 'firmware/main/protocol.c',
    'firmware/main/protocol.h', 'firmware/main/safety.c', 'firmware/main/safety.h',
    'firmware/tests/protocol_test.c', 'firmware/tests/safety_test.c',
    'tools/firmware-builder/Dockerfile', 'tools/firmware-builder/README.md',
    'tools/firmware-builder/Dockerfile.dockerignore', 'tools/firmware-builder/bin/ninja',
    'tools/firmware-builder/patch_sdk.py', 'tools/firmware-builder/server.py',
    'tools/firmware-builder/smoke_compile.py', 'tools/firmware-builder/test_builder.py',
    'tools/firmware-builder/test_components.py',
    'tools/raspi-agent/agent.py', 'tools/raspi-agent/install_ingress.py',
    'infrastructure/docker/mosquitto.Dockerfile',
    'infrastructure/docker/mosquitto.Dockerfile.dockerignore',
    'infrastructure/mosquitto/entrypoint.sh', 'infrastructure/mosquitto/healthcheck.sh',
    'infrastructure/mosquitto/mosquitto.conf',
]


def include(archive, file, name):
    if file.is_symlink() or not file.is_file():
        raise ValueError(f'not a regular file: {file}')
    info = archive.gettarinfo(str(file), arcname='growboss-pi/' + name)
    info.uid = info.gid = info.mtime = 0
    info.uname = info.gname = ''
    info.mode = 0o755 if name in executables else 0o644
    with file.open('rb') as data:
        archive.addfile(info, data)


def runtime_paths():
    paths = ['README.md', 'src/tomato.json', 'src/control.sql', 'src/provision.sql', 'src/schema.sql',
             'web/dist/index.html', 'web/dist/app.js', 'web/dist/app.js.gz',
             'web/dist/app.css', 'web/dist/app.css.gz', 'docker/compose.yaml', 'docker/Dockerfile',
             'docker/Dockerfile.dockerignore', 'docker/README.md', 'docker/init-env.py',
             'docker/data/.keep']
    for name in ['tomato', 'basil', 'chili', 'plant']:
        paths.append(f'web/dist/plants/{name}.webp')
    paths.extend(['deploy/credentials.py', 'deploy/host_request.py', 'deploy/ingress.py',
                  'deploy/test_deploy.py'])
    for unit in ['credentials.service', 'host.socket', 'host@.service', 'mqtt.service',
                 'nodes.path', 'nodes.service']:
        paths.append('deploy/units/growboss-pi-' + unit)
    paths.append('deploy/units/growboss-pi.service')
    paths.extend(['deploy/README.md', 'deploy/mosquitto.conf', 'deploy/install.sh',
                  'migration/README.md', 'migration/export.sql', 'migration/migrate.py',
                  'migration/test_migrate.py'])
    return paths


def package(abi, filename):
    binary = target / targets[abi] / 'release' / 'growboss-pi'
    with filename.open('wb') as file, gzip.GzipFile(
            filename='', fileobj=file, mode='wb', mtime=0, compresslevel=6) as zipped:
        with tarfile.open(fileobj=zipped, mode='w|') as archive:
            include(archive, binary, 'growboss-pi')
            include(archive, base.parent / 'apps/api/prisma/schema.prisma', 'migration/schema.prisma')
            for path in runtime_paths():
                include(archive, base / path, path)
            for path in originals:
                include(archive, base.parent / path, path)
    checksum = sha256()
    with filename.open('rb') as file:
        for chunk in iter(lambda: file.read(65536), b''):
            checksum.update(chunk)
    return checksum.hexdigest()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('abi', nargs='?', choices=['all', *targets], default='all',
                        help='all builds both Raspberry Pi architectures')
    abi = parser.parse_args().abi
    selected = ('arm64', 'armv7') if abi == 'all' else (abi,)
    release.mkdir(exist_ok=True, parents=True)
    # Stage on the destination filesystem. A missing input must never truncate
    # a previous release. Publish the checksum list last, for this run only.
    with TemporaryDirectory(dir=release) as tmp:
        files = {key: Path(tmp) / f'growboss-pi-{key}.tar.gz' for key in selected}
        hashes = [f'{package(key, path)}  {path.name}\n' for key, path in files.items()]
        manifest = Path(tmp) / 'SHA256SUMS'
        manifest.write_text(''.join(hashes))
        for path in [*files.values(), manifest]:
            path.replace(release / path.name)
        print(f'{release}/SHA256SUMS')
        print(''.join(hashes), end='')
