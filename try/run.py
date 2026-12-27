"""Scripted try of two computer-use helpers. No model takes part: it measures what one would be given and what really happened."""
import base64, http.server, json, os, pathlib, queue, re, shutil, subprocess, sys, threading, time, traceback

SYSTEM = sys.argv[1]
LINUX = SYSTEM == 'linux'
OUT = pathlib.Path(os.environ['OUT']); OUT.mkdir(exist_ok=True)
HERE = pathlib.Path(__file__).parent
results, seen = {}, {'form': None, 'long': 0, 'long_at': 0}
start = time.monotonic()

def note(*words):
    line = ' '.join(map(str, [f'[{time.monotonic() - start:6.1f}]', *words])); print(line)
    with open(OUT / 'log.txt', 'a') as f: f.write(line + '\n')

class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.send_header('content-type', 'text/html'); self.end_headers()
        self.wfile.write((HERE / 'form.html').read_bytes())
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length'])))
        if self.path == '/form': seen['form'] = body
        else: seen['long'], seen['long_at'] = body['length'], time.monotonic(); seen.setdefault('times', []).append((round(time.monotonic() - start, 2), body['length']))
        self.send_response(204); self.end_headers()
    def log_message(self, *a): pass

server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Page)
threading.Thread(target=server.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{server.server_port}/'

def sh(args, timeout=30):
    at = time.monotonic()
    try: r = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired: return -1, 'TIMEOUT', timeout * 1000
    return r.returncode, r.stdout + r.stderr, round((time.monotonic() - at) * 1000)

def png_size(data): return int.from_bytes(data[16:20], 'big'), int.from_bytes(data[20:24], 'big')
def jpeg_size(data):
    i = 2
    while i < len(data):
        marker, size = data[i + 1], int.from_bytes(data[i + 2:i + 4], 'big')
        if marker in (0xC0, 0xC1, 0xC2): return int.from_bytes(data[i + 7:i + 9], 'big'), int.from_bytes(data[i + 5:i + 7], 'big')
        i += 2 + size
    return 0, 0

class Mcp:
    def __init__(self, args):
        self.p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=open(OUT / 'mcp.log', 'a'), text=True)
        self.mail, self.n, self.steps = {}, 0, []
        threading.Thread(target=self.sort, daemon=True).start()
        self.hello = self.ask('initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'try', 'version': '1'}})
        self.p.stdin.write(json.dumps({'jsonrpc': '2.0', 'method': 'notifications/initialized'}) + '\n'); self.p.stdin.flush()
    def sort(self):
        for line in self.p.stdout:
            m = json.loads(line)
            if m.get('id') in self.mail: self.mail[m['id']].put(m)
    def ask(self, method, params, timeout=40):
        self.n += 1; n = self.n; self.mail[n] = queue.Queue()
        self.p.stdin.write(json.dumps({'jsonrpc': '2.0', 'id': n, 'method': method, 'params': params}) + '\n'); self.p.stdin.flush()
        m = self.mail[n].get(timeout=timeout)
        return m.get('result', {'isError': True, 'content': [{'type': 'text', 'text': json.dumps(m.get('error'))}]})
    def call(self, tool, args, label=None, keep=False):
        at = time.monotonic(); r = self.ask('tools/call', {'name': tool, 'arguments': args}); ms = round((time.monotonic() - at) * 1000)
        text = '\n'.join(c['text'] for c in r.get('content', []) if c['type'] == 'text')
        images = [(c['mimeType'], base64.b64decode(c['data'])) for c in r.get('content', []) if c['type'] == 'image']
        tokens = len(text) // 4
        for kind, data in images:
            w, h = png_size(data) if 'png' in kind else jpeg_size(data); tokens += w * h // 750
            if label: (OUT / f'cua-{label}.{"png" if "png" in kind else "jpg"}').write_bytes(data)
        step = {'tool': tool, 'label': label, 'ms': ms, 'text_chars': len(text), 'images': len(images), 'about_tokens': tokens, 'error': bool(r.get('isError'))}
        self.steps.append(step); note('cua', json.dumps(step))
        if r.get('isError') or keep: note('  ', text[:900].replace('\n', '\n   '))
        return r.get('structuredContent') or {}, text, images

def front():
    if LINUX: return {'window': sh(['xdotool', 'getactivewindow', 'getwindowname'])[1].strip(), 'mouse': sh(['xdotool', 'getmouselocation'])[1].strip()}
    return {'app': sh(['osascript', '-e', 'tell application "System Events" to get name of first process whose frontmost is true'])[1].strip()}

def attempt(name):
    def wrap(work):
        note('=====', name)
        try: results[name] = work() or 'done'; time.sleep(.2)
        except Exception as e: results[name] = f'FAILED {type(e).__name__}: {e}'; traceback.print_exc()
        note('  =>', json.dumps(results[name], default=str)[:1500])
        (OUT / 'results.json').write_text(json.dumps(results, indent=1, default=str))
    return wrap

EDIT_FILE = pathlib.Path.home() / 'try-note.txt'
def open_apps():
    seen['form'] = None; seen['long'] = 0; EDIT_FILE.write_text('first line\n')
    profile = OUT.parent / f'chrome-{time.time_ns()}'
    chrome = 'google-chrome' if LINUX else '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    flags = [f'--user-data-dir={profile}', '--no-first-run', '--no-default-browser-check', '--force-renderer-accessibility', '--window-size=900,700', '--window-position=20,20', '--remote-debugging-port=9333']
    if not LINUX: flags += ['--use-mock-keychain']
    apps = [subprocess.Popen([chrome, *flags, URL], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)]
    if LINUX: sh(['xdotool', 'search', '--sync', '--onlyvisible', '--name', 'Try form'], 25)
    time.sleep(3 if LINUX else 7)
    if LINUX:
        apps.append(subprocess.Popen(['mousepad', str(EDIT_FILE)], stderr=subprocess.DEVNULL)); time.sleep(2)
        apps.append(subprocess.Popen(['xterm', '-T', 'The person works here', '-geometry', '60x12+850+500'])); time.sleep(2)
        sh(['bash', '-c', 'xdotool search --name "The person works here" windowactivate --sync windowraise']); time.sleep(1)
    else:
        sh(['open', '-a', 'TextEdit', str(EDIT_FILE)]); time.sleep(3)
        sh(['open', '-a', 'Finder', str(pathlib.Path.home())]); time.sleep(2)
        sh(['osascript', '-e', 'tell application "Finder" to activate']); time.sleep(1)
    return apps

def close_apps(apps):
    for a in apps: a.kill()
    if not LINUX: sh(['killall', '-9', 'TextEdit'])
    time.sleep(1)

# --- Cua Driver -----------------------------------------------------------------------------------------------
DRIVER = 'cua-driver' if LINUX else '/Applications/CuaDriver.app/Contents/MacOS/cua-driver'
SOCKET = '/tmp/cua-try.sock'
apps = open_apps()
note('front', front())
daemon = None
def serve():
    global daemon
    if LINUX: daemon = subprocess.Popen([DRIVER, 'serve', '--socket', SOCKET, '--grant', 'existing-profile'], stdout=open(OUT / 'serve.log', 'a'), stderr=subprocess.STDOUT)
    else: sh(['open', '-n', '-g', '/Applications/CuaDriver.app', '--args', 'serve', '--socket', SOCKET, '--grant', 'existing-profile', '--no-automation-prompts'])
    for _ in range(40):
        if 'daemon is running' in sh([DRIVER, 'status', '--socket', SOCKET])[1]: break
        time.sleep(.5)
serve()

@attempt('cua: status')
def _():
    said = {k: sh([DRIVER, *v])[1][:1800] for k, v in {'version': ['--version'], 'telemetry': ['telemetry', 'status', '--json'], 'status': ['status', '--socket', SOCKET]}.items()}
    if not LINUX: said['permissions'] = sh([DRIVER, 'permissions', 'status', '--json'])[1][:1200]
    return said

mcp = Mcp([DRIVER, 'mcp', '--socket', SOCKET])

@attempt('cua: what an agent carries')
def _():
    out = {}
    for name, args in {'all tools': None, 'packed (default)': [DRIVER, 'mcp'] + (['--direct'] if not LINUX else [])}.items():
        m = mcp if args is None else Mcp(args)
        tools = m.ask('tools/list', {})['tools']
        out[name] = {'tools': len(tools), 'about_tokens': (len(json.dumps(tools)) + len(m.hello.get('instructions') or '')) // 4}
        if args: m.p.kill()
    return out

def windows():
    _, text, _ = mcp.call('list_windows', {})
    data = _windows_json = None
    s = mcp.ask('tools/call', {'name': 'list_windows', 'arguments': {}}).get('structuredContent') or {}
    return s.get('windows', [])

def window(title):
    for _ in range(20):
        for w in windows():
            if title.lower() in str(w.get('title', '')).lower(): return {'pid': w['pid'], 'window_id': w['window_id']}
        time.sleep(.5)
    raise RuntimeError(f'no window {title}: ' + json.dumps([w.get('title') for w in windows()]))

def read(target, label=None, picture=False, **more):
    s, text, _ = mcp.call('get_window_state', {**target, 'tree_format': 'elements', 'include_screenshot': picture, 'session': 'try', **more}, label)
    return s.get('elements', []), text

def find(elements, words, roles=''):
    for e in elements:
        if 'statictext' in str(e.get('role', '')).lower(): continue  # the label beside a field, not the field
        if words.lower() in str(e.get('label', '')).lower() and re.search(roles, str(e.get('role', '')), re.I): return e['element_token']
    raise RuntimeError(f'no {words}/{roles} in ' + json.dumps([(e.get('role'), e.get('label')) for e in elements])[:1500])

FIELD = 'entry|text|field'

@attempt('cua: form in a browser behind another window')
def _():
    before, target = front(), window('Try form')
    (OUT / 'cua-tree.txt').write_text(mcp.call('get_window_state', {**target, 'session': 'try'}, 'form-before', keep=True)[1])
    elements, _t = read(target)
    first = len(mcp.steps)
    ways, fields = {}, (('Full name', 'Ada Example'), ('City', 'Lisbon'), ('Password', 'not-a-real-one'))
    for word, value in fields:
        for way, tool, args in (('typed behind', 'type_text', {'text': value}), ('clicked, then typed behind', 'type_text', {'text': value}), ('set behind', 'set_value', {'value': value}), ('typed in front', 'type_text', {'text': value, 'delivery_mode': 'foreground'})):
            elements, _t = read(target)
            if way.startswith('clicked'): mcp.call('click', {**target, 'element_token': find(elements, word, FIELD + '|password'), 'session': 'try'}, f'{word}: click behind', keep=True); time.sleep(.3); elements, _t = read(target)
            s, text, _i = mcp.call(tool, {**target, 'element_token': find(elements, word, FIELD + '|password'), **args, 'session': 'try'}, f'{word}: {way}', keep=True)
            ok = not mcp.steps[-1]['error']; ways[f'{word}: {way}'] = ('said yes: ' if ok else 'said no: ') + text[:170]
            if ok: break
    middle = front()
    elements, _t = read(target)
    mcp.call('run_steps', {**target, 'steps': [{'tool': 'click', 'args': {**target, 'element_token': find(elements, 'Accept', 'check')}}, {'tool': 'click', 'args': {**target, 'element_token': find(elements, 'Create account', 'button')}}], 'observe': {}, 'session': 'try'}, 'submit', keep=True)
    time.sleep(1)
    read(target, 'form-after', picture=True)
    return {'page received': seen['form'], 'front before': before, 'front while': middle, 'front after': front(), 'ways': ways}

@attempt('cua: save a file in a desktop app behind another window')
def _():
    before, target = front(), window('try-note')
    elements, _t = read(target, 'editor-before', picture=True)
    area = next(e for e in elements if re.search('text', str(e.get('role')), re.I) and 'first line' in json.dumps(e)) if any('first line' in json.dumps(e) for e in elements) else next(e for e in elements if re.search('text', str(e.get('role')), re.I))
    mcp.call('type_text', {**target, 'element_token': area['element_token'], 'text': 'written by the agent ', 'session': 'try'}, 'editor-type', keep=True)
    key = {**target, 'key': 's', 'modifiers': ['ctrl' if LINUX else 'cmd'], 'session': 'try'}
    text = mcp.call('press_key', key, 'editor-save', keep=True)[1]
    time.sleep(1.5)
    saved = 'written by the agent' in EDIT_FILE.read_text(); how = 'shortcut'
    if not saved:
        how = 'menu'; mcp.call('invoke_menu', {**target, 'path': ['File', 'Save'], 'session': 'try'}, 'editor-menu', keep=True); time.sleep(1.5)
        saved = 'written by the agent' in EDIT_FILE.read_text()
    if not saved:
        how = 'shortcut with the window in front'; mcp.call('press_key', {**key, 'delivery_mode': 'foreground'}, 'editor-save-front', keep=True); time.sleep(1.5)
        saved = 'written by the agent' in EDIT_FILE.read_text()
    read(target, 'editor-after', picture=True)
    return {'saved': saved, 'how': how, 'file': EDIT_FILE.read_text(), 'front before': before, 'front after': front()}

@attempt('cua: form through the browser connection, window behind')
def _():
    seen['form'] = None; before, target = front(), window('Try form')
    fill = lambda name, text: [{'eval': f"(e=>{{e.value='{text}';e.dispatchEvent(new Event('input',{{bubbles:true}}));return e.name}})(document.querySelector('[name={name}]'))"}]
    look = mcp.call('browser', {'pid': target['pid']}, 'browser look', keep=True)[1]
    mcp.call('browser', {'pid': target['pid'], 'steps': [*fill('name', 'Grace Example'), *fill('city', 'Porto'), *fill('password', 'not-a-real-one'), {'eval': "document.querySelector('form button').click()"}]}, 'browser fill and send', keep=True)
    time.sleep(1)
    return {'page received': seen['form'], 'front before': before, 'front after': front()}

@attempt('cua: a real click and typing with the window in front')
def _():
    before, target = front(), window('Try form')
    elements, _t = read(target)
    token = find(elements, 'Long text', FIELD)
    mcp.call('click', {**target, 'element_token': token, 'delivery_mode': 'foreground', 'session': 'try'}, 'click in front', keep=True)
    said = mcp.call('type_text', {**target, 'text': 'hello', 'delivery_mode': 'foreground', 'session': 'try'}, 'type in front', keep=True)[1]
    time.sleep(1)
    return {'letters': seen['long'], 'said': said[:300], 'front before': before, 'front after': front()}

def stop_test(begin, stop):
    seen['long'] = 0
    t = threading.Thread(target=begin, daemon=True); t.start()
    end = time.monotonic() + 20
    while seen['long'] < 5 and time.monotonic() < end: time.sleep(.02)
    at, had = time.monotonic(), seen['long']; stop(); told = time.monotonic()
    time.sleep(3)
    return {'letters at the stop': had, 'letters 3 s later': seen['long'], 'stop command ms': round((told - at) * 1000), 'last letter ms after the stop began': round((seen['long_at'] - at) * 1000), 'would have been': 200}

@attempt('cua: a picture each second')
def _():
    out = {}
    for name, args in {'jpeg 800': {'screenshot_format': 'jpeg', 'screenshot_quality': 60, 'max_image_dimension': 800}, 'jpeg 1280': {'screenshot_format': 'jpeg', 'screenshot_quality': 60, 'max_image_dimension': 1280}}.items():
        for tool, target in {'window': ('get_window_state', {**window('Try form'), 'include_accessibility_tree': False, 'display_only': True}), 'screen': ('get_desktop_state', {})}.items():
            ms, size, text = [], [], ''
            for i in range(8):
                at = time.monotonic(); _s, text, images = mcp.call(target[0] if False else tool and target[0], {**target[1], **args, 'session': 'try'}, f'{tool}-{name.replace(" ", "-")}' if i == 7 else None)
                if images: ms.append(mcp.steps[-1]['ms']); size.append(len(images[0][1]))
                time.sleep(max(0, .7 - (time.monotonic() - at)))
            out[f'{tool} {name}'] = {'pictures': len(size), 'ms': sorted(ms), 'kB': sorted(round(s / 1024) for s in size)} if size else text[:300]
    return out

@attempt('cua: memory')
def _(): return [l.strip()[:120] for l in sh(['ps', '-axo', 'rss,pcpu,args'])[1].splitlines() if 'cua-driver' in l and 'ps -axo' not in l]

MODE = 'foreground' if LINUX else 'background'
def stop_with(name, stop, delay=100):
    @attempt(f'cua: stop in the middle, {name}')
    def _():
        seen['times'] = []; target = window('Try form'); other, said = Mcp([DRIVER, 'mcp', '--socket', SOCKET]), {}
        def begin():
            try:
                s = other.ask('tools/call', {'name': 'get_window_state', 'arguments': {**target, 'tree_format': 'elements', 'include_screenshot': False, 'session': 'long'}}).get('structuredContent', {})
                other.ask('tools/call', {'name': 'click', 'arguments': {**target, 'element_token': find(s['elements'], 'Long text', FIELD), 'delivery_mode': MODE, 'session': 'long'}})
                steps = [{'tool': 'type_text', 'args': {**target, 'text': 'abcde', 'delivery_mode': MODE}} for _ in range(40)]
                done = other.ask('tools/call', {'name': 'run_steps', 'arguments': {**target, 'steps': steps, 'delay_ms': delay, 'session': 'long'}}, 12)
                text = '\n'.join(c.get('text', '') for c in done.get('content', [])); said['batch said'] = [l for l in text.splitlines() if ' ok' not in l][:4]
            except Exception as e: said['batch said'] = f'{type(e).__name__} {e}'
        r = stop_test(begin, lambda: said.update({'stop said': stop(other)}))
        time.sleep(1); r['letters at the end'] = seen['long']; r['seconds of each fifth letter'] = [round(at, 1) for at, _n in seen['times'][::5]][:24]
        try: r['next action'] = json.dumps(other.ask('tools/call', {'name': 'type_text', 'arguments': {**target, 'text': 'x', 'delivery_mode': MODE, 'session': 'long'}}, 8))[:260]
        except Exception as e: r['next action'] = f'{type(e).__name__} {e}'
        other.p.kill(); return {**r, **said}

stop_with('revoke the session', lambda other: sh([DRIVER, 'revoke', '--session', 'long', '--socket', SOCKET])[1][:200])
stop_with('close the connection', lambda other: other.p.kill() or 'connection closed')
stop_with('revoke everything', lambda other: sh([DRIVER, 'revoke', '--all', '--socket', SOCKET])[1][:200])
def restart():
    if LINUX: daemon.kill()
    else: sh(['killall', '-9', 'cua-driver'])
    time.sleep(1); serve()
restart()
stop_with('end the helper itself', lambda other: (daemon.kill() if LINUX else sh(['killall', '-9', 'cua-driver'])) or 'helper ended')
serve()
results['cua: steps'] = mcp.steps
mcp.p.kill()
if LINUX: daemon.kill()
else: sh([DRIVER, 'stop', '--socket', SOCKET])
close_apps(apps)

# --- agent-desktop --------------------------------------------------------------------------------------------
apps = open_apps(); ad_steps = []
CHROME = 'chrome' if LINUX else 'Google Chrome'
EDITOR = 'mousepad' if LINUX else 'TextEdit'
def ad(*args, keep=False):
    code, text, ms = sh(['agent-desktop', *args])
    ad_steps.append({'command': ' '.join(args)[:80], 'ms': ms, 'about_tokens': len(text) // 4, 'error': code != 0}); note('ad', json.dumps(ad_steps[-1]))
    if code or keep: note('  ', text[:900])
    try: return json.loads(text)
    except ValueError: return {'raw': text}

def refs(node, found=None):
    found = [] if found is None else found
    if isinstance(node, dict):
        if node.get('ref_id'): found.append((node['ref_id'], node.get('role', ''), node.get('name') or ''))
        for v in node.values(): refs(v, found)
    elif isinstance(node, list):
        for v in node: refs(v, found)
    return found

def ref(snap, words, roles):
    for r, role, name in refs(snap):
        if words.lower() in name.lower() and re.search(roles, role, re.I): return r
    raise RuntimeError(f'no {words}/{roles} in {refs(snap)[:40]}')

@attempt('agent-desktop: status')
def _(): return {'status': ad('status').get('data'), 'apps': json.dumps(ad('list-apps').get('data'))[:900]}

@attempt('agent-desktop: form in a browser behind another window')
def _():
    before = front(); snap = lambda: ad('snapshot', '--app', CHROME, '-i', '--compact')
    s = snap(); (OUT / 'ad-tree.json').write_text(json.dumps(s, indent=1)[:200000])
    for w, t in (('Full name', 'Ada Example'), ('City', 'Lisbon'), ('Password', 'not-a-real-one')): ad('type', ref(s, w, 'text|field|entry'), t, keep=True); s = snap(); ad('set-value', ref(s, w, 'text|field|entry'), t, keep=True) if ad_steps[-2]['error'] else None; s = snap()
    ad('check', ref(s, 'Accept', 'check'), keep=True); s = snap(); ad('click', ref(s, 'Create account', 'button'), keep=True)
    time.sleep(1); ad('screenshot', str(OUT / 'ad-form-after.png'), '--app', CHROME)
    behind = {'page received': seen['form'], 'front before': before, 'front after': front()}; seen['form'] = None; s = snap()
    for w, t in (('Full name', 'Ada Example'), ('City', 'Lisbon'), ('Password', 'not-a-real-one')): ad('--headed', 'type', ref(s, w, 'text|field|entry'), t, keep=True); s = snap()
    ad('click', ref(s, 'Create account', 'button')); time.sleep(1)
    return {'behind': behind, 'with --headed': seen['form'], 'front then': front()}

@attempt('agent-desktop: save a file in a desktop app behind another window')
def _():
    before = front(); s = ad('snapshot', '--app', EDITOR, '-i', '--compact', keep=True)
    area = next(r for r, role, name in refs(s) if re.search('text', role, re.I))
    ad('type', area, 'written by the agent ', keep=True)
    ad('press', 'ctrl+s' if LINUX else 'cmd+s', '--app', EDITOR, keep=True); time.sleep(1.5)
    saved, how = 'written by the agent' in EDIT_FILE.read_text(), 'shortcut'
    if not saved: how = '--headed shortcut'; ad('press', 'ctrl+s' if LINUX else 'cmd+s', '--app', EDITOR, '--headed', keep=True); time.sleep(1.5); saved = 'written by the agent' in EDIT_FILE.read_text()
    return {'saved': saved, 'how': how, 'file': EDIT_FILE.read_text(), 'front before': before, 'front after': front()}

@attempt('agent-desktop: stop in the middle')
def _():
    r, box = ref(ad('snapshot', '--app', CHROME, '-i', '--compact'), 'Long text', 'text|field|entry'), {}
    def begin(): box['p'] = subprocess.Popen(['agent-desktop', '--headed', 'type', r, 'abcde' * 40, '--interval-ms', '50'], stdout=open(OUT / 'ad-stop.txt', 'w'), stderr=subprocess.STDOUT, start_new_session=True)
    return stop_test(begin, lambda: os.killpg(box['p'].pid, 15))

@attempt('agent-desktop: a picture each second')
def _():
    out = {'ms': [], 'kB': []}; ad('focus-window', '--app', CHROME)
    for i in range(5): out['ms'].append((ad('screenshot', str(OUT / 'ad-shot.png'), '--app', CHROME), ad_steps[-1]['ms'])[1]); out['kB'].append(round(((OUT / 'ad-shot.png').stat().st_size if (OUT / 'ad-shot.png').exists() else 0) / 1024)); time.sleep(.5)
    return out

results['agent-desktop: steps'] = ad_steps
close_apps(apps)
(OUT / 'results.json').write_text(json.dumps(results, indent=1, default=str))
print('\n\nRESULTS\n' + json.dumps({k: v for k, v in results.items() if not k.endswith('steps')}, indent=1, default=str))
