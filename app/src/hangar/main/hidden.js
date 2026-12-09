// Starting a PowerShell helper that outlives Hangar, with no window (the updaters' "after Hangar closes" steps).
//
// Two things get in the way on Windows:
//  - a *detached* powershell.exe started from Node has no console, and PowerShell then quits at once
//    without running the script;
//  - a child Node starts normally sits in Node's job object and dies when Hangar quits.
// (wscript + a .vbs in %TEMP% would dodge both, but security software blocks Electron starting that.)
// So Hangar starts a short-lived hidden PowerShell (normal child, hidden console) whose only job is
// Start-Process of the real helper: Node's job lets grandchildren break away, so the helper is outside
// it, keeps running after Hangar quits, and gets its own hidden console. Full System32 paths throughout.
import { spawn } from 'node:child_process';
import path from 'node:path';

export const POWERSHELL = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const FLAGS = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden'];

// The outer PowerShell's command: start the helper script hidden and return.
export function launcherCommand(ps1, powershell = POWERSHELL) {
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const inner = [...FLAGS, '-File', `"${ps1}"`].map(q).join(',');
  return `Start-Process -FilePath ${q(powershell)} -WindowStyle Hidden -ArgumentList ${inner}`;
}

// ps1: the script file (already written). Resolves once the helper has been started (the short-lived
// PowerShell has exited), so quit Hangar only after that: quitting first would take the launcher with it.
// Rejects if PowerShell can't be started or doesn't hand over within `timeout` ms.
export function runHiddenPowerShell(ps1, { spawnImpl = spawn, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(POWERSHELL, [...FLAGS, '-Command', launcherCommand(ps1)], { stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => reject(new Error('The update helper didn’t start.')), timeout);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`The update helper didn’t start (PowerShell exit ${code}).`));
    });
  });
}
