"""Three scripted agents work in three covered windows while a person types in the front one. No AI model takes part."""
import socket; socket.getfqdn = lambda *a: 'localhost'  # its lookup makes the Mac ask about the local network
import base64, http.server, json, os, pathlib, queue, re, subprocess, threading, time, traceback

OUT, HERE = pathlib.Path(os.environ['OUT']), pathlib.Path(__file__).parent
DRIVER, SOCKET = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver', None
start, results, came = time.monotonic(), {}, []
def note(*w):
    line = ' '.join(map(str, [f'[{time.monotonic() - start:6.1f}]', *w])); print(line, flush=True)
    with open(OUT / 'demo.log', 'a') as f: f.write(line + '\n')
def sh(args, timeout=30):
    try: r = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired: return 'TIMEOUT'
    return (r.stdout + r.stderr).strip()
def script(text): return sh(['osascript', '-e', text])

class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        name = self.path.strip('/') + '.html'
        found = name in ('book.html', 'lamps.html')
        self.send_response(200 if found else 404); self.send_header('content-type', 'text/html'); self.end_headers()
        if found: self.wfile.write((HERE / name).read_bytes())
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length']))); came.append((round(time.monotonic() - start, 1), self.path, body))
        self.send_response(204); self.end_headers()
    def log_message(self, *a): pass
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Page)
threading.Thread(target=server.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{server.server_port}/'

class Agent:
    """One agent: its own connection, its own session and so its own cursor."""
    def __init__(self, name):
        self.name, self.n, self.mail = name, 0, {}
        self.p = subprocess.Popen([DRIVER, 'mcp'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=open(OUT / 'mcp.log', 'a'), text=True)
        threading.Thread(target=self.sort, daemon=True).start()
        self.ask('initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'demo', 'version': '1'}})
        self.p.stdin.write(json.dumps({'jsonrpc': '2.0', 'method': 'notifications/initialized'}) + '\n'); self.p.stdin.flush()
        self.call('start_session', {'cursor_badge': {'show_session_label': True}})
    def sort(self):
        for line in self.p.stdout:
            m = json.loads(line)
            if m.get('id') in self.mail: self.mail[m['id']].put(m)
    def ask(self, method, params):
        self.n += 1; n = self.n; self.mail[n] = queue.Queue()
        self.p.stdin.write(json.dumps({'jsonrpc': '2.0', 'id': n, 'method': method, 'params': params}) + '\n'); self.p.stdin.flush()
        m = self.mail[n].get(timeout=40)
        return m.get('result', {'isError': True, 'content': [{'type': 'text', 'text': json.dumps(m.get('error'))}]})
    def call(self, tool, args):
        at = time.monotonic(); r = self.ask('tools/call', {'name': tool, 'arguments': {**args, 'session': self.name}})
        text = '\n'.join(c['text'] for c in r.get('content', []) if c['type'] == 'text')
        note(self.name, tool, f'{round((time.monotonic() - at) * 1000)} ms', 'ERROR ' + text[:500] if r.get('isError') else text[:110].replace('\n', ' '))
        return r.get('structuredContent') or {}, text, [base64.b64decode(c['data']) for c in r.get('content', []) if c['type'] == 'image'], bool(r.get('isError'))
    def window(self, words, app=''):
        for _ in range(20):
            for w in self.call('list_windows', {})[0].get('windows', []):
                if words.lower() in str(w.get('title', '')).lower() and app.lower() in str(w.get('app_name', w.get('app', ''))).lower(): return {'pid': w['pid'], 'window_id': w['window_id']}
            time.sleep(.5)
        raise RuntimeError(f'no window {words}')
    def see(self, target, file=None):
        if file: (OUT / f'{file}.txt').write_text(self.call('get_window_state', {**target, 'tree_format': 'markdown', 'include_screenshot': False})[1])
        s, text, pictures, _ = self.call('get_window_state', {**target, 'tree_format': 'elements', 'include_screenshot': bool(file)})
        if file: [(OUT / f'{file}.png').write_bytes(p) for p in pictures]
        return s.get('elements', [])
    def find(self, target, names, roles):
        for again in range(6):
            items = [e for e in self.see(target) if 'statictext' not in str(e.get('role', '')).lower()]  # a label is not its field
            if items: break
            time.sleep(.5)
        for same in (lambda a, b: a == b, lambda a, b: a in b):
            for name in names:
                for e in items:
                    if re.search(roles, str(e.get('role', '')), re.I) and same(name.lower(), str(e.get('label', '')).lower()): return {'element_token': e['element_token']}
        raise RuntimeError(f'no {names} in ' + json.dumps([(e.get('role'), e.get('label')) for e in items])[:1500])
    def click(self, target, names, roles='button'):
        if self.call('click', {**target, **self.find(target, names, roles)})[3]: results.setdefault('refused', []).append((self.name, names[0]))

def place(app, x, y, w, h):
    return script(f'tell application "System Events" to tell process "{app}"\nset position of window 1 to {{{x}, {y}}}\nset size of window 1 to {{{w}, {h}}}\nend tell')

sh(['defaults', 'write', 'com.apple.TextEdit', 'NSFixedPitchFontSize', '-int', '19']); sh(['defaults', 'write', 'com.apple.TextEdit', 'NSFixedPitchFont', 'Menlo-Regular']); sh(['defaults', 'write', 'com.apple.dock', 'autohide', '-bool', 'true']); sh(['killall', 'Dock'])
notes = pathlib.Path.home() / 'My notes.txt'; notes.write_text('')
subprocess.Popen(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', f'--user-data-dir=/tmp/chrome-{time.time_ns()}', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--force-renderer-accessibility', URL + 'book'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(6); sh(['open', '-a', 'Calculator']); time.sleep(2); sh(['open', '-a', 'Safari', URL + 'lamps']); time.sleep(6)
note('places', place('Google Chrome', 14, 40, 560, 500), place('Calculator', 742, 44, 230, 330), place('Safari', 520, 400, 490, 340))
sh(['open', '-a', 'TextEdit', str(notes)]); time.sleep(3)
note('place', place('TextEdit', 300, 330, 470, 260)); script('tell application "TextEdit" to activate')
sh(['open', '-n', '-g', '/Applications/CuaDriver.app', '--args', 'serve', '--no-automation-prompts'])
for _ in range(40):
    if 'daemon is running' in sh([DRIVER, 'status']): break
    time.sleep(.5)
note(sh([DRIVER, 'status'])); note(sh([DRIVER, 'permissions', 'status']))
booker, counter, lighter = Agent('Agent 1'), Agent('Agent 2'), Agent('Agent 3')
form, calculator, lamps = booker.window('Book a table'), counter.window('Calculator'), lighter.window('Lamps')
booker.see(form, 'sees-form'); counter.see(calculator, 'sees-calculator'); lighter.see(lamps, 'sees-lamps')
script('tell application "TextEdit" to activate'); time.sleep(1)

TYPED = 'I keep writing here while three agents work in the windows behind this one. My mouse does not move, and my window stays in front.'
def person():
    sh(['osascript', '-e', f'tell application "System Events"\nrepeat with c in characters of "{TYPED}"\nkeystroke (c as text)\ndelay 0.13\nend repeat\nend tell'], 90)
def book():
    for label, value in (('Name', 'Ada Example'), ('Guests', '3'), ('Day', 'Friday')):
        where = booker.find(form, [label], 'field|entry|text')
        booker.call('click', {**form, **where}); time.sleep(.4)
        booker.call('type_text', {**form, **booker.find(form, [label], 'field|entry|text'), 'text': value, 'delay_ms': 60}); time.sleep(1)
    booker.click(form, ['Book a table'])
def count():
    time.sleep(1)
    for names in (['6', 'six'], ['multiply', '×'], ['7', 'seven'], ['equals', '=']): counter.click(calculator, names); time.sleep(1.6)
def light():
    time.sleep(2)
    for name in ('Kitchen', 'Hall', 'Garden', 'Desk'): lighter.click(lamps, [name]); time.sleep(1.8)

fronts, watching = [], True
def watch():
    while watching: fronts.append(script('tell application "System Events" to get name of first process whose frontmost is true')); time.sleep(.25)
mouse = lambda: sh(['osascript', '-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); const p=$.NSEvent.mouseLocation; `${p.x},${p.y}`'])
before = mouse()
film = subprocess.Popen(['screencapture', '-v', '-V', '42', '-x', str(OUT / 'demo.mov')], stdin=subprocess.DEVNULL, stdout=open(OUT / 'film.log', 'w'), stderr=subprocess.STDOUT)
time.sleep(3); threading.Thread(target=watch, daemon=True).start(); note('=== go')
def safely(name, work):
    def run():
        try: work(); results[name] = 'done'
        except Exception as e: results[name] = f'FAILED {e}'; traceback.print_exc()
        note(name, results[name][:300])
    return threading.Thread(target=run)
jobs = [safely(*j) for j in (('person', person), ('book', book), ('count', count), ('light', light))]
for j in jobs: j.start()
for j in jobs: j.join(100)
watching = False; note('=== all done'); after = mouse()
shown = counter.see(calculator, 'sees-calculator-after'); booker.see(form, 'sees-form-after'); lighter.see(lamps, 'sees-lamps-after')
script('tell application "TextEdit" to save document 1'); time.sleep(1)
results.update({'front app, every sample': {f: fronts.count(f) for f in set(fronts)}, 'mouse before': before, 'mouse after': after, 'typed text arrived whole': notes.read_text().strip() == TYPED, 'typed text': notes.read_text(),
    'pages received': came, 'calculator shows': [e.get('value') or e.get('label') or str(e)[:120] for e in shown if re.search('text', str(e.get('role', '')), re.I)]})
(OUT / 'results.json').write_text(json.dumps(results, indent=1, default=str)); note(json.dumps(results, default=str))
try: film.wait(60)
except subprocess.TimeoutExpired: film.kill()
print(sh(['ls', '-la', str(OUT)]))
