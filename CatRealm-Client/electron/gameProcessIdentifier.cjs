const { execFile } = require('child_process');
const { open, unlink } = require('fs/promises');
const path = require('path');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

async function getWindowProcessNames(sources) {
  const windows = sources.flatMap(({ id }) => {
    const match = /^window:(\d+):\d+$/.exec(id);
    return match ? [{ id, handle: match[1] }] : [];
  });
  if (!windows.length) return new Map();

  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CatRealmWindowProcess {
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
}
'@
$processNames = @{}
Get-CimInstance Win32_Process -Property Name,ProcessId | ForEach-Object {
    $processNames[[uint32]$_.ProcessId] = $_.Name
}
$windows = ConvertFrom-Json ([Console]::In.ReadToEnd())
$matches = foreach ($window in $windows) {
    [uint32]$ownerId = 0
    [void][CatRealmWindowProcess]::GetWindowThreadProcessId([IntPtr]::new([long]$window.Handle), [ref]$ownerId)
    if ($ownerId -ne 0 -and $processNames.ContainsKey($ownerId)) {
        @{ id = $window.Id; processName = $processNames[$ownerId] }
    }
}
ConvertTo-Json -InputObject @($matches | Where-Object { $_ }) -Compress
`;

  const pending = execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 10_000 },
  );
  // A failed or timed-out PowerShell process can close stdin before it reads the request.
  pending.child.stdin.on('error', () => {});
  pending.child.stdin.end(JSON.stringify(windows));
  const { stdout } = await pending;
  return new Map(JSON.parse(stdout).map(({ id, processName }) => [id, processName]));
}

async function saveGameProcessJson(directory, games) {
  const json = JSON.stringify(games, null, 2);
  for (let number = 1; ; number += 1) {
    const suffix = number === 1 ? '' : ` (${number})`;
    const filename = `catrealm-game-processes${suffix}.json`;
    const destination = path.join(directory, filename);
    let file;
    try {
      file = await open(destination, 'wx');
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    try {
      await file.writeFile(json);
      await file.close();
      return filename;
    } catch (error) {
      await file.close().catch(() => {});
      await unlink(destination).catch(() => {});
      throw error;
    }
  }
}

module.exports = { getWindowProcessNames, saveGameProcessJson };
