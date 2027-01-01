"""Build a static, content-addressed list of public BINs for GitHub Pages."""
import hashlib
import json
import re
import shutil
from pathlib import Path


def target(parts, header):
    directory = parts[0].lower() if len(parts) > 1 else ''
    if directory in ('esp32', 'bw16'):
        return directory
    if header[:8] in (bytes.fromhex('999996963fcc66fc'), b'81958711'):
        return 'bw16'
    if header[:1] == b'\xe9':
        return 'esp32'
    return 'other'


def description(path):
    note = path.with_suffix('.txt')
    if note.is_symlink() or not note.is_file():
        return ''
    with note.open(encoding='utf-8-sig', errors='replace') as stream:
        return stream.read(2000).strip()


def build(source, destination):
    # Use digest paths so arbitrary filenames are never served as HTML, and
    # replacing a BIN under its original name cannot return a cached old file.
    output = destination / 'firmware'
    if output.exists():
        shutil.rmtree(output)
    output.mkdir(parents=True)
    records = []
    for path in sorted(source.rglob('*'), key=lambda p: p.as_posix().casefold()):
        rel = path.relative_to(source)
        if (path.suffix.lower() != '.bin' or not path.is_file() or path.is_symlink()
                or any(part.startswith('.') for part in rel.parts)):
            continue
        with path.open('rb') as stream:
            header = stream.read(128)
            if not header or header.startswith(b'version https://git-lfs.github.com/spec/'):
                print(f'Skipping empty BIN or Git LFS pointer: {rel}')
                continue
            stream.seek(0)
            digest = hashlib.file_digest(stream, 'sha256').hexdigest()
        board = target(rel.parts, header)
        parts = rel.parts[1:] if rel.parts[0].lower() in ('esp32', 'bw16') else rel.parts
        prefix = re.match(r'^(0x[0-9a-f]{1,8})[-_ .]', path.name, re.IGNORECASE)
        offset = int(prefix[1], 16) if prefix and board == 'esp32' else None
        records.append({
            'name': path.name,
            'description': description(path),
            'group': '/'.join(parts[:-1]),
            'board': board,
            'size': path.stat().st_size,
            'sha256': digest,
            'offset': offset,
        })
        shutil.copyfile(path, output / (digest + '.bin'))
    (output / 'index.json').write_text(json.dumps(records, ensure_ascii=False, indent=2) + '\n',
                                       encoding='utf-8')
    return records


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    files = build(root / 'firmware', root / 'dist')
    print(f'Published {len(files)} firmware files in dist/firmware')
