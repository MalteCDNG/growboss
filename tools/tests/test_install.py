"""Prüft den Installer mit isolierten Projektdateien und Fake-Docker, ohne Hostwrites."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[2] / 'install.sh'

class InstallerTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='growboss installer ')
        self.root = Path(self.temp.name)
        shutil.copy2(SOURCE, self.root / 'install.sh')
        (self.root / 'tools').mkdir()
        (self.root / 'tools/init-env.mjs').write_text('// Fake init, never executed')
        (self.root / 'docker-compose.yml').write_text('services: {}')
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        self.log = self.root / 'commands'
        self.command('uname', '#!/bin/sh\ncase "$1" in -s) echo Darwin;; -m) echo arm64;; esac\n')
        self.command('docker', '''#!/bin/sh
printf '%s\\n' "$*" >> "$INSTALL_TEST_LOG"
if [ "$1" = info ] && [ "${INSTALL_TEST_DOWN:-}" = yes ]; then exit 1; fi
if [ "$1" = run ] && [ ! -f .env ]; then printf 'POSTGRES_PASSWORD=fixture-private\\n' > .env; fi
exit 0
''')
        self.env = {**os.environ, 'PATH': str(self.bin) + os.pathsep + os.environ['PATH'], 'INSTALL_TEST_LOG': str(self.log)}
    def tearDown(self):
        self.temp.cleanup()
    def command(self, name, text):
        path = self.bin / name
        path.write_text(text)
        path.chmod(0o755)
    def run_installer(self, *arguments):
        return subprocess.run(['sh', str(self.root / 'install.sh'), *arguments], cwd='/', env=self.env, capture_output=True, text=True)
    def test_keeps_configuration_and_only_starts_default_stack(self):
        config = self.root / '.env'
        config.write_text('POSTGRES_PASSWORD=preserved-private\n')
        result = self.run_installer('--skip-host')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(config.read_text(), 'POSTGRES_PASSWORD=preserved-private\n')
        self.assertEqual(config.stat().st_mode & 0o777, 0o600)
        commands = self.log.read_text()
        self.assertIn('compose config --quiet', commands)
        self.assertIn('compose up -d --build --wait', commands)
        self.assertNotIn('--profile simulator', commands)
        self.assertNotIn('preserved-private', result.stdout)
        self.assertNotIn('down', commands)
    def test_demo_is_explicit_and_init_works_without_host_node(self):
        result = self.run_installer('--skip-host', '--with-simulator')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.root / '.env').exists())
        self.assertIn('node:24-bookworm-slim node tools/init-env.mjs', self.log.read_text())
        self.assertIn('compose --profile simulator up', self.log.read_text())
    def test_daemon_failure_stops_before_configuration_or_stack_changes(self):
        self.env['INSTALL_TEST_DOWN'] = 'yes'
        result = self.run_installer('--skip-host')
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / '.env').exists())
        self.assertNotIn('compose up', self.log.read_text())
    def test_placeholder_aborts_before_start(self):
        (self.root / '.env').write_text('POSTGRES_PASSWORD=CHANGE_ME_DB\n')
        result = self.run_installer('--skip-host')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('compose up', self.log.read_text())
    def test_help_unknown_options_and_wrong_host_have_no_docker_side_effects(self):
        self.assertEqual(self.run_installer('--help').returncode, 0)
        self.assertNotEqual(self.run_installer('--unknown').returncode, 0)
        self.assertNotEqual(self.run_installer().returncode, 0)
        self.assertFalse(self.log.exists())

if __name__ == '__main__':
    unittest.main()
