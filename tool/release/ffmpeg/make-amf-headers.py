#!/usr/bin/env python3
"""Make a deterministic archive of only AMF's MIT licensed public headers."""
import pathlib
import sys
import tarfile

root = pathlib.Path(sys.argv[1])
paths = [root / "LICENSE.txt", *(root / "amf/public/include").rglob("*")]
with tarfile.open(sys.argv[2], "w", format=tarfile.USTAR_FORMAT) as archive:
    for path in sorted(paths):
        if not path.is_file() or path.is_symlink():
            continue
        name = "amf/" + (path.relative_to(root / "amf").as_posix()
                         if path != root / "LICENSE.txt" else "LICENSE.txt")
        data = tarfile.TarInfo(name)
        data.size = path.stat().st_size
        data.mode = 0o644
        with path.open("rb") as stream:
            archive.addfile(data, stream)
