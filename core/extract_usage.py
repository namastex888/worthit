#!/usr/bin/env python3
"""Per-host usage extractor: Claude Code, Codex, Antigravity, alex. Stdlib only, read-only.
Prints one JSON document to stdout. Usage: python3 extract_usage.py [days]
v3 (2026-11-12): codex login = creator_user_id|creator_account_id; codex long-context (>272K input) counted apart;
  claude meter log (claude-limits.jsonl from claude-limits-statusline.mjs) shipped as meter_readings.
v2 (accounts): every session/bucket carries a salted-hash account tag ('acct-xxxxxxxxxx'), never a raw id or email.
  claude : scan cache remembers the config dir's first-seen account and org tags for each transcript
  codex  : session_meta.creator_account_id (per session) + login of the CODEX_HOME the file lives in (auth.json tokens.account_id)
  agy    : 'applyAuthResult: email=' log lines, per log file (one process); a step gets the login of the files that name
           its conversation and span its time, or its root's only account; anything else stays unknown
Set USAGE_ACCT_SALT to the same value on every host so tags match across machines."""
import sys, os, stat, errno, json, time, socket, hashlib, re
from collections import defaultdict, Counter

import zlib
from urllib.parse import urlsplit
DAYS = int(sys.argv[1]) if len(sys.argv) > 1 else 45
H = os.path.expanduser('~')
NOW = time.time()
CUT_M = NOW - DAYS * 86400
CUT_TS = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(CUT_M))
HOST = socket.gethostname()
PROG = os.environ.get('WORTHIT_PROGRESS')
def prog(tool, i, n, f, how='read'):
    """One line per file, on stderr, so the caller can show a live bar and keep an audit log. @f = read now, @c = unchanged, taken from the cache."""
    if PROG: sys.stderr.write('%s\t%s\t%d\t%d\t%s\n' % ('@c' if how == 'cache' else '@f', tool, i, n, f))

def h64(s):
    return int.from_bytes(hashlib.blake2b(s.encode('utf-8', 'replace'), digest_size=8).digest(), 'big')

SALT = os.environ.get('USAGE_ACCT_SALT', 'usage-accounts-v2')
TZ_OFF_H = -time.timezone / 3600 if not time.localtime().tm_isdst else -time.altzone / 3600

def tag(x):
    """Salted short hash: stable across hosts with the same salt, not reversible to the id/email."""
    if not x or x in ('unknown', 'unattributed'): return x or 'unknown'
    return 'acct-' + hashlib.blake2b((SALT + '|' + str(x).strip().lower()).encode(), digest_size=5).hexdigest()

def error_class(error):
    if isinstance(error, PermissionError): return 'permission_denied'
    if 'locked' in str(error).lower(): return 'database_locked'
    if 'no such table' in str(error).lower(): return 'missing_table'
    return 'read_failed'


def failed(error=None, kind=None):
    errors[(reader, kind or error_class(error))] += 1


def _is_absent(e):
    return e.errno in (errno.ENOENT, errno.ENOTDIR)

def dir_prefix(d, prefix):
    try:
        with os.scandir(d) as it:
            return sorted(e.path for e in it if e.name.startswith(prefix))
    except OSError as e:
        if not _is_absent(e):
            failed(e)
        return []

def is_dir_checked(p, label):
    try:
        return stat.S_ISDIR(os.stat(p).st_mode)
    except OSError as e:
        if not _is_absent(e):
            failed(e)
        return False

def _strip_jsonc(text):
    """Strip // line comments, /* */ block comments, and trailing commas while preserving strings."""
    out = []
    i, n = 0, len(text)
    in_str = False
    while i < n:
        ch = text[i]
        if in_str:
            out.append(ch)
            if ch == '\\' and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if ch == '"':
                in_str = False
            i += 1
        elif ch == '"':
            in_str = True
            out.append(ch)
            i += 1
        elif ch == '/' and i + 1 < n and text[i + 1] == '/':
            i += 2
            while i < n and text[i] not in '\r\n':
                i += 1
            out.append(' ')
        elif ch == '/' and i + 1 < n and text[i + 1] == '*':
            end = text.find('*/', i + 2)
            if end == -1:
                out.append(text[i:])
                break
            nl = text.count('\n', i + 2, end)
            out.append('\n' * nl if nl else ' ')
            i = end + 2
        else:
            out.append(ch)
            i += 1
    s = ''.join(out)
    res = []
    i, n = 0, len(s)
    in_str = False
    prev = ''
    while i < n:
        ch = s[i]
        if in_str:
            res.append(ch)
            if ch == '\\' and i + 1 < n:
                res.append(s[i + 1])
                i += 2
                continue
            if ch == '"':
                in_str = False
                prev = '"'
            i += 1
        elif ch == '"':
            in_str = True
            res.append(ch)
            i += 1
        elif ch == ',':
            j = i + 1
            while j < n and s[j] in ' \t\r\n':
                j += 1
            if j < n and s[j] in '}]' and prev not in ('', '[', '{', ','):
                i += 1
                continue
            res.append(ch)
            prev = ','
            i += 1
        else:
            res.append(ch)
            if ch not in ' \t\r\n':
                prev = ch
            i += 1
    return ''.join(res)

def jload(p, on_error=failed):
    try:
        with open(p) as fh:
            return json.loads(_strip_jsonc(fh.read()))
    except OSError as e:
        if not _is_absent(e):
            on_error(e)
        return None
    except ValueError as e:
        on_error(kind='invalid_config')
        return None

_claude_homes_cache = None
def claude_homes():
    """(config_dir, account_tag, meta, config_ok) for each Claude Code config dir on this host."""
    global _claude_homes_cache
    if _claude_homes_cache is not None:
        return _claude_homes_cache
    dirs = [os.path.join(H, '.claude')] + dir_prefix(H, '.claude-') + dir_prefix(os.path.join(H, '.config'), 'claude')
    if os.environ.get('CLAUDE_CONFIG_DIR'): dirs.append(os.path.expanduser(os.environ['CLAUDE_CONFIG_DIR']))
    out, seen_raw, seen_d = [], set(), set()
    default_dir = os.path.realpath(os.path.join(H, '.claude'))

    def config_failed(error=None, kind=None):
        nonlocal config_ok
        config_ok = False
        failed(error, kind)

    for raw_d in dirs:
        norm_d = os.path.abspath(raw_d)
        if norm_d in seen_raw or raw_d.endswith('.json'): continue
        seen_raw.add(norm_d)
        if not is_dir_checked(raw_d, 'claude home'): continue
        d = os.path.realpath(raw_d)
        if d in seen_d or d.endswith('.json'): continue
        seen_d.add(d)
        # default dir keeps its config at ~/.claude.json; a CLAUDE_CONFIG_DIR keeps it inside the dir
        config_ok = True
        cfg = jload(os.path.join(d, '.claude.json'), config_failed) or (
            jload(os.path.join(H, '.claude.json'), config_failed) if d == default_dir else None
        ) or {}
        if not isinstance(cfg, dict): cfg = {}
        oa = cfg.get('oauthAccount') or {}
        meta = {k: oa.get(k) for k in ('planDisplayName', 'seatTier', 'organizationRateLimitTier', 'userRateLimitTier', 'organizationType', 'billingType')}
        meta['account'] = tag(oa.get('accountUuid')) if oa.get('accountUuid') else 'unattributed'
        meta['org'] = tag(oa.get('organizationUuid')) if oa.get('organizationUuid') else None
        meta['config_dir'] = os.path.basename(d)
        out.append((d, meta['account'], meta, config_ok))
    _claude_homes_cache = out
    return out

_codex_homes_cache = None
def codex_homes():
    """(codex_home, login_tag) for ~/.codex, ~/.codex-*, $CODEX_HOME. Reads ONLY tokens.account_id from auth.json."""
    global _codex_homes_cache
    if _codex_homes_cache is not None:
        return _codex_homes_cache
    dirs = [os.path.join(H, '.codex')] + dir_prefix(H, '.codex-')
    if os.environ.get('CODEX_HOME'): dirs.append(os.path.expanduser(os.environ['CODEX_HOME']))
    out, seen_raw, seen_d = [], set(), set()
    for raw_d in dirs:
        norm_d = os.path.abspath(raw_d)
        if norm_d in seen_raw: continue
        seen_raw.add(norm_d)
        if not is_dir_checked(raw_d, 'codex home'): continue
        d = os.path.realpath(raw_d)
        if d in seen_d: continue
        seen_d.add(d)
        a = jload(os.path.join(d, 'auth.json')) or {}
        if not isinstance(a, dict): a = {}
        acc = (a.get('tokens') or {}).get('account_id')
        out.append((d, tag(acc) if acc else 'unknown'))
    _codex_homes_cache = out
    return out

def recent(paths):
    out = []
    for p in paths:
        try:
            if os.path.getmtime(p) >= CUT_M:
                out.append(p)
        except OSError as e:
            if not _is_absent(e):
                failed(e)
    return out

def zopen(f):
    """Open a .jsonl or .jsonl.zst file as text lines."""
    if not f.endswith('.zst'):
        return open(f, errors='replace')
    import subprocess, io, shutil
    z = shutil.which('zstd') or shutil.which('unzstd')
    if z:
        class _ZstdProc:
            def __init__(self):
                self._pr = subprocess.Popen([z, '-dc', f], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                self._fh = io.TextIOWrapper(self._pr.stdout, errors='replace')
            def __enter__(self):
                return self._fh
            def __exit__(self, exc_type, exc_val, exc_tb):
                try:
                    self._fh.close()
                finally:
                    err = self._pr.stderr.read().decode('utf-8', 'replace').strip()
                    self._pr.stderr.close()
                    rc = self._pr.wait()
                if exc_type is None and rc != 0:
                    raise RuntimeError('zstd exited %d%s' % (rc, ': ' + err if err else ''))
                return False
        return _ZstdProc()
    try:
        from compression import zstd as _z
        return _z.open(f, 'rt', errors='replace')
    except ImportError:
        import zstandard
        class _ZstdStream:
            def __init__(self):
                self._raw = open(f, 'rb')
                self._fh = io.TextIOWrapper(zstandard.ZstdDecompressor().stream_reader(self._raw), errors='replace')
            def __enter__(self):
                return self._fh
            def __exit__(self, exc_type, exc_val, exc_tb):
                try:
                    self._fh.close()
                finally:
                    self._raw.close()
                return False
        return _ZstdStream()

def walk(root, suffix):
    try:
        os.stat(root)
    except OSError as e:
        if not _is_absent(e):
            failed(e)
        return
    def onerr(e):
        if not _is_absent(e):
            failed(e)
    for d, _, fs in os.walk(root, onerror=onerr):
        for f in fs:
            if f.endswith(suffix) or (suffix == '.jsonl' and f.endswith('.jsonl.zst')):
                yield os.path.join(d, f)

def dir_entries(d, suffix=None):
    try:
        with os.scandir(d) as it:
            return sorted(e.path for e in it if not e.name.startswith('.') and (suffix is None or e.name.endswith(suffix)))
    except OSError as e:
        if not _is_absent(e):
            failed(e)
        return []

def file_present(p, label):
    try:
        os.stat(p)
        return True
    except OSError as e:
        if not _is_absent(e):
            failed(e)
        return False

# ---------------- per-file cache: a log file that has not changed is not read again ----------------
# The selected store's scan-cache.db keeps, per log file, only the few fields the scanner uses from each relevant line (no prompts, no code).
# Unchanged file (same size and time) -> replayed from the cache. File that only grew -> only the new lines are read.
CACHE_VER = 4                                     # 4: folders a Claude request's tool calls name (#225); 3: model-less Claude rows that are not assistant replies are left out (#191)
PROJECT_VER = 1
CLAUDE_IDENTITY_VER = 2
_cdb = None
_cput = 0
def cache_db():
    global _cdb
    if _cdb is not None: return _cdb or None
    _cdb = False
    if os.environ.get('WORTHIT_NO_CACHE'): return None
    try:
        import sqlite3
        d = os.environ.get('WORTHIT_HOME') or os.path.join(H, '.worthit'); os.makedirs(d, exist_ok=True)
        c = sqlite3.connect(os.path.join(d, 'scan-cache.db'), timeout=5)
        c.execute('CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, tool TEXT, ver INTEGER, size INTEGER, mtime REAL, tail BLOB, data BLOB)')
        c.execute('CREATE TABLE IF NOT EXISTS folder_project (path TEXT PRIMARY KEY, project TEXT, resolved_at TEXT, ver INTEGER)')
        c.execute('CREATE TABLE IF NOT EXISTS claude_identity (path TEXT NOT NULL, ver INTEGER NOT NULL, account TEXT NOT NULL, org TEXT, PRIMARY KEY (path, ver))')
        c.execute('DELETE FROM files WHERE ver != ?', (CACHE_VER,))
        _cdb = c
    except Exception as e:
        stats['cache_error'] = error_class(e)
    return _cdb or None

def cache_put(f, tool, size, mtime, tail, objs):
    global _cput
    db = cache_db()
    if not db: return
    try:
        db.execute('INSERT OR REPLACE INTO files (path,tool,ver,size,mtime,tail,data) VALUES (?,?,?,?,?,?,?)', (f, tool, CACHE_VER, size, mtime, hashlib.sha256(tail).digest(), zlib.compress(json.dumps(objs, separators=(',', ':')).encode(), 3)))
        _cput += 1
        if _cput % 200 == 0: db.commit()
    except Exception as e:
        stats['cache_error'] = error_class(e)

def claude_transcript_account(f, account, org, remember=True, *, ambiguous=False, partial=False, grew=False):
    """Version 2 records a known account with full coverage, or a confirmed conflict."""
    if ambiguous:
        account, org = 'unattributed', None
    db = cache_db()
    if not db: return account
    sure = ambiguous or (not partial and account != 'unattributed')
    lookup = 'SELECT account, org FROM claude_identity WHERE path = ? AND ver = ?'
    try:
        saved = db.execute(lookup, (f, CLAUDE_IDENTITY_VER)).fetchone()
        # Appended rows may belong to the other account when the homes disagree.
        if saved is not None and not (ambiguous and grew):
            return saved[0]
        if not ambiguous:
            legacy = db.execute(lookup, (f, 1)).fetchone()
            if legacy is not None:
                account, org = legacy
                if not sure:
                    return account
            elif not remember:
                return account
        ver = CLAUDE_IDENTITY_VER if sure else 1
        with db:
            db.execute('DELETE FROM claude_identity WHERE path = ?', (f,))
            db.execute('INSERT INTO claude_identity (path,ver,account,org) VALUES (?,?,?,?)', (f, ver, account, org))
        return account
    except Exception as e:
        stats['cache_error'] = error_class(e)
        return account

def cache_close():
    db = cache_db()
    if not db: return
    try:
        db.execute('DELETE FROM files WHERE mtime >= 0 AND mtime < ?', (NOW - 200 * 86400,))
        db.commit(); db.close()
    except Exception:
        pass

def project_id(value):
    """RFC 0004 origin URL -> credential-free id. No host alias or local path guesses."""
    if not isinstance(value, str): return None
    value = value.strip()
    try:
        if '://' not in value:
            m = re.fullmatch(r'[^/@:]+@([^/:]+):(.+)', value)
            if not m: return None
            value = 'ssh://' + m[1] + '/' + m[2]
        u = urlsplit(value)
        if u.scheme not in ('http', 'https', 'ssh', 'git') or not u.hostname or '.' not in u.hostname: return None
        host = u.hostname.lower(); port = u.port
        if port and port != {'http': 80, 'https': 443, 'ssh': 22, 'git': 9418}[u.scheme]: host += ':' + str(port)
        repo = u.path.strip('/').lower()
        if repo.endswith('.git'): repo = repo[:-4]
        if not repo or any(x in repo for x in ('@', '?', '#', '\\')) or any(x in ('', '.', '..') for x in repo.split('/')): return None
        if u.query or u.fragment: return None
        return host + '/' + repo
    except ValueError: return None


def metadata(file, label=None):
    # label: a path-free name for a folder that must not leave the machine (an Antigravity workspace).
    prog('repository', 0, 0, '%s (%s)' % (label, os.path.basename(file)) if label else file)
    with open(file, errors='replace') as fh: return fh.read()


_registered_worktrees = {}
def registered_worktrees(shared, label):
    """Read pairs of checkout gitfile and branch from linked worktree registrations."""
    if shared in _registered_worktrees: return _registered_worktrees[shared]
    registrations = set()
    branch_ref = 'ref: refs/heads/'
    try:
        with os.scandir(os.path.join(shared, 'worktrees')) as entries:
            for entry in entries:
                pointer = os.path.join(entry.path, 'gitdir')
                if not entry.is_dir(follow_symlinks=False) or not os.path.isfile(pointer): continue
                try:
                    target = metadata(pointer, label).rstrip('\n')
                    if not target: continue
                    head = metadata(os.path.join(entry.path, 'HEAD'), label).rstrip('\n')
                    if head.startswith(branch_ref) and len(head) > len(branch_ref):
                        gitfile = os.path.normpath(os.path.join(entry.path, target))
                        registrations.add((gitfile, head[len(branch_ref):]))
                except OSError: continue
    except OSError: pass
    _registered_worktrees[shared] = registrations
    return registrations


_project_live = {}
_project_gone = {}
def resolve_project(folder, logged_id=None, label=None, *, logged_branch=None):
    if not folder: return None, 'no_folder_read'
    gone = not os.path.isdir(folder)
    if gone:
        if logged_id: return logged_id, None
        db = cache_db()
        if db:
            try:
                row = db.execute('SELECT project FROM folder_project WHERE path = ? AND ver = ?', (folder, PROJECT_VER)).fetchone()
                if row and project_id('https://' + row[0]) == row[0]: return row[0], None
            except Exception: pass
        if not isinstance(logged_branch, str) or not logged_branch: return None, 'folder_gone'
        if not os.path.isabs(folder) or '..' in folder.split(os.sep): return None, 'folder_gone'
    memo = _project_gone if gone else _project_live
    key = (folder, logged_branch) if gone else folder
    if key in memo: return memo[key]
    current = os.path.abspath(folder)
    gitfile = os.path.join(current, '.git')
    result = (None, 'folder_gone' if gone else 'outside_a_repository')
    while True:
        dot = os.path.join(current, '.git')
        if os.path.lexists(dot):
            try:
                gd = dot
                if not os.path.isdir(dot):
                    line = metadata(dot, label).strip()
                    if not line.startswith('gitdir:'): raise ValueError('invalid gitfile')
                    gd = os.path.normpath(os.path.join(current, line[7:].strip()))
                common = os.path.join(gd, 'commondir')
                shared = os.path.normpath(os.path.join(gd, metadata(common, label).strip())) if os.path.exists(common) else gd
                if gone and (gitfile, logged_branch) not in registered_worktrees(shared, label): break
                config = metadata(os.path.join(shared, 'config'), label)
                remotes = False; origin = False; urls = []
                for line in config.splitlines():
                    line = line.strip()
                    if not line or line.startswith(('#', ';')): continue
                    if line.startswith('['):
                        m = re.fullmatch(r'\[remote\s+"([^"\n]+)"\]\s*(?:[#;].*)?', line, re.I)
                        origin = bool(m and m[1] == 'origin'); remotes |= bool(m)
                    elif origin:
                        m = re.match(r'url\s*=\s*(.*)', line, re.I)
                        if m: urls.append(m[1].strip().strip('"'))
                pid = project_id(urls[0]) if len(urls) == 1 else None
                result = (pid, None) if pid else (None, 'origin_not_supported' if remotes else 'no_origin')
            except (OSError, ValueError): result = (None, 'origin_not_supported')
            break
        parent = os.path.dirname(current)
        if parent == current: break
        current = parent
    if gone and not result[0]: result = (None, 'folder_gone')
    memo[key] = result
    if result[0] and not gone:
        db = cache_db()
        if db:
            try: db.execute('INSERT OR REPLACE INTO folder_project (path,project,resolved_at,ver) VALUES (?,?,?,?)', (folder, result[0], time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(NOW)), PROJECT_VER))
            except Exception: pass
    return result


FILE_TOOLS = ('Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit')
# Shell words, quotes, comments and separators. Every alternative starts differently, so a long command costs one pass.
SHELL_TOKEN = re.compile(r"""[ \t]+|\\\n|(?P<end>[;&|()\n])|(?P<doc><<-?[ \t]*(?P<q>['"]?)(?P<tag>\w+)(?P=q))|(?P<text>"(?:[^"\\]|\\.)*"|'[^']*'|\\.|<<<|[<>]|[^ \t\n"'\\;&|()<>]+|.)""", re.S)
SHELL_LEAD = ('if', 'then', 'else', 'elif', 'do', 'while', 'until', '{', '!', 'time', 'command', 'sudo', 'exec')
def command_folders(command):
    """The full paths a shell command changes into (cd) or points Git at (git -C), also under the home folder.
    Quoted text, comments, here-documents, relative paths and variables name no folder."""
    if 'cd' not in command and 'git' not in command: return []
    out, words, word, docs, pos = [], [], None, [], 0
    def close():
        nonlocal words
        w = words; words = []
        w = w[next((i for i, x in enumerate(w) if x not in SHELL_LEAD and not re.match(r'\w+=', x or '')), len(w)):]
        if not w: return
        if w[0] == 'cd':
            to = next((x for x in w[1:] if x not in ('--', '-P', '-L', '-e')), None)
            if to: out.append(to)
        elif w[0] == 'git':
            for flag, value in zip(w[1:], w[2:]):
                if flag == '-C':
                    if value: out.append(value)
                    return
    while pos < len(command):
        t = SHELL_TOKEN.match(command, pos); pos = t.end(); text = t.group('text')
        if text is not None:
            if text in ('<<<', '<', '>'):      # a redirection ends the word before it
                if word is not None: words.append(word); word = None
                continue
            if word is None and text[0] == '#':      # a comment runs to the end of the line
                stop = command.find('\n', t.start()); pos = len(command) if stop < 0 else stop; continue
            quoted = text[0] in '"\''; raw = text[1:-1] if quoted and len(text) > 1 else text
            if text[0] == '\\': raw = text[1:]
            elif text[0] != "'":
                home = re.match(r'(?:\$HOME|\$\{HOME\}' + ('' if quoted else '|~') + r')(?=/|$)', raw) if word is None else None
                if home: raw = H + raw[home.end():]
                if re.search(r'[$`]' if quoted else r'[$`*?\[]', raw): raw = None      # not known without running it
            word = raw if word is None else word + raw if word is not False and raw is not None else False
            if word is None: word = False
            continue
        if word is not None: words.append(word); word = None
        if t.group('doc'): docs.append(t.group('tag'))
        elif t.group('end'):
            close()
            if t.group('end') == '\n':
                for tag in docs:
                    stop = re.compile(r'^\t*' + tag + r'[ \t]*$', re.M).search(command, pos); pos = stop.end() if stop else len(command)
                docs = []
    if word is not None: words.append(word)
    close()
    return [os.path.normpath(p) for p in out if os.path.isabs(p)]

def tool_folders(content):
    """The folders a reply's tool calls work in: of the file it opens or changes, or the one a command names. File names, commands and everything else are dropped."""
    out = set()
    for c in content if isinstance(content, list) else ():
        if not isinstance(c, dict) or c.get('type') != 'tool_use' or not isinstance(c.get('input'), dict): continue
        if c.get('name') == 'Bash' and isinstance(c['input'].get('command'), str):
            out.update(command_folders(c['input']['command']))
        if c.get('name') not in FILE_TOOLS: continue
        p = c['input'].get('file_path') or c['input'].get('notebook_path')
        if isinstance(p, str) and os.path.isabs(p): out.add(os.path.dirname(os.path.normpath(p)))
    return sorted(out)

_repo_root = {}
def folder_repository(folder):
    """The project of a folder, or None: outside a repository, gone, or without a supported origin."""
    path, seen = folder, []
    while path not in _repo_root:
        seen.append(path)
        if not os.path.isdir(path): root = None; break
        if os.path.lexists(os.path.join(path, '.git')): root = path; break
        parent = os.path.dirname(path)
        if parent == path: root = None; break
        path = parent
    else: root = _repo_root[path]
    for p in seen: _repo_root[p] = root
    return resolve_project(root, label='claude tool folder')[0] if root else None      # its path must not reach the progress lines or the audit log


def slim_claude(l):
    is_err = '"rate_limit' in l or '"apiError"' in l
    if '"usage"' not in l and not is_err: return None
    try: o = json.loads(l)
    except ValueError: return None
    if not isinstance(o, dict): return None
    m = o.get('message') if isinstance(o.get('message'), dict) else {}
    err = o.get('isApiErrorMessage') or o.get('apiError')
    u = m.get('usage')
    if not err and not isinstance(u, dict): return None
    if not err and not m.get('model') and (o.get('type') or 'assistant', m.get('role') or 'assistant') != ('assistant', 'assistant'): return None   # a model-less user, attachment or tool result is not a request (#191)
    s = {k: o[k] for k in ('timestamp', 'sessionId', 'session_id', 'uuid', 'requestId', 'effort', 'perTurnEffort', 'isSidechain', 'cwd', 'gitBranch',
                           'isApiErrorMessage', 'apiError', 'error', 'quotaLimits') if o.get(k) is not None}
    if err:
        p = o.get('apiErrorParams')
        if isinstance(p, dict) and p.get('rate_limit_info') is not None: s['apiErrorParams'] = {'rate_limit_info': p['rate_limit_info']}
    if isinstance(u, dict):
        s['message'] = {'id': m.get('id'), 'model': m.get('model'),
                        'usage': {k: u[k] for k in ('input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens', 'cache_creation', 'output_tokens_details') if u.get(k) is not None}}
        folders = tool_folders(m.get('content'))
        if folders: s['folders'] = folders
    return s

def slim_codex(l):
    if '"token_count"' in l: pass
    elif l.startswith('{"timestamp"') and '"type":"session_meta"' in l[:120]: pass
    elif l.startswith('{"timestamp"') and '"type":"turn_context"' in l[:120]: pass
    elif '"session_meta"' in l[:200]: pass
    elif '"turn_context"' in l[:200]: pass
    else: return None
    try: o = json.loads(l)
    except ValueError: return None
    if not isinstance(o, dict): return None
    p = o.get('payload') if isinstance(o.get('payload'), dict) else {}
    t = o.get('type'); ts = o.get('timestamp')
    if t == 'session_meta':
        g = p.get('git') if isinstance(p.get('git'), dict) else {}
        return {'timestamp': ts, 'type': t, 'payload': {'creator_user_id': p.get('creator_user_id'), 'creator_account_id': p.get('creator_account_id'), 'session_id': p.get('session_id'),
                                                        'id': p.get('id'), 'cwd': p.get('cwd'), 'git': {'branch': g.get('branch'), 'repository_url': project_id(g.get('repository_url'))}}}
    if t == 'turn_context':
        cm = p.get('collaboration_mode') if isinstance(p.get('collaboration_mode'), dict) else {}
        st = cm.get('settings') if isinstance(cm.get('settings'), dict) else {}
        return {'timestamp': ts, 'type': t, 'payload': {'model': p.get('model'), 'effort': p.get('effort'), 'collaboration_mode': {'settings': {'reasoning_effort': st.get('reasoning_effort')}}}}
    if p.get('type') != 'token_count': return None
    info = p.get('info') if isinstance(p.get('info'), dict) else {}
    return {'timestamp': ts, 'type': t, 'payload': {'type': 'token_count', 'info': {'total_token_usage': info.get('total_token_usage'), 'last_token_usage': info.get('last_token_usage')},
                                                    'rate_limits': p.get('rate_limits')}}

def slim_alex(l):
    # session_meta gives the run, folder and model; a message line gives one request's usage. Tool results, run
    # summaries (the run's own totals), prompts, replies and reasoning text are never kept.
    if '"session_meta"' not in l and '"usage"' not in l: return None
    try: o = json.loads(l)
    except ValueError: return None
    if not isinstance(o, dict): return None
    t = o.get('type')
    if t == 'session_meta':
        return {'type': t, 'run_id': o.get('run_id'), 'cwd': o.get('cwd'), 'model': o.get('model')}
    m = o.get('message') if isinstance(o.get('message'), dict) else {}
    u = m.get('usage')
    if t != 'message' or not isinstance(u, dict): return None
    return {'type': t, 'ts_utc_ms': o.get('ts_utc_ms'), 'turn': o.get('turn'),
            'usage': {k: u[k] for k in ALEX_KEYS if type(u.get(k)) in (int, float)}}

ALEX_KEYS = ('input', 'cacheRead', 'cacheWrite', 'output', 'reasoningTokens')
SLIM = {'claude': slim_claude, 'codex': slim_codex, 'alex': slim_alex}

def file_objs(tool, f):
    """The relevant lines of one log file, reduced to the fields the scanner uses. Returns (objects, 'cache' | 'tail' | 'read')."""
    slim = SLIM[tool]; db = cache_db(); zst = f.endswith('.zst')
    st = os.stat(f); row = None
    if db:
        try: row = db.execute('SELECT ver, size, mtime, tail, data FROM files WHERE path = ?', (f,)).fetchone()
        except Exception: row = None
    if row and row[0] == CACHE_VER:
        if row[1] == st.st_size and row[2] == st.st_mtime:
            stats['cache_hits'] += 1
            return json.loads(zlib.decompress(row[4])), 'cache'
        if not zst and st.st_size > row[1] > 0:
            with open(f, 'rb') as fh:
                fh.seek(max(0, row[1] - 64)); tail = fh.read(min(64, row[1]))
                if hashlib.sha256(tail).digest() == row[3]:                       # same file, only longer: read just the new lines
                    new = fh.read(); cut = new.rfind(b'\n') + 1
                    objs = json.loads(zlib.decompress(row[4]))
                    for l in new[:cut].decode('utf-8', 'replace').split('\n'):
                        o = slim(l)
                        if o is not None: objs.append(o)
                    end = row[1] + cut; whole = new[:cut]
                    ntail = (tail + whole)[-64:] if cut else tail
                    cache_put(f, tool, end, st.st_mtime if end == st.st_size else -1, ntail, objs)
                    stats['cache_tail'] += 1
                    return objs, 'tail'
    objs = []; stats['cache_miss'] += 1
    if zst:
        with zopen(f) as fh:
            for l in fh:
                o = slim(l)
                if o is not None: objs.append(o)
        cache_put(f, tool, st.st_size, st.st_mtime, b'', objs)
        return objs, 'read'
    end = 0; last = b''
    with open(f, 'rb') as fh:
        for raw in fh:
            if not raw.endswith(b'\n'): break            # a line still being written: left for the next run
            end += len(raw); last = (last + raw)[-64:]
            o = slim(raw.decode('utf-8', 'replace'))
            if o is not None: objs.append(o)
    cache_put(f, tool, end, st.st_mtime if end == st.st_size else -1, last, objs)
    return objs, 'read'

buckets = defaultdict(lambda: defaultdict(int))   # (provider, account, model, effort, hour) -> counters
sessions = {}                                     # (provider, sid) -> info
events = []                                       # cap hits
meters = {}                                       # codex meter snapshots per (account, limit, slot, hour)
stats = defaultdict(int)
errors = Counter()

bridged = {}      # session id -> the tool whose log held its alex requests; before #266 they were counted under that tool
def is_alex_tier(model):
    return isinstance(model, str) and re.match(r'alex(?:-|\Z)', model, re.I) is not None

def sess(provider, sid, ts, tok, **kw):
    s = sessions.get((provider, sid))
    if s is None:
        s = sessions[(provider, sid)] = {'provider': provider, 'id': sid, 'first': ts, 'last': ts, 'tokens': 0}
    if ts < s['first']: s['first'] = ts
    if ts > s['last']: s['last'] = ts
    s['tokens'] += tok
    for k, v in kw.items():
        if v and not s.get(k): s[k] = v

# ---------------- Claude Code ----------------
def claude():
    files, ambiguous, partial = {}, set(), set()
    for home, acct_tag, meta, config_ok in claude_homes():
        identity = (acct_tag, meta['org'], config_ok)
        for root in ('projects', 'session-archive'):
            for f in walk(os.path.join(home, root), '.jsonl'):
                # A projects directory can be symlinked from several homes. Only known accounts can disagree.
                real = os.path.realpath(f)
                if acct_tag == 'unattributed':
                    partial.add(real)
                prior_account, _, prior_ok = files.setdefault(real, identity)
                if acct_tag == prior_account:
                    if config_ok and not prior_ok:
                        files[real] = identity
                elif acct_tag != 'unattributed':
                    if prior_account == 'unattributed':
                        files[real] = identity
                    else:
                        ambiguous.add(real)
    _fl = list(recent(files))
    stats['claude_files'] = len(_fl)
    file_work = {}      # request -> [bucket, its project, worked in a known project, worked in another one, folders]
    def saw_folders(k, folders, cwd):
        # #225: usage is filed under the session's folder. Count the requests that worked in another project; no usage moves.
        w = file_work[k]
        w[4].update(folders)
        if not w[1]: return
        # In a session folder that is gone (a removed worktree) its own files cannot be looked up any more: they were in its project.
        own = cwd if cwd and not os.path.isdir(cwd) else None
        for project in filter(None, (w[1] if own and (p + os.sep).startswith(own.rstrip(os.sep) + os.sep) else folder_repository(p) for p in folders)):
            if not w[2]: w[0]['located_requests'] += 1; w[2] = True
            if project != w[1] and not w[3]: w[0]['located_requests_elsewhere'] += 1; w[3] = True
    seen, seen_ev, nomodel, nbook = {}, set(), {}, Counter()   # nomodel: key -> what a model-less copy booked, taken back when a copy with a model follows; nbook: bookings per session
    for _i, f in enumerate(_fl):
        try:
            objs, how = file_objs('claude', f)
        except Exception as e:
            failed(e, 'corrupt_archive' if f.endswith('.zst') and not isinstance(e, PermissionError) else None); continue
        acct = claude_transcript_account(f, *files[f], ambiguous=f in ambiguous, partial=f in partial, grew=how == 'tail')
        prog('claude', _i + 1, len(_fl), f, how)
        if True:
            for o in objs:
                ts = o.get('timestamp') or ''
                if ts < CUT_TS:
                    continue
                m = o.get('message') if isinstance(o.get('message'), dict) else {}
                record_sid = o.get('sessionId') or o.get('session_id')
                sid = record_sid or os.path.basename(f)[:-6]
                if o.get('isApiErrorMessage') or o.get('apiError'):
                    info = ((o.get('apiErrorParams') or {}).get('rate_limit_info')) or o.get('quotaLimits') or {}
                    if not info and o.get('error') != 'rate_limit':
                        continue
                    k = o.get('uuid') or (sid + ts)
                    if k in seen_ev: continue
                    seen_ev.add(k)
                    events.append({'provider': 'claude', 'kind': 'cap_hit', 'ts': ts, 'session': sid,
                                   'limit_type': info.get('rateLimitType'), 'resets_at': info.get('resetsAt'),
                                   'overage_disabled_reason': info.get('overageDisabledReason'),
                                   'api_error': o.get('apiError'), 'cwd': o.get('cwd'), 'account': acct})
                    continue
                u = m.get('usage')
                if not isinstance(u, dict) or m.get('model') == '<synthetic>':     # <synthetic> is not an API request
                    continue
                model = m.get('model') or 'unknown'     # a record without a model keeps its tokens; unknown has no price, so the plan is a floor
                message_id = m.get('id') or ''
                request_id = o.get('requestId') or o.get('uuid') or ''
                if message_id or request_id:
                    k = h64(message_id + '|' + request_id)
                else:
                    # Copies can move between transcripts. Use only fields from the record itself.
                    k = json.dumps([record_sid, ts, m.get('model') or '', u], sort_keys=True)
                if k in seen and not (m.get('model') and k in nomodel):
                    stats['claude_dupes'] += 1
                    saw_folders(k, o.get('folders') or (), o.get('cwd'))      # a reply is logged one line per tool call, each a copy of the request
                    pb, po, plc, prior_thinking, booked_session = seen[k]
                    no = u.get('output_tokens') or 0
                    if no > po:
                        output_raise = no - po
                        thinking = max(prior_thinking, (u.get('output_tokens_details') or {}).get('thinking_tokens') or 0)
                        pb[plc + 'output'] += output_raise
                        pb['reasoning'] += thinking - prior_thinking
                        sessions[booked_session]['tokens'] += output_raise
                        seen[k] = (pb, no, plc, thinking, booked_session)
                        stats['claude_output_raised'] += 1
                    continue
                po = 0; folders = set(o.get('folders') or ())
                od = u.get('output_tokens_details') or {}
                thinking = od.get('thinking_tokens') or 0
                if k in seen:                                     # the copy with a model owns the request, whichever came first (#191)
                    stats['claude_dupes'] += 1
                    pb, po, plc, prior_thinking, prior_session = seen.pop(k)
                    pkey, ptok, delta = nomodel.pop(k)
                    ptok += po - delta.get(plc + 'output', 0)     # include any raises when undoing the old booking
                    delta[plc + 'output'] = po
                    delta['reasoning'] = prior_thinking
                    thinking = max(thinking, prior_thinking)
                    for f2, v in delta.items(): pb[f2] -= v
                    moved = file_work.pop(k)
                    if moved[2]: pb['located_requests'] -= 1
                    if moved[3]: pb['located_requests_elsewhere'] -= 1
                    folders |= moved[4]
                    if not any(pb.values()): del buckets[pkey]
                    sessions[prior_session]['tokens'] -= ptok; nbook[prior_session] -= 1
                    if not nbook[prior_session]: del sessions[prior_session]   # its only booking moved: the session is not counted
                cc = u.get('cache_creation') or {}
                provider = 'alex' if is_alex_tier(model) else 'claude'
                if provider == 'alex': bridged[sid] = 'claude'
                session = (provider, sid)
                cwd = o.get('cwd'); branch = o.get('gitBranch')
                key = (provider, acct, model, o.get('effort') or o.get('perTurnEffort') or '', ts[:13], sid, acct, *resolve_project(cwd, logged_branch=branch), branch or ''); b = buckets[key]; before = None if m.get('model') else dict(b)
                i, cw, cr, out = (u.get('input_tokens') or 0, u.get('cache_creation_input_tokens') or 0,
                                  u.get('cache_read_input_tokens') or 0, u.get('output_tokens') or 0)
                lc = 'lc_' if i + cw + cr > 100000 else ''        # Anthropic long-context tier (Haiku 5.5): prompt over 100K
                seen[k] = (b, max(out, po), lc, thinking, session)
                b[lc + 'input_uncached'] += i; b[lc + 'cache_write'] += cw; b[lc + 'cache_read'] += cr; b[lc + 'output'] += out
                b[lc + 'cache_write_1h'] += cc.get('ephemeral_1h_input_tokens') or 0
                b[lc + 'cache_write_5m'] += cc.get('ephemeral_5m_input_tokens') or 0
                b['reasoning'] += thinking
                b['requests'] += 1
                if o.get('isSidechain'): b['subagent_requests'] += 1
                if po > out: b[lc + 'output'] += po - out
                if before is not None: nomodel[k] = (key, i + cw + cr + out, {f2: v - before.get(f2, 0) for f2, v in b.items() if v != before.get(f2, 0)})
                nbook[session] += 1; sess(provider, sid, ts, i + cw + cr + max(out, po), cwd=cwd, branch=branch, account=acct)
                file_work[k] = [b, key[7], False, False, set()]; saw_folders(k, folders, cwd)
    stats['claude_messages'] = len(seen)

def claude_account():
    """All logins found on this host (hashed), one per config dir. Replaces the raw current-login UUIDs."""
    try:
        return [m for _, _, m, _ in claude_homes()]
    except Exception as e:
        failed(e)
        return []

# ---------------- Codex ----------------
CODEX_KEYS = ('input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens')

def codex_split_ok(u):
    """Every count, and the ordinary input left after cache reads and writes, is zero or more."""
    return min(u.values()) >= 0 and u['input_tokens'] - u['cached_input_tokens'] - u['cache_write_input_tokens'] >= 0

def codex():
    login_of = {}
    for home, lt in codex_homes():
        for sub in ('sessions', 'archived_sessions'):
            for f in walk(os.path.join(home, sub), '.jsonl'): login_of.setdefault(f, lt)
    files = recent(list(login_of))
    stats['codex_files'] = len(files); stats['codex_zst_files'] = len([f for f in files if f.endswith('.zst')])
    seen = set()
    _fl = list(files)
    for _i, f in enumerate(_fl):
        acct = sid = cwd = branch = repo = None
        login = login_of.get(f, 'unknown')
        model = effort = ''
        prev = None; last_reset = None
        try:
            objs, how = file_objs('codex', f)
        except Exception as e:
            failed(e, 'corrupt_archive' if f.endswith('.zst') and not isinstance(e, PermissionError) else None); continue
        prog('codex', _i + 1, len(_fl), f, how)
        if True:
            for o in objs:
                p = o.get('payload') if isinstance(o.get('payload'), dict) else {}
                t = o.get('type')
                ts = o.get('timestamp') or ''
                if t == 'session_meta':
                    if sid is None:
                        cu, ca = p.get('creator_user_id'), p.get('creator_account_id')
                        acct = tag('%s|%s' % (cu, ca)) if (cu or ca) else 'unknown'
                        sid = p.get('session_id') or p.get('id')
                        cwd = p.get('cwd'); g = p.get('git') or {}
                        branch = g.get('branch'); repo = g.get('repository_url')
                    continue
                if t == 'turn_context':
                    model = p.get('model') or model
                    effort = p.get('effort') or ((p.get('collaboration_mode') or {}).get('settings') or {}).get('reasoning_effort') or effort
                    continue
                if p.get('type') != 'token_count' or ts < CUT_TS:
                    if p.get('type') == 'token_count':
                        tot = (p.get('info') or {}).get('total_token_usage')
                        if tot: prev = tot
                    continue
                a = acct or 'unknown'; s = sid or os.path.basename(f).replace('.zst', '')
                rl = p.get('rate_limits') or {}
                last_reset = (rl.get('primary') or {}).get('resets_at') or last_reset
                for slot in ('primary', 'secondary'):
                    w = rl.get(slot)
                    if not isinstance(w, dict): continue
                    mk = (w.get('resets_at'), rl.get('limit_id'), slot, ts[:13])
                    mm = meters.get(mk)
                    up = w.get('used_percent')
                    if mm is None:
                        meters[mk] = {'provider': 'codex', 'account': a, 'limit_id': rl.get('limit_id'), 'slot': slot,
                                      'hour': ts[:13], 'used_min': up, 'used_max': up, 'window_minutes': w.get('window_minutes'),
                                      'resets_at': w.get('resets_at'), 'plan_type': rl.get('plan_type'), 'samples': 1, 'login': login}
                    else:
                        if up is not None:
                            if mm['used_min'] is None or up < mm['used_min']: mm['used_min'] = up
                            if mm['used_max'] is None or up > mm['used_max']:
                                mm['used_max'] = up; mm['resets_at'] = w.get('resets_at')
                        mm['samples'] += 1
                if rl.get('rate_limit_reached_type'):
                    events.append({'provider': 'codex', 'kind': 'cap_hit', 'ts': ts, 'session': s, 'account': a,
                                   'limit_type': rl.get('rate_limit_reached_type'),
                                   'resets_at': (rl.get('primary') or {}).get('resets_at'), 'cwd': cwd})
                tot = (p.get('info') or {}).get('total_token_usage')
                if not tot: continue
                k = h64('%s|%s|%s' % (s, ts, tot.get('total_tokens')))
                if k in seen:
                    stats['codex_dupes'] += 1; prev = tot; continue
                seen.add(k)
                lu = (p.get('info') or {}).get('last_token_usage') or {}
                if prev is not None and tot == prev: continue          # meter-only update, no new usage
                # a forked/resumed file starts with the parent's cumulative total: count only its last call, never the baseline
                reset = prev is None or any((tot.get(x) or 0) < (prev.get(x) or 0) for x in tot)
                last = {x: lu.get(x) or 0 for x in CODEX_KEYS}
                d = last if reset else {x: (tot.get(x) or 0) - (prev.get(x) or 0) for x in CODEX_KEYS}
                if reset: stats['codex_baseline_skipped'] += 1
                prev = tot
                # an inconsistent delta (a key that disappears reads as a negative one) falls back to a valid last call
                if not codex_split_ok(d):
                    d = last if not reset and codex_split_ok(last) and any(last.values()) else None
                    if d is None: stats['codex_invalid_split'] += 1; continue
                if not any(d.values()): continue
                provider = 'alex' if is_alex_tier(model) else 'codex'
                if provider == 'alex': bridged[s] = 'codex'
                b = buckets[(provider, str(last_reset), model, effort, ts[:13], s, a, *resolve_project(cwd, repo, logged_branch=branch), branch or '')]
                lc = 'lc_' if (lu.get('input_tokens') or d['input_tokens']) > 272000 else ''   # OpenAI long-context tier: >272K input per request
                # input_tokens already holds cache reads and cache writes (usage.input_tokens_details is its breakdown)
                b[lc + 'input_uncached'] += d['input_tokens'] - d['cached_input_tokens'] - d['cache_write_input_tokens']
                b[lc + 'cache_read'] += d['cached_input_tokens']
                b[lc + 'cache_write'] += d['cache_write_input_tokens']
                b[lc + 'output'] += d['output_tokens']            # includes reasoning
                b['reasoning'] += d['reasoning_output_tokens']
                b['requests'] += 1
                sess(provider, s, ts, d['input_tokens'] + d['output_tokens'], cwd=cwd, branch=branch, repo=repo, account=a, login=login)

# ---------------- alex ----------------
# ~/.alex/sessions/<folder slug>/<run id>.jsonl, and <run id>/<subagent>.jsonl for each subagent (its own session_meta and turns).
# usage.input is fresh input only (input + cacheRead = the prompt); usage.output is the completion and already holds
# reasoningTokens. alex logs a cost of zero and has no list price: every request takes the unpriced path (pricing.py).
def alex():
    files = sorted(recent(list(walk(os.path.join(H, '.alex', 'sessions'), '.jsonl'))))
    stats['alex_files'] = len(files)
    seen = set()
    for _i, f in enumerate(files):
        try:
            objs, how = file_objs('alex', f)
        except Exception as e:
            failed(e, 'corrupt_archive' if f.endswith('.zst') and not isinstance(e, PermissionError) else None); continue
        prog('alex', _i + 1, len(files), f, how)
        sid = model = None; project = (None, 'no_folder_read'); cwd = None; meta = False
        for o in objs:
            if o.get('type') == 'session_meta':
                if not meta:
                    meta = True; sid = o.get('run_id') if isinstance(o.get('run_id'), str) and o.get('run_id') else None
                    model = o.get('model') if isinstance(o.get('model'), str) and o.get('model') else None
                    cwd = o.get('cwd') if isinstance(o.get('cwd'), str) and o.get('cwd') else None
                    project = resolve_project(cwd)
                continue
            t = o.get('ts_utc_ms')
            if type(t) not in (int, float) or t <= 0: continue
            ts = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(t / 1000.0))
            if ts < CUT_TS: continue
            s = sid or os.path.basename(f).split('.jsonl')[0]
            k = (s, t, o.get('turn'))
            if k in seen:
                stats['alex_dupes'] += 1; continue
            seen.add(k)
            u = {x: max(0, int(v)) for x, v in (o.get('usage') or {}).items()}
            i, cr, cw, out = u.get('input', 0), u.get('cacheRead', 0), u.get('cacheWrite', 0), u.get('output', 0)
            b = buckets[('alex', '', model or 'unknown', '', ts[:13], s, 'unknown', *project, '')]
            b['input_uncached'] += i; b['cache_read'] += cr; b['cache_write'] += cw; b['output'] += out
            b['reasoning'] += u.get('reasoningTokens', 0)
            b['requests'] += 1
            sess('alex', s, ts, i + cr + cw + out, cwd=cwd)

# ---------------- Antigravity ----------------
QRE = re.compile(r'RESOURCE_EXHAUSTED|quota|rate.?limit|exhausted|limit reached|usage limit', re.I)
MRE = re.compile(r'Gemini [0-9][A-Za-z0-9 .()\-]{0,30}')

# A whole stamp, with no fraction or glog's six digits, then whitespace or the end of the line:
# '10:00:099.000000' or '10:00:09.1234567' is no stamp, never a shorter one.
# glog writes ASCII digits only: a fullwidth or other non-ASCII digit is no stamp either.
GLOG = re.compile(r'^[IWEF]([0-9]{2})([0-9]{2}) ([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{6}))?(?=\s|$)')
AUTH = re.compile(r'applyAuthResult: email=([^,\s]+)')
ISO_AT = re.compile(r'(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d+))?')

def _utc_epoch(*fields, _memo={}):
    """UTC epoch seconds of (year, month, day, hour, minute, second), or None when a field is out of range:
    month 13, Feb 30 or hour 27 is rejected, never rolled over into a later time."""
    if fields not in _memo:
        import calendar, datetime
        try: _memo[fields] = calendar.timegm(datetime.datetime(*fields).timetuple())
        except (ValueError, OverflowError): _memo[fields] = None
    return _memo[fields]

def _span_us(ep, frac):
    """The microseconds a stamp can stand for: one instant with six fraction digits, the whole second with none."""
    base = int(ep) * 10**6
    if not frac: return (base, base + 10**6 - 1)
    frac = frac[:6]
    unit = 10 ** (6 - len(frac))
    return (base + int(frac) * unit, base + int(frac) * unit + unit - 1)

def glog_at(line, year):
    """glog prefix 'I1108 16:09:31.123456' (host-local, no year) -> (first, last) UTC microsecond it can stand for."""
    m = GLOG.match(line)
    if not m: return None
    ep = _utc_epoch(year, *(int(g) for g in m.groups()[:5]))
    return None if ep is None else _span_us(ep - TZ_OFF_H * 3600, m.group(6))

def iso_at(ts):
    """A transcript's UTC 'created_at' -> (first, last) microsecond it can stand for, or None."""
    m = ISO_AT.match(ts or '')
    if not m: return None
    ep = _utc_epoch(*(int(g) for g in m.groups()[:6]))
    return None if ep is None else _span_us(ep, m.group(7))

def us_iso(us):
    return time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(us // 10**6))

AGY_NAME = re.compile(rb'(gemini-4-[a-z]+|gemini-helium|gemini-3\.\d-flash|claude-(?:opus|sonnet|haiku)-\d-\d)')
AGY_LSI = re.compile(rb'\n\x0flast_step_index\x12([\x00-\x7f])')
AGY_ENUM = re.compile(rb'MODEL_PLACEHOLDER_M\d+')
AGY_CID = re.compile(r'(?:cascade|conversation|trajectory)[_ ]?[iI][dD]["=: ]+([0-9a-f]{8}-[0-9a-f-]{27})')
AGY_RESET = re.compile(r'Resets in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?')

def agy_gen_rows(dbp):
    """Generation records of one conversation: (last_step_index, model enum, model names in the record). Read-only."""
    import contextlib, sqlite3
    try:
        with contextlib.closing(sqlite3.connect('file:%s?mode=ro' % dbp, uri=True, timeout=10)) as c:
            rows = c.execute('select data from gen_metadata').fetchall()
    except Exception as e:
        if error_class(e) == 'missing_table': return None
        failed(e)
        return []
    out = []
    for (d,) in rows:
        if not isinstance(d, (bytes, bytearray)): continue
        m = AGY_LSI.search(d)
        if not m: continue
        try: lsi = int(d[m.end(): m.end() + m.group(1)[0]])
        except ValueError: continue
        e = AGY_ENUM.search(d)
        out.append((lsi, e.group().decode() if e else None, [n.decode() for n in AGY_NAME.findall(d)]))
    return out

def agy_folder(uris):
    """workspace_uris (a JSON list of URIs) -> the first local file:// folder, else None. A malformed value is None."""
    from urllib.parse import unquote
    try: uris = json.loads(uris) if isinstance(uris, str) else None
    except (ValueError, RecursionError): return None
    for u in uris if isinstance(uris, list) else []:
        if not isinstance(u, str): continue
        try: p = urlsplit(u)
        except ValueError: continue
        if p.scheme != 'file' or p.netloc not in ('', 'localhost') or not p.path: continue
        path = unquote(p.path)
        if '\x00' in path: continue
        if re.match(r'/[A-Za-z]:[/\\]', path): path = path[1:]            # file:///C:/... on Windows
        return path
    return None

AGY_SUMMARIES = 'conversation_summaries.db'
agy_project_warnings = Counter()

def agy_project_warning(kind):
    """The summaries database names folders, not usage: a problem reading it limits project attribution only.
    It is counted by class, never as a scan error, and carries no path."""
    agy_project_warnings[kind] += 1
    stats['project_attribution_warnings'] = dict(agy_project_warnings)

def agy_folders(base, root):
    """conversation id -> workspace folder, from conversation_summaries.db. Reads only the id and the folder.
    The live database is never opened: the file and its -wal/-shm sidecars are copied into a private
    temporary folder, the copy is read read-only and then removed. No lock is taken on the original and
    nothing is written next to it. Progress names the file by a fixed ~/-relative label, never its path."""
    import contextlib, shutil, sqlite3, tempfile
    from urllib.parse import quote
    dbp = os.path.join(base, AGY_SUMMARIES)
    try:
        os.stat(dbp)
    except OSError as e:
        # Recent transcripts with no summaries file: their usage stays no_folder_read.
        agy_project_warning('missing_file' if _is_absent(e) else error_class(e))
        return {}
    prog('antigravity', 0, 0, '~/.gemini/%s/%s' % (root, AGY_SUMMARIES))
    tmp = None
    try:
        tmp = tempfile.mkdtemp(prefix='worthit-agy-')
        copy = os.path.join(tmp, AGY_SUMMARIES)
        shutil.copyfile(dbp, copy)
        for side in ('-wal', '-shm'):
            try: shutil.copyfile(dbp + side, copy + side)
            except OSError as e:
                if not _is_absent(e): raise
        p = copy.replace(os.sep, '/')
        uri = 'file:' + quote(p if p.startswith('/') else '/' + p) + '?mode=ro'
        with contextlib.closing(sqlite3.connect(uri, uri=True, timeout=0)) as c:
            tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if 'conversation_summaries' not in tables:
                agy_project_warning('missing_table'); return {}
            columns = {r[1] for r in c.execute('PRAGMA table_info(conversation_summaries)')}
            if not {'conversation_id', 'workspace_uris'} <= columns:
                agy_project_warning('unknown_layout'); return {}
            c.text_factory = bytes                        # decoded per row below, so one bad cell loses one row
            rows = c.execute('SELECT conversation_id, workspace_uris FROM conversation_summaries').fetchall()
    except Exception as e:
        # A copy that fails or is corrupt: transcript usage is still counted, as no_folder_read.
        agy_project_warning(error_class(e))
        return {}
    finally:
        if tmp: shutil.rmtree(tmp, ignore_errors=True)
    text = lambda v: v.decode('utf-8') if isinstance(v, bytes) else v
    out = {}
    for cid, uris in rows:
        try: cid, folder = text(cid), agy_folder(text(uris))
        except Exception: continue                        # one malformed or undecodable row never stops the others
        if isinstance(cid, str) and folder: out[cid] = folder
    return out

def antigravity():
    model = ''
    config_errors = Counter()
    def config_error(error=None, kind=None):
        config_errors[kind or error_class(error)] += 1
    for sp in ('.gemini/antigravity-cli/settings.json', '.gemini/antigravity/settings.json', '.gemini/settings.json'):
        cfg = jload(os.path.join(H, sp), config_error)
        if isinstance(cfg, dict):
            mv = cfg.get('model')
            if isinstance(mv, dict): mv = mv.get('name')
            if mv: model = str(mv); break
    stats_models = defaultdict(int)
    enum_names, conv_models = {}, defaultdict(list)
    logins, model_tl, step_keys = [], [], defaultdict(int)
    yr = int(time.strftime('%Y', time.gmtime(NOW)))
    log_files_by_root = {}
    unreadable_logs = set()
    # Login evidence is kept per log file: one file is one process, and its login lines say which account that
    # process ran as. A file also names the conversations it ran (AGY_CID) and spans its first to last stamped line.
    log_rec, by_cid, root_logins = {}, defaultdict(lambda: defaultdict(list)), defaultdict(list)
    for root in ('antigravity-cli', 'antigravity'):
        base = os.path.join(H, '.gemini', root)
        log_files_by_root[root] = sorted(recent(dir_entries(os.path.join(base, 'log'), '.log') + dir_entries(base, '.log')))
        for f in log_files_by_root[root]:
            prog('antigravity', 0, 0, f)
            rec = {'logins': [], 'first': None, 'last': None, 'cids': set()}
            try:
                with open(f, errors='replace') as fh:
                    for l in fh:
                        if 'cascade' in l or 'conversation' in l or 'trajectory' in l: rec['cids'].update(AGY_CID.findall(l))
                        if not GLOG.match(l): continue
                        at = glog_at(l, yr)
                        if not at: continue               # a malformed stamp neither moves the span nor binds a login
                        if rec['first'] is None: rec['first'] = at
                        rec['last'] = at
                        ma = AUTH.search(l)
                        if ma: rec['logins'].append((*at, tag(ma.group(1))))
                        for mm in MRE.findall(l):
                            if len(model_tl) < 50000: model_tl.append((us_iso(at[0]), mm.strip(), os.path.basename(f)))
            except OSError as e:
                unreadable_logs.add(f)
                failed(e)
                continue
            rec['logins'].sort()
            log_rec[f] = rec
            logins.extend((us_iso(lo), a) for lo, _, a in rec['logins']); root_logins[root].extend(rec['logins'])
            if rec['first']:      # a file with no valid stamped line spans no time and binds no step
                for cid in rec['cids']: by_cid[root][cid].append(rec)
    logins.sort()
    for v in root_logins.values(): v.sort()
    # Times are (first, last) microsecond a stamp can stand for. A login counts at a step or cap when it may be at or
    # before it. The account is the one every such login after the last login surely before it names: two accounts
    # (logins at one instant, in one second with no subsecond part, or both possibly before the step) are unknown.
    def file_login(rec, at):
        """The account of a log file at a time: None before its first login, 'unknown' when the latest logins disagree."""
        before = [x for x in rec['logins'] if x[0] <= at[1]]
        if not before: return None
        cutoff = max((lo for lo, hi, _ in before if hi <= at[0]), default=before[0][0])
        latest = {a for _, hi, a in before if hi >= cutoff}
        return latest.pop() if len(latest) == 1 else 'unknown'
    def root_only(root, at):
        """The root's account when every login line of the root names the same one, from its first login on."""
        tl = root_logins[root]
        return tl[0][2] if tl and tl[0][0] <= at[1] and len({a for _, _, a in tl}) == 1 else None
    def step_login(root, sid, ts):
        """The account whose evidence binds a step: every log file of the root that names the conversation and spans
        the step's time agrees on one account, or no file does and the root has one account. Else unknown."""
        at = iso_at(ts)
        if not at: return 'unknown'
        found = {file_login(r, at) or root_only(root, at) for r in by_cid[root].get(sid, ())
                 if r['first'][0] <= at[1] and at[0] <= r['last'][1]}
        if not found: return root_only(root, at) or 'unknown'
        return found.pop() if len(found) == 1 and None not in found else 'unknown'
    for root in ('antigravity-cli', 'antigravity'):
        base = os.path.join(H, '.gemini', root)
        gens = {}
        for dbp in recent(dir_entries(os.path.join(base, 'conversations'), '.db')):
            prog('antigravity', 0, 0, dbp)
            gens[os.path.basename(dbp)[:-3]] = agy_gen_rows(dbp)
        missing_metadata = {sid for sid, rows in gens.items() if rows is None}
        gens = {sid: rows for sid, rows in gens.items() if rows is not None}
        co = defaultdict(Counter)
        for rows in gens.values():
            for _, en, names in rows:
                if en:
                    for n in set(names): co[en][n] += 1
        enum_name = {en: c.most_common(1)[0][0] for en, c in co.items() if c}
        enum_names.update(enum_name)
        folders = None                            # read on the first conversation with a transcript
        for conv in dir_entries(os.path.join(base, 'brain')):
            if not is_dir_checked(conv, 'agy brain'): continue
            lg = os.path.join(conv, '.system_generated', 'logs')
            f = os.path.join(lg, 'transcript_full.jsonl')
            try:
                os.stat(f)
            except OSError as e:
                if _is_absent(e):
                    f = os.path.join(lg, 'transcript.jsonl')
                else:
                    failed(e)
                    continue
            if not recent([f]): continue
            step_model_of = {}
            for lsi, en, names in gens.get(os.path.basename(conv), []):
                step_model_of[lsi + 1] = enum_name.get(en) or (names[0] if names else '')
            tl_conv = conv_models[os.path.basename(conv)]
            sid = os.path.basename(conv)
            if folders is None: folders = agy_folders(base, root)
            project = None
            try:
                with open(f, errors='replace') as fh:
                    lines = fh.readlines()
            except OSError as e:
                failed(e); continue
            stats['agy_files'] += 1
            prog('antigravity', 0, 0, f)
            complete_models = True
            observed_usage = False
            if lines:
                for l in lines:
                    has_tok = '"input_tokens"' in l
                    if not has_tok and not ('"SYSTEM_MESSAGE"' in l[:200] or '"ERROR' in l[:200]):
                        continue
                    try:
                        o = json.loads(l)
                    except ValueError:
                        complete_models = False
                        continue
                    ts = (o.get('created_at') or '')
                    if ts < CUT_TS: continue
                    if not has_tok or 'input_tokens' not in o:
                        c = o.get('content')
                        c = c if isinstance(c, str) else json.dumps(c)
                        mt = QRE.search(c or '')
                        if mt and o.get('type') != 'USER_INPUT' and len(events) < 5000:
                            events.append({'provider': 'antigravity', 'kind': 'quota_text', 'ts': ts, 'session': sid,
                                           'step_type': o.get('type'), 'status': o.get('status'),
                                           'text': c[max(0, mt.start() - 120): mt.start() + 240]})
                        continue
                    i, cr, out = o.get('input_tokens') or 0, o.get('cache_read_tokens') or 0, o.get('output_tokens') or 0
                    for kk in o: step_keys[kk] += 1          # discover where (if anywhere) a per-step model lives
                    md = o.get('metadata') if isinstance(o.get('metadata'), dict) else {}
                    step_model = (o.get('model') or o.get('model_name') or o.get('modelName') or o.get('generator_model')
                                  or md.get('model') or md.get('model_name') or step_model_of.get(o.get('step_index')) or '')
                    observed_usage = True
                    complete_models &= bool(step_model)
                    if step_model and (not tl_conv or tl_conv[-1][1] != step_model): tl_conv.append([ts[:19], step_model])
                    stats['agy_steps_with_model' if step_model else 'agy_steps_without_model'] += 1
                    if project is None:
                        try: project = resolve_project(folders.get(sid), label='antigravity workspace folder')
                        except Exception: project = (None, 'no_folder_read')
                    b = buckets[('antigravity', root, step_model or model, '' if step_model else 'settings_label', ts[:13], sid, step_login(root, sid, ts), *project, '')]
                    b['input_uncached'] += i; b['cache_read'] += cr; b['output'] += out
                    b['reasoning'] += o.get('thinking_tokens') or 0
                    b['requests'] += 1
                    sess('antigravity', sid, ts, i + cr + out)
            if sid in missing_metadata and not (observed_usage and complete_models):
                failed(kind='missing_table')
        # log files: model names and quota messages
        logs = log_files_by_root[root]
        for f in logs:
            if f in unreadable_logs: continue
            try:
                with open(f, errors='replace') as fh:
                    txt = fh.read()
            except OSError as e:
                failed(e)
                continue
            for mm in MRE.findall(txt): stats_models[mm.strip()] += 1
            if 'RESOURCE_EXHAUSTED' not in txt: continue
            cid = (Counter(AGY_CID.findall(txt)).most_common(1) or [(None, 0)])[0][0]
            seen_s = set()
            for l in txt.splitlines():
                if 'RESOURCE_EXHAUSTED' not in l or 'agent executor error' not in l: continue
                at = glog_at(l, yr); mr = AGY_RESET.search(l)
                t = us_iso(at[0]) if at else None
                if not t or not mr or t[:19] in seen_s: continue
                seen_s.add(t[:19])
                left = int(mr.group(1) or 0) * 3600 + int(mr.group(2) or 0) * 60 + float(mr.group(3) or 0)
                import calendar
                ep_ = calendar.timegm(time.strptime(t[:19], '%Y-%m-%dT%H:%M:%S'))
                events.append({'provider': 'antigravity', 'kind': 'cap', 'ts': t, 'session': cid, 'file': os.path.basename(f),
                               'resets_at': int(ep_ + left), 'resets_in_hours': round(left / 3600, 2),
                               'text': l[l.find('RESOURCE_EXHAUSTED'):][:160], 'account': (file_login(log_rec[f], at) or root_only(root, at) or 'unknown') if f in log_rec else 'unknown'})
    if config_errors:
        if not model and stats['agy_steps_without_model']:
            for kind, count in config_errors.items():
                errors[(reader, kind)] += count
        else:
            stats['optional_config_errors'] = dict(config_errors)
    return {'settings_model': model, 'log_model_mentions': dict(stats_models),
            'logins': sorted(set(a for _, a in logins)), 'login_timeline': [{'ts': t, 'account': a} for t, a in logins if True][:2000],
            'model_timeline': [{'ts': t, 'model': m, 'file': fl} for t, m, fl in model_tl], 'step_keys': dict(step_keys),
            'host_tz_offset_hours': TZ_OFF_H, 'model_enums': enum_names, 'conv_model_timeline': dict(conv_models)}

def meter_dirs(include_worthit=False):
    dirs = []
    state_dir = os.environ.get('METER_STATE_DIR')
    if state_dir:
        dirs.append(state_dir)
    am_home = os.environ.get('AM_HOME', '')
    if os.path.isabs(am_home):
        dirs.append(os.path.join(am_home, 'meter'))
    if include_worthit:
        dirs.append(os.path.join(H, '.worthit'))
    dirs.extend((os.path.join(H, '.automagik', 'meter'),
                 os.path.join(H, 'Library/Application Support/automagik'),
                 os.path.join(os.environ.get('XDG_STATE_HOME', os.path.join(H, '.local/state')), 'automagik')))

    seen = set()
    for directory in dirs:
        try:
            info = os.stat(directory)
        except OSError:
            # Let file_present handle missing files and report read errors.
            yield directory
            continue
        identity = (info.st_dev, info.st_ino)
        if identity not in seen:
            seen.add(identity)
            yield directory

def meter_log():
    out = []
    for d in meter_dirs(include_worthit=True):
        f = os.path.join(d, 'claude-limits.jsonl')
        if not file_present(f, 'meter log'): continue
        try:
            with open(f, errors='replace') as fh:
                lines = fh.readlines()
        except OSError as e:
            failed(e); continue
        if lines:
            for l in lines:
                try: r = json.loads(l)
                except ValueError: continue
                if (r.get('ts') or '') < CUT_TS: continue
                sd, fh5 = r.get('seven_day') or {}, r.get('five_hour') or {}
                out.append([r.get('ts'), r.get('session'), r.get('account'), r.get('model'), sd.get('used_percentage'), sd.get('resets_at'),
                            fh5.get('used_percentage'), fh5.get('resets_at')])
    seen = set(); out = [r for r in sorted(out, key=lambda r: r[0] or '') if not (tuple(r) in seen or seen.add(tuple(r)))]
    stats['meter_readings'] = len(out)
    return out

def meter_usage():
    """omp and dsh usage, hourly rows, from the Automagik usagemeter store on this machine (opened read-only)."""
    out = []
    for d in meter_dirs():
        f = os.path.join(d, 'meter.db')
        if not file_present(f, 'meter store'): continue
        prog('meter', 0, 0, f)
        try:
            import contextlib, sqlite3
            with contextlib.closing(sqlite3.connect('file:' + f + '?mode=ro', uri=True, timeout=10)) as c:
                tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                if 'usage' in tables:
                    for r in c.execute("SELECT id, hour_ms, harness, model, input_uncached, cache_read, cache_write_5m + cache_write_1h, output, reasoning, events, reported_usd "
                                       "FROM usage WHERE harness IN ('omp', 'dsh-tui') AND hour_ms >= ?", (int(CUT_M * 1000),)):
                        out.append(list(r))
                elif not ({'repo', 'pr', 'merged_ms'} <= {row[1] for row in c.execute('PRAGMA table_info(pr)')}):
                    failed(kind='missing_table')
        except Exception as e:
            failed(e)
    return out

# RFC 0009: the counting rules of this extractor. The same number as "version" in rules.json (a remote machine gets this file alone).
RULES_VERSION = 2
res = {'rules_version': RULES_VERSION, 'host': HOST, 'generated_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(NOW)), 'days': DAYS, 'since': CUT_TS}
agy_info = {}
for name, fn in (('claude', claude), ('codex', codex), ('antigravity', antigravity), ('alex', alex)):
    reader = name
    t0 = time.time()
    try:
        r = fn()
        if name == 'antigravity': agy_info = r or {}
    except Exception as e:
        failed(e)
    stats[name + '_seconds'] = round(time.time() - t0, 1)

reader = 'claude'
res['accounts'] = {'claude_current_login': claude_account(), 'antigravity': agy_info}
res['token_semantics'] = {
    'input_uncached': 'fresh input, excludes cached (codex: input_tokens - cached_input_tokens - cache_write_input_tokens)',
    'cache_read': 'cached input read', 'cache_write': 'cache creation (claude; codex if reported)',
    'output': 'output; codex and alex include reasoning, claude includes thinking', 'reasoning': 'subset of output where reported'}
# 'account' keeps its old meaning (claude: tag, codex: reset anchor, agy: root) so merge_usage.py still works;
# 'login' is the new per-session account tag used to split windows per account.
res['buckets'] = [dict(provider=k[0], account=k[1], model=k[2], effort=k[3], hour=k[4], session=k[5], login=k[6], project=k[7], project_why=k[8], branch=k[9] or None, **({'bridged_from': bridged[k[5]]} if k[0] == 'alex' and k[5] in bridged else {}), **v) for k, v in sorted(buckets.items(), key=lambda kv: tuple('' if x is None else str(x) for x in kv[0]))]
res['meters'] = sorted(meters.values(), key=lambda m: (str(m['resets_at']), m['slot'], m['hour']))
res['events'] = sorted(events, key=lambda e: str(e.get('ts')))
res['sessions'] = sorted(sessions.values(), key=lambda s: s['first'])
res['meter_readings'] = meter_log()
reader = 'meter'
res['meter_usage'] = meter_usage()
res['meter_usage_fields'] = ['id', 'hour_ms', 'harness', 'model', 'input_uncached', 'cache_read', 'cache_write', 'output', 'reasoning', 'events', 'reported_usd']
res['meter_fields'] = ['ts', 'session', 'label', 'model', 'week_pct', 'week_reset', 'five_h_pct', 'five_h_reset']
cache_close()
res['stats'] = dict(stats)
res['errors'] = [{'provider': p, 'class': c, 'count': n} for (p, c), n in sorted(errors.items())]
res['error_count'] = sum(errors.values())
json.dump(res, sys.stdout, separators=(',', ':'))
