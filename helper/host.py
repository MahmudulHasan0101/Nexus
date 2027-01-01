import json, os, signal, struct, subprocess, sys, tempfile

LIMIT = 20000

def run(msg):
    cwd = os.path.expanduser(msg.get('cwd') or '~')
    timeout = min(max(int(msg.get('timeout') or 120), 1), 600)
    command = msg['command']
    if os.name == 'nt':
        script = ('[Console]::OutputEncoding=[Text.Encoding]::UTF8\n$PSDefaultParameterValues["Get-Content:Encoding"]="utf8"\n' + command +
                  '\nexit $(if ($?) {0} elseif ($LASTEXITCODE) {$LASTEXITCODE} else {1})')
        args = ['powershell', '-NoProfile', '-NonInteractive', '-Command', script]
        extra = {'creationflags': subprocess.CREATE_NO_WINDOW}
    else:
        args = ['/bin/bash', '-c', command]
        extra = {'start_new_session': True}
    with tempfile.TemporaryFile() as out:
        p = subprocess.Popen(args, cwd=cwd, stdin=subprocess.DEVNULL, stdout=out,
                             stderr=subprocess.STDOUT, **extra)
        note = ''
        try:
            p.wait(timeout)
        except subprocess.TimeoutExpired:
            if os.name == 'nt':
                subprocess.run(['taskkill', '/T', '/F', '/PID', str(p.pid)], capture_output=True)
            else:
                os.killpg(p.pid, signal.SIGKILL)
            p.wait()
            note = f'\n[Stopped after {timeout} seconds]'
        size = out.seek(0, 2)
        out.seek(0)
        if size <= LIMIT:
            data = out.read()
        else:
            head = out.read(LIMIT // 2)
            out.seek(size - LIMIT // 2)
            data = head + b'\n[... middle cut ...]\n' + out.read()
    return {'code': p.returncode, 'output': data.decode('utf-8', 'replace') + note}

length = sys.stdin.buffer.read(4)
if length:
    try:
        answer = run(json.loads(sys.stdin.buffer.read(struct.unpack('=I', length)[0])))
    except Exception as e:
        answer = {'error': str(e)}
    body = json.dumps(answer).encode()
    sys.stdout.buffer.write(struct.pack('=I', len(body)) + body)
    sys.stdout.buffer.flush()
