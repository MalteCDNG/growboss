"""Offline checks for the original Compose stack's image boundaries."""
from fnmatch import fnmatchcase
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
DOCKER = ROOT / 'infrastructure/docker'
APPS = {'api': 'apps/api', 'web': 'apps/web', 'simulator': 'tools/node-simulator'}


class Images(unittest.TestCase):
    def test_api_startup_commands_survive_production_install(self):
        manifest = json.loads((ROOT / 'apps/api/package.json').read_text())
        entrypoint = (DOCKER / 'api-entrypoint.sh').read_text()
        commands = set(re.findall(r'apps/api/node_modules/\.bin/([\w-]+)', entrypoint))
        self.assertEqual(commands, {'prisma', 'tsx'})
        self.assertTrue(commands <= manifest['dependencies'].keys())
        self.assertEqual(manifest['dependencies']['prisma'], manifest['dependencies']['@prisma/client'])

    def test_scoped_frozen_dependencies_before_source(self):
        manager = json.loads((ROOT / 'package.json').read_text())['packageManager']
        for name, folder in APPS.items():
            with self.subTest(image=name):
                manifest = json.loads((ROOT / folder / 'package.json').read_text())
                recipe = (DOCKER / f'{name}.Dockerfile').read_text()
                install = f"pnpm --filter {manifest['name']}... install"
                self.assertIn(manager, recipe)
                self.assertLess(recipe.index(f'COPY {folder}/package.json'), recipe.index(install))
                self.assertLess(recipe.rindex(install), recipe.index(f'COPY {folder}/src'))
                self.assertNotRegex(recipe, r'(?m)^COPY \. ')
                for line in recipe.splitlines():
                    if install in line:
                        self.assertIn('--ignore-scripts', line)
                        self.assertIn('--frozen-lockfile', line)
                if name != 'web':
                    self.assertIn(install + ' --prod', recipe)
                    runtime = recipe.split(' AS runtime\n')[-1]
                    self.assertIn('COPY --from=production ', runtime)
                    self.assertNotIn('/app/node_modules', runtime)

    def test_build_contexts_deny_private_and_unrelated_paths(self):
        recipes = [DOCKER / f'{name}.Dockerfile' for name in (*APPS, 'mosquitto')]
        recipes.append(ROOT / 'tools/container-monitor/Dockerfile')
        for recipe in recipes:
            with self.subTest(image=recipe.name):
                rules = Path(str(recipe) + '.dockerignore').read_text().splitlines()
                self.assertEqual(rules[0], '**')
                # A Dockerfile-specific ignore list replaces the repository-wide one.
                # Reject broad exceptions even if a later rule tries to narrow them.
                allowed = [rule[1:] for rule in rules if rule.startswith('!')]
                for path in ('.env', '.git/config', '.runtime/host-agent/token', 'apps/api/.env',
                             'apps/web/.env.production', 'infrastructure/mosquitto/nodes/GB-01',
                             'pi/growboss.sqlite', 'pi/target/release/growboss-pi',
                             'firmware/main/growboss.c'):
                    self.assertFalse(any(fnmatchcase(path, rule) for rule in allowed), path)


if __name__ == '__main__':
    unittest.main()
