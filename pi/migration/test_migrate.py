from contextlib import closing
import io
import json
from pathlib import Path
import re
import sqlite3
import tempfile
import unittest

import migrate


STAMP = "2026-11-02T03:04:05.321+01:00"
EPOCH_MS = 1793585045321


def sample():
    return [
        ["nodes", "n", "GB-01", "Beet", "1.1", STAMP, ["irrigation.pump"], "esp32", None, None],
        ["devices", "d", "n", "tank", "irrigation.water_level", "SENSOR", "Tank", None],
        ["devices", "p", "n", "pump", "irrigation.pump", "ACTUATOR", "Pumpe", 8.5],
        ["plants", "plant", "Tomate #1", "Tomate", "tomato", "n", None],
        ["irrigation", "i", "cmd", "plant", "n", 50.0, None, "MANUAL", "SENT",
         STAMP, STAMP, None, 45, STAMP, None],
        ["irrigation", "old", "old-cmd", "plant", "n", 100, 110.25, "MANUAL", "FAILED",
         STAMP, STAMP, STAMP, 45, STAMP, None],
        ["schedules", "l", "plant", "21:00", "05:00", 80, "Europe/Berlin", STAMP],
        ["rules", "r", "plant", "Automatik", "irrigation",
         {"measurement": "soil_moisture", "operator": "lt", "threshold": 31.5},
         {"type": "irrigation.dispense", "amountMl": 100}, 9000, STAMP, STAMP, STAMP],
        ["audit", "a", STAMP, "irrigation", "action.planned", "plant", "n", "cmd", "r",
         {"amountMl": 50, "password": "do-not-store"}],
        ["builds", "b", "request", "n", "esp32", "PROVISION", STAMP, None],
        ["setup", STAMP],
        ["readings", "m", STAMP, "n", "d", "water_level", 62.7, "percent"],
    ]


def export(rows):
    counts = dict.fromkeys(migrate.COLUMNS, 0)
    for row in rows:
        counts[row[0]] += 1
    return b"".join((json.dumps(item) + "\n").encode() for item in
                    [["growboss-pi", 1], *rows, ["counts", counts], ["complete"]])


class ImportTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.target = Path(temp.name) / "new.sqlite"

    def test_import_preserves_reservations_and_disables_devices(self):
        totals = migrate.migrate(io.BytesIO(export(sample())), self.target)
        self.assertEqual(totals["devices"], 2)
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(b"do-not-store", self.target.read_bytes())
        with closing(sqlite3.connect(self.target)) as db:
            def row(query):
                return db.execute(query).fetchone()
            self.assertEqual(row("SELECT status,last_seen_at FROM nodes"), ("OFFLINE", EPOCH_MS))
            self.assertEqual(row("SELECT completed_at FROM setup WHERE id=1"), (EPOCH_MS,))
            self.assertEqual(row("SELECT timestamp,value FROM readings"), (EPOCH_MS, 62.7))
            for table in ("devices", "schedules", "rules"):
                self.assertEqual(row(f"SELECT max(enabled) FROM {table}"), (0,))
            self.assertEqual(row("SELECT status,request_kind FROM builds"), ("FAILED", "PROVISION"))
            self.assertEqual(row("SELECT count(*) FROM lights"), (0,))
            self.assertEqual(row("SELECT status,expires_at FROM irrigation WHERE command_id='cmd'"),
                             ("SENT", EPOCH_MS))
            self.assertEqual(row("SELECT total(max(requested_ml,coalesce(actual_ml,0))) FROM irrigation"),
                             (160.25,))
            self.assertEqual(row("SELECT threshold,last_triggered_at FROM rules"), (31.5, EPOCH_MS))
            self.assertEqual(json.loads(row("SELECT metadata FROM devices WHERE id='p'")[0]),
                             {"calibrationMlPerSecond": 8.5})
            self.assertEqual(json.loads(row("SELECT details FROM audit")[0]), {"amountMl": 50})
            self.assertEqual(row("PRAGMA foreign_key_check"), None)

    def test_archived_and_overridden_profiles(self):
        tomato = json.loads((migrate.SRC / "tomato.json").read_text())
        tomato["irrigation"]["limits"]["maxPerDayMl"] = 790
        archive = dict(tomato, key="previous")
        payload = export([["profiles", "tomato", tomato, None], ["profiles", "previous", archive, STAMP],
                          ["plants", "id", "Archiv", "Tomate", "previous", None, STAMP]])
        migrate.migrate(io.BytesIO(payload), self.target)
        with closing(sqlite3.connect(self.target)) as db:
            stored = db.execute("SELECT definition FROM profiles WHERE key='tomato'").fetchone()[0]
            self.assertEqual(json.loads(stored), tomato)
            self.assertEqual(db.execute("SELECT archived_at FROM plants").fetchone(), (EPOCH_MS,))

    def test_export_is_complete_and_matches_the_prisma_schema(self):
        source = Path(__file__).with_name("schema.prisma")
        if not source.exists():
            source = migrate.SRC.parents[1] / "apps/api/prisma/schema.prisma"
        schema = source.read_text()
        sql = Path(__file__).with_name("export.sql").read_text()
        self.assertIn("REPEATABLE READ READ ONLY", sql)
        self.assertIn("FETCH_COUNT", sql)
        self.assertNotIn("errorMessage", sql)
        self.assertNotIn("password", sql.lower())
        queries = re.findall(r"""SELECT json_build_array\('([a-z]+)', ([^()]*)\)\s+FROM public\."(\w+)""", sql)
        self.assertEqual({name for name, _, _ in queries}, migrate.COLUMNS.keys())
        for table, fields, model in queries:
            definition = re.search(r"model " + model + r" \{(.*?)\n\}", schema, re.S).group(1)
            for column in fields.split(","):
                key = column.strip().split("->")[0].strip('"')
                self.assertRegex(definition, r"\n  " + key + r" ")
            self.assertIn(f"'{table}', (SELECT count(*) FROM public.\"{model}\"", sql)

    def test_bad_exports_leave_no_file(self):
        good = export(sample())
        invalid = [
            b"", good[:-14], good + b"extra", good.replace(b'"readings": 1', b'"readings": 2'),
            good.replace(b'"irrigation.dispense"', b'"future.action"'),
            good.replace(b'"SENT"', b'"BAD"'), good.replace(b'"GB-01"', b'"../secret"'),
            export(sample()[1:]), export(sample() + [sample()[-1]]),
            export([["plants", "p", "Ungültig", "Art", "missing", None, None]]),
        ]
        for data in invalid:
            with self.subTest(data=data[:30]), self.assertRaises(ValueError):
                migrate.migrate(io.BytesIO(data), self.target)
            self.assertEqual(list(self.target.parent.iterdir()), [])

    def test_never_overwrites_a_database_or_wal(self):
        for suffix in ("", "-wal", "-shm", "-journal"):
            path = Path(str(self.target) + suffix)
            path.write_bytes(b"untouched")
            with self.assertRaises(FileExistsError):
                migrate.migrate(io.BytesIO(export([])), self.target)
            self.assertEqual(path.read_bytes(), b"untouched")
            path.unlink()

    def test_reads_only_bounded_lines(self):
        class Bounded(io.BytesIO):
            def readline(self, size=-1):
                if not 0 < size <= migrate.MAX_LINE + 1:
                    raise RuntimeError("unbounded readline")
                return super().readline(size)

            def read(self, size=-1):
                if size != 1:
                    raise RuntimeError("unbounded read")
                return super().read(size)
        migrate.migrate(Bounded(export(sample())), self.target)


if __name__ == "__main__":
    unittest.main()
