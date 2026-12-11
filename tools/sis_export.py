"""
Marvel Autocare: find and export the old SIS POS data from the old PC's drive.

Run this on your own laptop with the old drive plugged in (SATA-to-USB adapter).
It only READS the old drive. Everything it writes goes to the output folder.

    python sis_export.py E:\\ C:\\marvel_sis_export

It makes three things in the output folder:
  1. scan_report.csv        every file on the drive that looks like data (name, size, date)
  2. tables\\...csv         each table it could open, saved as CSV (CUSTOMER DATA: keep private)
  3. structure_summary.txt  table names, row counts and column names only, no customer
                            details. This is the file to send to Claude so the import can be
                            mapped exactly.

Optional helpers (the script tells you if one is needed):
    python -m pip install access-parser dbfread openpyxl
"""
import csv
import datetime as dt
import os
import sqlite3
import sys
from pathlib import Path

DATA_EXT = {
    '.mdb': 'Microsoft Access', '.accdb': 'Microsoft Access',
    '.mdf': 'SQL Server data', '.ldf': 'SQL Server log', '.bak': 'Backup (often SQL Server)',
    '.fdb': 'Firebird', '.gdb': 'Firebird/InterBase', '.ib': 'InterBase',
    '.db': 'Database (often SQLite)', '.sqlite': 'SQLite', '.sqlite3': 'SQLite', '.db3': 'SQLite', '.s3db': 'SQLite',
    '.sdf': 'SQL Server Compact', '.dbf': 'dBase/FoxPro', '.cdx': 'FoxPro index',
    '.frm': 'MySQL table definition', '.ibd': 'MySQL InnoDB table', '.myd': 'MySQL MyISAM data',
    '.csv': 'CSV', '.xls': 'Excel', '.xlsx': 'Excel', '.json': 'JSON', '.xml': 'XML',
}
SKIP_DIRS = {'windows', '$recycle.bin', 'system volume information', 'recovery', 'msocache',
             'perflogs', 'intel', 'amd', 'nvidia', 'drivers', 'winsxs', 'microsoft.net', 'windowsapps'}
NOISE = ('\\microsoft\\', '\\google\\chrome\\', '\\mozilla\\', '\\edge\\', '\\windows defender', '\\packages\\',
         '\\common files\\', '\\windowspowershell\\', '\\nuget\\', '\\npm-cache\\', '\\pip\\', '\\python')
MIN_SIZE = {'.json': 20_000, '.xml': 20_000, '.csv': 200, '.db': 8_000}


def human(n):
    for unit in ('B', 'KB', 'MB', 'GB'):
        if n < 1024:
            return f'{n:.0f} {unit}'
        n /= 1024
    return f'{n:.1f} TB'


def scan(src: Path):
    found = []
    for root, dirs, files in os.walk(src, onerror=lambda e: None):
        dirs[:] = [d for d in dirs if d.lower() not in SKIP_DIRS]
        low_root = root.lower() + '\\'
        if any(n in low_root.replace('/', '\\') for n in NOISE):
            continue
        for f in files:
            ext = os.path.splitext(f)[1].lower()
            if ext not in DATA_EXT:
                continue
            p = Path(root) / f
            try:
                st = p.stat()
            except OSError:
                continue
            if st.st_size < MIN_SIZE.get(ext, 1):
                continue
            found.append((p, ext, st.st_size, dt.datetime.fromtimestamp(st.st_mtime)))
    found.sort(key=lambda x: (x[1] not in ('.mdb', '.accdb', '.mdf', '.fdb', '.sqlite', '.db', '.dbf'), -x[2]))
    return found


def safe(name):
    return ''.join(c if c.isalnum() or c in '-_.' else '_' for c in name)[:80]


def write_csv(path: Path, header, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with open(path, 'w', newline='', encoding='utf-8-sig') as fh:
        w = csv.writer(fh)
        w.writerow(header)
        for r in rows:
            w.writerow(['' if v is None else v for v in r])
            n += 1
    return n


def export_sqlite(p, out, summary):
    con = sqlite3.connect(f'file:{p}?mode=ro', uri=True)
    try:
        tables = [r[0] for r in con.execute("select name from sqlite_master where type='table' and name not like 'sqlite_%'")]
    except sqlite3.DatabaseError:
        con.close()
        return False
    for t in tables:
        cur = con.execute(f'select * from "{t}"')
        cols = [d[0] for d in cur.description]
        n = write_csv(out / safe(p.stem) / f'{safe(t)}.csv', cols, cur)
        summary.append((p, t, n, cols))
    con.close()
    return True


def export_access(p, out, summary):
    try:
        from access_parser import AccessParser
    except ImportError:
        return 'needs: python -m pip install access-parser'
    db = AccessParser(str(p))
    for t in db.catalog:
        if t.startswith('MSys'):
            continue
        try:
            data = db.parse_table(t)
        except Exception as e:  # damaged or unsupported table
            summary.append((p, t, -1, [f'could not read: {e}']))
            continue
        cols = list(data.keys())
        rows = zip(*[data[c] for c in cols]) if cols else []
        n = write_csv(out / safe(p.stem) / f'{safe(t)}.csv', cols, rows)
        summary.append((p, t, n, cols))
    return True


def export_dbf(p, out, summary):
    try:
        from dbfread import DBF
    except ImportError:
        return 'needs: python -m pip install dbfread'
    table = DBF(str(p), load=False, ignore_missing_memofile=True, char_decode_errors='replace')
    cols = table.field_names
    n = write_csv(out / 'dbf' / f'{safe(p.stem)}.csv', cols, ([rec[c] for c in cols] for rec in table))
    summary.append((p, p.stem, n, cols))
    return True


def export_excel(p, out, summary):
    if p.suffix.lower() == '.xls':
        return 'old .xls: open it in Excel and Save As .xlsx or .csv'
    try:
        import openpyxl
    except ImportError:
        return 'needs: python -m pip install openpyxl'
    wb = openpyxl.load_workbook(p, read_only=True, data_only=True)
    for ws in wb.worksheets:
        it = ws.iter_rows(values_only=True)
        header = next(it, None)
        if not header:
            continue
        cols = [str(h) if h is not None else '' for h in header]
        n = write_csv(out / safe(p.stem) / f'{safe(ws.title)}.csv', cols, it)
        summary.append((p, ws.title, n, cols))
    return True


def export_csv(p, out, summary):
    with open(p, newline='', encoding='utf-8-sig', errors='replace') as fh:
        rows = list(csv.reader(fh))
    if not rows:
        return False
    n = write_csv(out / 'csv' / f'{safe(p.stem)}.csv', rows[0], rows[1:])
    summary.append((p, p.name, n, rows[0]))
    return True


ADVICE = {
    '.mdf': 'SQL Server: install the free SQL Server Express and SQL Server Management Studio, attach this .mdf (with its .ldf), then export the tables to CSV. Or tell Claude the file name and size first.',
    '.ldf': 'SQL Server log file, goes with the .mdf. Copy both together.',
    '.bak': 'Backup file. If it is SQL Server, restore it in SQL Server Express, then export.',
    '.fdb': 'Firebird: install Firebird 3 and use FlameRobin or IBExpert to open it and export to CSV.',
    '.gdb': 'Firebird/InterBase: same as .fdb.',
    '.sdf': 'SQL Server Compact: open with CompactView or LINQPad and export.',
    '.frm': 'MySQL data folder: copy the whole MySQL "data" folder; it needs a MySQL server of the same version to read.',
    '.ibd': 'MySQL data folder: see .frm.',
    '.myd': 'MySQL data folder: see .frm.',
}


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    if not src.exists():
        sys.exit(f'Cannot find {src}. Check the drive letter in File Explorer.')
    if out.resolve().is_relative_to(src.resolve()):
        sys.exit('Choose an output folder on your laptop, not on the old drive.')
    out.mkdir(parents=True, exist_ok=True)

    print(f'Scanning {src} (this can take a few minutes)...')
    found = scan(src)
    with open(out / 'scan_report.csv', 'w', newline='', encoding='utf-8-sig') as fh:
        w = csv.writer(fh)
        w.writerow(['path', 'kind', 'size', 'modified'])
        for p, ext, size, mtime in found:
            w.writerow([str(p), DATA_EXT[ext], human(size), mtime.strftime('%Y-%m-%d %H:%M')])
    print(f'Found {len(found)} data-looking files. List saved to scan_report.csv')

    summary, notes = [], []
    tables_dir = out / 'tables'
    for p, ext, size, mtime in found:
        try:
            if ext in ('.sqlite', '.sqlite3', '.db3', '.s3db', '.db'):
                r = export_sqlite(p, tables_dir, summary)
            elif ext in ('.mdb', '.accdb'):
                r = export_access(p, tables_dir, summary)
            elif ext == '.dbf':
                r = export_dbf(p, tables_dir, summary)
            elif ext in ('.xls', '.xlsx'):
                r = export_excel(p, tables_dir, summary)
            elif ext == '.csv':
                r = export_csv(p, tables_dir, summary)
            else:
                r = ADVICE.get(ext)
            if isinstance(r, str):
                notes.append(f'{p}: {r}')
        except Exception as e:
            notes.append(f'{p}: could not open ({e.__class__.__name__}: {e})')

    with open(out / 'structure_summary.txt', 'w', encoding='utf-8') as fh:
        fh.write('Marvel Autocare: old SIS data structure (no customer details in this file)\n')
        fh.write(f'Scanned {src} on {dt.datetime.now():%Y-%m-%d %H:%M}\n\n')
        fh.write('Biggest data files found:\n')
        for p, ext, size, mtime in found[:40]:
            fh.write(f'  {human(size):>8}  {mtime:%Y-%m-%d}  {DATA_EXT[ext]:<26} {p}\n')
        fh.write('\nTables exported (rows, then column names):\n')
        for p, t, n, cols in summary:
            fh.write(f'\n[{p.name}] {t}: {n if n >= 0 else "?"} rows\n    ' + ', '.join(map(str, cols)) + '\n')
        if notes:
            fh.write('\nNeeds another step:\n' + ''.join(f'  - {n}\n' for n in notes))
    print(f'Exported {len(summary)} tables to {tables_dir}')
    print(f'Send {out / "structure_summary.txt"} to Claude (it has no customer details).')
    print('Keep the tables folder private: it has customer names and phone numbers.')
    if notes:
        print('\nSome files need another step, see the end of structure_summary.txt')


if __name__ == '__main__':
    main()
