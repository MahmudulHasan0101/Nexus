import json, os, sys
from pathlib import Path

NAME = 'com.nexus.shell'
if len(sys.argv) != 2:
    sys.exit('Usage: python install.py <extension id from chrome://extensions>')
here = Path(__file__).resolve().parent
host = here / 'host.py'
if os.name == 'nt':
    launcher = here / 'run.bat'
    launcher.write_text(f'@echo off\n"{sys.executable}" "{host}" %*\n')
    manifest = here / f'{NAME}.json'
else:
    launcher = here / 'run.sh'
    launcher.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{host}" "$@"\n')
    launcher.chmod(0o755)
    base = 'Library/Application Support/Google/Chrome' if sys.platform == 'darwin' else '.config/google-chrome'
    manifest = Path.home() / base / 'NativeMessagingHosts' / f'{NAME}.json'
    manifest.parent.mkdir(parents=True, exist_ok=True)
manifest.write_text(json.dumps({
    'name': NAME, 'description': 'Nexus command helper', 'path': str(launcher),
    'type': 'stdio', 'allowed_origins': [f'chrome-extension://{sys.argv[1]}/']}, indent=2))
if os.name == 'nt':
    import winreg
    winreg.SetValue(winreg.HKEY_CURRENT_USER, rf'Software\Google\Chrome\NativeMessagingHosts\{NAME}',
                    winreg.REG_SZ, str(manifest))
print('Helper installed. Reload the Nexus extension.')
