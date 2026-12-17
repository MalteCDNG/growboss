#!/usr/bin/env python3
"""Read the line-oriented output of export.sql and publish a new SQLite file."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile

SRC = Path(__file__).resolve().parents[1] / "src"
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
MAX_LINE = 128 * 1024
KEY = re.compile(r"[A-Za-z0-9_-]{1,64}")
# Names never come from the input stream. Columns omitted here use schema defaults.
COLUMNS = {
    "profiles": "key,definition,archived_at",
    "nodes": "id,node_key,display_name,firmware_version,last_seen_at,capabilities,board,hardware,archived_at,status",
    "devices": "id,node_id,device_key,type,category,name,metadata,enabled",
    "plants": "id,name,species,profile_key,node_id,archived_at",
    "irrigation": "id,command_id,plant_id,node_id,requested_ml,actual_ml,source,status,started_at,sent_at,completed_at,max_duration_seconds,expires_at,rule_id",
    "schedules": "id,plant_id,start_time,end_time,brightness_percent,timezone,updated_at,enabled",
    "rules": "id,plant_id,name,threshold,amount_ml,cooldown_seconds,last_triggered_at,created_at,updated_at,enabled",
    "audit": "id,timestamp,module,event,plant_id,node_id,command_id,rule_id,details",
    "builds": "id,request_id,node_id,board,request_kind,created_at,finished_at,status,error_message",
    "setup": "completed_at,id",
    "readings": "id,timestamp,node_id,device_id,measurement,value,unit",
}
INSERT = {
    table: f"INSERT INTO {table}({columns}) VALUES (?{',?' * columns.count(',')})"
    for table, columns in COLUMNS.items()
}
AUDIT_FIELDS = {
    "amountMl", "maxDurationSeconds", "reason", "code", "success", "actualMl",
    "on", "brightnessPercent", "source", "buildId", "board", "kind",
}


def ms(raw):
    if raw is None:
        return None
    # PostgreSQL emits ISO timestamps with a UTC offset. Avoid float rounding.
    date = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    delta = date - EPOCH
    return (delta.days * 86400 + delta.seconds) * 1000 + delta.microseconds // 1000


def encode(value):
    return json.dumps(value, separators=(",", ":"), allow_nan=False, ensure_ascii=False)


def require(condition):
    if not condition:
        raise ValueError("Invalid export")


def convert(table, row):
    """Transform one row. No actuator, sensor, schedule or rule is enabled on import."""
    if table == "profiles":
        key, profile, archived = row
        require(KEY.fullmatch(key) and profile["key"] == key)
        require(key != "tomato" or archived is None)
        require(set(profile) <= {"key", "name", "irrigation", "climate", "lighting"})
        limits = profile["irrigation"]["limits"]
        cycle, daily, pause = (limits[k] for k in ("maxPerCycleMl", "maxPerDayMl", "minimumIntervalMinutes"))
        require(all(type(n) is int for n in (cycle, daily, pause)))
        require(1 <= cycle <= 1000 and cycle <= daily < 2**32 and 1 <= pause < 2**32)
        return key, encode(profile), ms(archived)
    if table == "nodes":
        ident, key, name, firmware, seen, caps, board, hardware, archived = row
        require(KEY.fullmatch(key) and isinstance(caps, list))
        if hardware is not None:
            require(set(hardware) == {"soil", "tank", "pump", "light"})
        return (ident, key, name, firmware, ms(seen), encode(caps), board,
                None if hardware is None else encode(hardware), ms(archived),
                "OFFLINE" if seen else "UNKNOWN")
    if table == "devices":
        ident, node, key, kind, category, name, calibration = row
        require(KEY.fullmatch(key) and category in {"SENSOR", "ACTUATOR"})
        metadata = {}
        if calibration is not None:
            require(type(calibration) in (float, int) and 0 < calibration <= 1000)
            metadata["calibrationMlPerSecond"] = calibration
        return ident, node, key, kind, category, name, encode(metadata), 0
    if table == "plants":
        ident, name, species, key, node, archived = row
        return ident, name, species, key, node, ms(archived)
    if table == "irrigation":
        # Keep the original command, deadline and maximum debit even when delivery
        # was uncertain. The controller expires old commands without re-sending.
        require(len(row) == 14 and type(row[4]) in (int, float) and row[4] == int(row[4]))
        require(row[5] is None or (math.isfinite(row[5]) and row[5] >= 0))
        row[4] = int(row[4])
        for i in (8, 9, 10, 12):
            row[i] = ms(row[i])
        return row
    if table == "schedules":
        ident, plant, start, end, brightness, zone, updated = row
        return ident, plant, start, end, brightness, zone, ms(updated), 0
    if table == "rules":
        ident, plant, name, module, condition, action, cooldown, last, created, updated = row
        require(module == "irrigation" and condition["measurement"] == "soil_moisture")
        require(condition["operator"] == "lt" and action["type"] == "irrigation.dispense")
        require(type(action["amountMl"]) is int and type(condition["threshold"]) in (int, float))
        return (ident, plant, name, condition["threshold"], action["amountMl"], cooldown,
                ms(last), ms(created), ms(updated), 0)
    if table == "audit":
        ident, time, module, event, plant, node, command, rule, details = row
        safe = {k: v for k, v in details.items() if k in AUDIT_FIELDS and not isinstance(v, (list, dict))}
        return ident, ms(time), module, event, plant, node, command, rule, encode(safe)
    if table == "builds":
        ident, request, node, board, kind, created, finished = row
        # Keep managed ownership and idempotency keys but never offer an old ZIP.
        return (ident, request, node, board, kind, ms(created), ms(finished),
                "FAILED", "Archiv nicht importiert. Firmware bei Bedarf neu erstellen.")
    if table == "setup":
        (completed,) = row
        return ms(completed), 1
    if table == "readings":
        ident, time, node, device, measurement, value, unit = row
        require(type(value) in (int, float) and math.isfinite(value))
        return ident, ms(time), node, device, measurement, value, unit
    raise ValueError("Unknown table")


def import_stream(db, stream):
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA cache_size=-512")
    db.execute("PRAGMA temp_store=FILE")
    for schema in ("schema.sql", "control.sql", "provision.sql"):
        db.executescript((SRC / schema).read_text(encoding="utf-8"))
    db.execute("BEGIN")
    totals = dict.fromkeys(COLUMNS, 0)
    require(json.loads(stream.readline(MAX_LINE + 1)) == ["growboss-pi", 1])
    number = 1
    seeded = False
    while True:
        number += 1
        line = stream.readline(MAX_LINE + 1)
        try:
            require(0 < len(line) <= MAX_LINE)
            record = json.loads(line)
            require(isinstance(record, list) and len(record) >= 2)
            table, *row = record
            if table != "profiles" and not seeded:
                db.execute("INSERT OR IGNORE INTO profiles(key,definition) VALUES ('tomato',?)",
                           ((SRC / "tomato.json").read_text(encoding="utf-8"),))
                seeded = True
            if table == "counts":
                require(row == [totals])
                break
            db.execute(INSERT[table], convert(table, row))
            totals[table] += 1
        except (ValueError, KeyError, TypeError, IndexError, AttributeError, OverflowError,
                RecursionError, sqlite3.Error) as error:
            raise ValueError(f"Unvollständige oder ungültige Daten in Zeile {number}.") from error
    require(json.loads(stream.readline(MAX_LINE + 1)) == ["complete"] and stream.read(1) == b"")
    require(db.execute("""SELECT 1 FROM plants p JOIN profiles f ON p.profile_key=f.key
                           LEFT JOIN nodes n ON p.node_id=n.id
                           WHERE p.archived_at IS NULL AND (f.archived_at IS NOT NULL
                           OR n.archived_at IS NOT NULL) LIMIT 1""").fetchone() is None)
    require(db.execute("PRAGMA quick_check").fetchone() == ("ok",))
    db.commit()
    return totals


def migrate(stream, target):
    # Work on the same filesystem and link only the fully closed, verified DB.
    # Hard-linking fails atomically if another writer has claimed the target.
    def unused():
        if any(os.path.lexists(str(target) + s) for s in ("", "-journal", "-wal", "-shm")):
            raise FileExistsError("Zieldatei oder SQLite-Begleitdatei existiert bereits.")
    unused()
    with tempfile.TemporaryDirectory(prefix=".growboss-", dir=target.parent) as tmp:
        work = Path(tmp) / "import.sqlite"
        work.touch(mode=0o600)
        with closing(sqlite3.connect(work)) as db:
            totals = import_stream(db, stream)
        unused()
        os.link(work, target)
    return totals


def main():
    parser = argparse.ArgumentParser(description="Growboss-Export von stdin in eine neue SQLite-Datei übernehmen.")
    parser.add_argument("ziel", type=Path)
    target = parser.parse_args().ziel
    try:
        counts = migrate(sys.stdin.buffer, target)
    except FileExistsError:
        parser.exit(1, "Das Ziel ist bereits belegt. Eine neue Datei wählen.\n")
    except (OSError, sqlite3.Error, ValueError, RecursionError) as error:
        # Never include input records or database exceptions in log output.
        reason = str(error) if str(error).startswith("Unvollständige oder ungültige Daten") else "Export, Dateisystem und freien Platz prüfen."
        parser.exit(1, f"Import abgebrochen. {reason}\n")
    print(f"{counts['plants']} Pflanzen, {counts['nodes']} Nodes, "
          f"{counts['readings']} Messwerte, {counts['irrigation']} Bewässerungsereignisse importiert.")
    print("Alle Geräte, Regeln und Lichtpläne sind deaktiviert.")


if __name__ == "__main__":
    main()
