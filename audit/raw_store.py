import re

MB = 1_000_000
FILE_HASH = re.compile(r"[0-9a-f]{64}")


def stored_path(store, entry):
    file_hash = entry["file_hash"]
    if not FILE_HASH.fullmatch(file_hash):
        raise SystemExit(f"{entry['name']}: the file hash in the manifest is not 64 hex characters: {file_hash!r}")
    return store / file_hash[:2] / file_hash


def quoted(path):
    return path.as_posix().replace("'", "''")


def checked_members(archive, names, most_bytes):
    found = [archive.getinfo(name) for name in names]
    size = sum(member.file_size for member in found)
    if size > most_bytes:
        raise SystemExit(f"{archive.filename}: {', '.join(names)} would unpack to {size} bytes, the limit is {most_bytes}")
    return found
