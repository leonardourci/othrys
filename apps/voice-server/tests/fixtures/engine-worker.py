import json
import os
from pathlib import Path
import struct
import sys
import time

root = Path(__file__).parent
root.joinpath('worker.pid').write_text(str(os.getpid()))

def wait_for_release(name):
    deadline = time.monotonic() + 15
    root.joinpath(name + '.entered').touch()
    while root.joinpath(name + '.hold').exists():
        if time.monotonic() >= deadline:
            sys.exit(1)
        time.sleep(0.01)

def send(value):
    body = json.dumps(value).encode()
    sys.stdout.buffer.write(struct.pack('<I', len(body)) + body)
    sys.stdout.buffer.flush()

def read_bytes():
    size = sys.stdin.buffer.read(4)
    if len(size) != 4:
        sys.exit(0)
    return sys.stdin.buffer.read(struct.unpack('<I', size)[0])

wait_for_release('load')
send({'text': None, 'error': None})
while True:
    read_bytes()
    read_bytes()
    wait_for_release('transcribe')
    send({'text': 'Fixture transcription', 'error': None, 'audio_seconds': 0.5, 'decode_ms': 2.0, 'inference_ms': 3.0})
