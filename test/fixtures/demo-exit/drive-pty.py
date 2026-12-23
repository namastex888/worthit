"""Run a command with stdin and stdout on one pseudo-terminal, answer its questions and print what it drew.

argv: a JSON list of [text to wait for, seconds to hold, keys to send], then the command.
"""
import errno
import fcntl
import json
import os
import pty
import select
import struct
import subprocess
import sys
import termios
import time

steps, command = json.loads(sys.argv[1]), sys.argv[2:]
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 1000, 140, 0, 0))
child = subprocess.Popen(command, stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
deadline, seen, drawn, problem = time.monotonic() + 15, None, bytearray(), None
while True:
    now = time.monotonic()
    if now > deadline:
        problem = 'the run did not end in 15 s'
        child.kill()
        break
    if steps:
        text, hold, keys = steps[0]
        if seen is None and text.encode() in drawn:
            seen = now
        if seen is not None and now - seen >= hold:
            os.write(master, keys.encode())
            steps.pop(0)
            seen = None
    if not select.select([master], [], [], 0.05)[0]:  # the output is read while the run is alive, or it would block
        continue
    try:
        chunk = os.read(master, 65536)
    except OSError as error:
        if error.errno != errno.EIO:
            raise
        chunk = b''  # Linux reports EIO when the run has closed its side.
    if not chunk:
        break
    drawn.extend(chunk)
code = child.wait()
os.close(master)
sys.stdout.buffer.write(drawn)
sys.stdout.flush()
if not problem and steps:
    problem = f'the run ended with exit {code} before: {steps[0][0]}'
sys.exit(problem or code)
