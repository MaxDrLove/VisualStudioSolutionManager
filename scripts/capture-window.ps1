<#
.SYNOPSIS
  Captures the VS Code window that hosts a given process (Windows only).
.DESCRIPTION
  Walks up the process tree from -ProcessId (typically the extension host) to the first process that owns a
  top-level window - the VS Code main process - optionally resizes that window, then renders it with
  PrintWindow(PW_RENDERFULLCONTENT) so the capture works even when other windows overlap it.
.EXAMPLE
  ./capture-window.ps1 -ProcessId 1234 -Output shot.png -Width 1480 -Height 920
#>
param(
  [Parameter(Mandatory)][int]$ProcessId,
  [string]$Output,
  [int]$Width = 0,
  [int]$Height = 0
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CaptureNative {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hwnd, int x, int y, int width, int height, bool repaint);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
}
'@
# Per-monitor DPI awareness: sizes and captures are in physical pixels.
[void][CaptureNative]::SetProcessDpiAwarenessContext([IntPtr]::new(-4))

$window = [IntPtr]::Zero
$current = $ProcessId
for ($depth = 0; $depth -lt 8 -and $window -eq [IntPtr]::Zero; $depth++) {
  $process = Get-Process -Id $current -ErrorAction SilentlyContinue
  if ($process -and $process.MainWindowHandle -ne [IntPtr]::Zero) { $window = $process.MainWindowHandle; break }
  $parent = (Get-CimInstance Win32_Process -Filter "ProcessId=$current").ParentProcessId
  if (-not $parent) { break }
  $current = $parent
}
if ($window -eq [IntPtr]::Zero) { throw "No window found for process $ProcessId or its parents." }

if ($Width -gt 0 -and $Height -gt 0) {
  # Requested size is in logical pixels (100% scaling); convert with the window's DPI.
  $scale = [CaptureNative]::GetDpiForWindow($window) / 96.0
  [void][CaptureNative]::ShowWindow($window, 9)   # SW_RESTORE: leave maximized/minimized state
  [void][CaptureNative]::MoveWindow($window, 40, 40, [int]($Width * $scale), [int]($Height * $scale), $true)
}
if (-not $Output) { return }

$rect = New-Object CaptureNative+RECT
[void][CaptureNative]::GetWindowRect($window, [ref]$rect)
$bitmap = New-Object System.Drawing.Bitmap ($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$hdc = $graphics.GetHdc()
$ok = [CaptureNative]::PrintWindow($window, $hdc, 2)   # PW_RENDERFULLCONTENT renders Chromium content
$graphics.ReleaseHdc($hdc)
$graphics.Dispose()
if (-not $ok) { throw 'PrintWindow failed.' }
New-Item -ItemType Directory -Force (Split-Path $Output) | Out-Null
$bitmap.Save($Output, [System.Drawing.Imaging.ImageFormat]::Png)
$bitmap.Dispose()
Write-Output "$Output ($($rect.Right - $rect.Left)x$($rect.Bottom - $rect.Top))"
