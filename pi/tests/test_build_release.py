"""Offline release checks. Stub the toolchain and exercise the real scripts in isolation."""
import hashlib
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tarfile
import tempfile
import unittest

PI = Path(__file__).resolve().parents[1]
PACKAGE = runpy.run_path(str(PI / 'package.py'))


class Release(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = root = Path(directory.name)
        self.pi = root / 'pi'
        self.out = root / 'output'
        self.target = root / 'artifacts'
        self.log = root / 'tools.log'
        self.env = dict(os.environ, PATH=f"{root}/bin:{os.environ['PATH']}", LOG=str(self.log),
                        CARGO_TARGET_DIR=str(self.target), GROWBOSS_RELEASE_DIR=str(self.out))
        self.env.pop('CARGO_BUILD_JOBS', None)
        self.env.pop('GOMAXPROCS', None)

        # Use the actual deployment files so the test catches incomplete checkouts.
        files = [*PACKAGE['originals'], 'apps/api/prisma/schema.prisma', 'pi/build-release.sh',
                 'pi/package.py', 'pi/web/build.mjs', 'pi/web/index.html', 'pi/web/app.tsx',
                 'pi/web/uuid.ts', 'pi/web/package.json', 'pi/web/package-lock.json',
                 'apps/web/package.json', 'apps/web/tsconfig.json', 'packages/tsconfig/base.json',
                 'packages/contracts/package.json', 'packages/contracts/tsconfig.json']
        files.extend('pi/' + name for name in PACKAGE['runtime_paths']() if not name.startswith('web/'))
        for name in files:
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(PI.parent / name, root / name)
        for folder in ['apps/web/src', 'apps/web/public/plants', 'packages/contracts/src', 'bin']:
            (root / folder).mkdir(parents=True, exist_ok=True)
        (self.pi / 'docker/.env').write_text('must stay private')
        self.tool('zig', 'exit 1')
        self.tool('rustup', 'echo "$*" >>"$LOG"')
        self.tool('cargo', '''
echo "jobs=$CARGO_BUILD_JOBS $*" >>"$LOG"
mkdir -p "$CARGO_TARGET_DIR/$5/release"
echo "$5" >"$CARGO_TARGET_DIR/$5/release/growboss-pi"''')
        self.tool('npm', 'echo "$1" >>"$LOG"; mkdir -p node_modules')
        self.tool('node', '''
if [ "$1" = -p ]; then echo test-node; exit; fi
echo "bundle $GOMAXPROCS" >>"$LOG"
mkdir -p dist/plants
for file in index.html app.js app.css app.js.gz app.css.gz; do echo "$file" >"dist/$file"; done
for plant in basil chili plant tomato; do echo "$plant" >"dist/plants/$plant.webp"; done''')

    def tool(self, name, body):
        path = self.root / 'bin' / name
        path.write_text('#!/bin/sh\nset -eu\n' + body + '\n')
        path.chmod(0o755)

    def build(self, *args):
        self.log.write_text('')
        run = subprocess.run([self.pi / 'build-release.sh', *args], env=self.env, cwd=self.root,
                             text=True, capture_output=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        return self.log.read_text().splitlines()

    def test_select_and_cache(self):
        log = self.build('armv7')
        self.assertIn('jobs=1 build --locked --release --target armv7-unknown-linux-musleabihf', log)
        self.assertNotIn('aarch64', str(log))
        self.assertIn('ci', log)
        self.assertIn('bundle 1', log)
        second = self.build('amd64')
        self.assertNotIn('ci', second)
        self.assertNotIn('bundle 1', second)
        self.assertIn('growboss-pi-amd64.tar.gz', (self.out / 'SHA256SUMS').read_text())
        self.assertNotIn('armv7', (self.out / 'SHA256SUMS').read_text())
        (self.root / 'apps/web/src/new.ts').touch()
        changed = self.build('amd64')
        self.assertIn('bundle 1', changed)
        self.assertNotIn('ci', changed)
        (self.pi / 'web/dist/app.js').write_text('stale')
        self.assertIn('bundle 1', self.build('arm64'))
        (self.pi / 'web/package-lock.json').write_text('{}')
        self.assertIn('ci', self.build('arm64'))
        self.assertIn('ci', self.build('--clean-web', 'arm64'))

    def test_default_archives_and_failure(self):
        self.build()
        original = (self.out / 'SHA256SUMS').read_text()
        self.assertEqual(len(original.splitlines()), 2)
        for arch in ['arm64', 'armv7']:
            path = self.out / f'growboss-pi-{arch}.tar.gz'
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            self.assertIn(f'{digest}  {path.name}\n', original)
            with tarfile.open(path) as archive:
                self.assertNotIn('growboss-pi/docker/.env', archive.getnames())
                for name in PACKAGE['executables']:
                    self.assertEqual(archive.getmember('growboss-pi/' + name).mode, 0o755)
                binary = archive.extractfile('growboss-pi/growboss-pi').read().decode().strip()
                self.assertEqual(binary, PACKAGE['targets'][arch])
        (self.pi / 'README.md').touch()
        self.build('--clean-web')
        self.assertEqual(original, (self.out / 'SHA256SUMS').read_text())
        (self.pi / 'README.md').write_text('new content')
        (self.target / PACKAGE['targets']['armv7'] / 'release/growboss-pi').unlink()
        failed = subprocess.run(['python3', self.pi / 'package.py'], env=self.env, capture_output=True)
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual(original, (self.out / 'SHA256SUMS').read_text())
        subprocess.run(['sha256sum', '-c', 'SHA256SUMS'], cwd=self.out, check=True, capture_output=True)


if __name__ == '__main__':
    unittest.main()
