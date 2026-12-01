"""Package the generated STruC++ sources for OpenPLC v4's authenticated upload API."""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parent
with ZipFile(root / "program.zip", "w", compression=ZIP_DEFLATED) as archive:
    for path in sorted((root / "generated").rglob("*")):
        if path.is_file():
            archive.write(path, path.relative_to(root / "generated"))
print("Created plc/program.zip")
