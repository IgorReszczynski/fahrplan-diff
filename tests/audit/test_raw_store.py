import importlib.util
import re
import struct
import zipfile
from pathlib import Path

import duckdb
import pytest

SCRIPT = Path(__file__).parents[2] / "audit" / "raw_store.py"
spec = importlib.util.spec_from_file_location("raw_store", SCRIPT)
raw_store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(raw_store)


def packed(path, **contents):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, size in contents.items():
            archive.writestr(name, bytes(size))
    return path


def test_the_limit_counts_all_wanted_members_together_and_names_the_file(tmp_path):
    with zipfile.ZipFile(packed(tmp_path / "feed.zip", trips=600, stops=400, shapes=5000)) as archive:
        assert [member.filename for member in raw_store.checked_members(archive, ["trips", "stops"], 1000)] == ["trips", "stops"]
        with pytest.raises(SystemExit, match=re.escape(f"{archive.filename}: trips, stops would unpack to 1000 bytes, the limit is 999")):
            raw_store.checked_members(archive, ["trips", "stops"], 999)


def test_a_member_that_states_a_smaller_size_never_unpacks_to_more(tmp_path):
    path = packed(tmp_path / "feed.zip", trips=5_000_000)
    content = path.read_bytes()
    size = struct.pack("<I", 5_000_000)
    assert content.count(size) == 2
    path.write_bytes(content.replace(size, struct.pack("<I", 100)))
    with zipfile.ZipFile(path) as archive:
        [member] = raw_store.checked_members(archive, ["trips"], 1000)
        with pytest.raises(zipfile.BadZipFile):
            archive.extract(member, tmp_path / "out")
    assert (tmp_path / "out" / "trips").stat().st_size <= 100


def test_only_64_hex_characters_lead_to_a_stored_file(tmp_path):
    assert raw_store.stored_path(tmp_path, {"name": "a", "file_hash": "ab" * 32}) == tmp_path / "ab" / ("ab" * 32)
    for wrong in ("../../private", "ab" * 31 + "zz", "ab" * 32 + "\n", "AB" * 32, "ab" * 33, ""):
        with pytest.raises(SystemExit, match="feed.zip: the file hash in the manifest is not 64 hex"):
            raw_store.stored_path(tmp_path, {"name": "feed.zip", "file_hash": wrong})


def test_a_folder_with_an_apostrophe_stays_one_text_in_sql(tmp_path):
    folder = tmp_path / "x' OR 'a'='a"
    with duckdb.connect() as con:
        assert con.execute(f"SELECT '{raw_store.quoted(folder)}'").fetchone() == (folder.as_posix(),)
