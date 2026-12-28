import { execFile } from "child_process";
import path from "path";

// Goes up from this process to the first one with a window: Claude Desktop, a terminal or an IDE.
// A parent that started after its child is another process that got the old one's ID.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
$all = @{}
Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate, Name | ForEach-Object { $all[[int]$_.ProcessId] = $_ }
$current = $all[__PID__]
for ($i = 0; $current -and $i -lt 15; $i++) {
  $parent = $all[[int]$current.ParentProcessId]
  if (-not $parent -or $parent.CreationDate -gt $current.CreationDate -or $parent.Name -eq 'explorer.exe') { break }
  $process = Get-Process -Id $parent.ProcessId -ErrorAction SilentlyContinue
  if ($process -and $process.MainWindowHandle -ne 0) { [Console]::Out.Write($process.MainWindowHandle.ToInt64()); break }
  $current = $parent
}`;

/**
 * The handle of the window this server was started from, in the form MSAL takes, or undefined when there is
 * none. Windows puts the sign-in window in front of it; without one it can open behind other windows.
 */
export function findParentWindow(): Promise<Buffer | undefined> {
  if (process.platform !== "win32") return Promise.resolve(undefined);
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const command = Buffer.from(SCRIPT.replace("__PID__", String(process.pid)), "utf16le").toString("base64");
  return new Promise((resolve) => {
    execFile(
      powershell,
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", command],
      { timeout: 8000, windowsHide: true },
      (error, stdout) => resolve(error ? undefined : toHandle(stdout))
    );
  });
}

export function toHandle(text: string): Buffer | undefined {
  if (!/^[1-9]\d{0,18}$/.test(text.trim())) return undefined;
  const handle = Buffer.alloc(8);
  handle.writeBigUInt64LE(BigInt(text.trim()));
  return handle;
}
