MB = 1_000_000


def checked_members(archive, names, most_bytes):
    found = [archive.getinfo(name) for name in names]
    size = sum(member.file_size for member in found)
    if size > most_bytes:
        raise SystemExit(f"{archive.filename}: {', '.join(names)} would unpack to {size} bytes, the limit is {most_bytes}")
    return found
