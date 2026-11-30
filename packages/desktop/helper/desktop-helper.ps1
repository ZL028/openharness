# OpenHarness desktop helper: a long-running Windows PowerShell 5.1 process that
# answers JSON-line requests on stdin with JSON-line responses on stdout.
# It uses UI Automation (accessibility tree) to find and operate controls, and
# SendInput / GDI for keyboard, mouse and screenshots. Nothing to install.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class OhNative {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }

  const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1, KEYEVENTF_KEYUP = 2, KEYEVENTF_UNICODE = 4;

  /** Types arbitrary text (including CJK) as Unicode key events, independent of the keyboard layout. */
  public static void TypeText(string text) {
    foreach (char c in text) {
      if (c == '\n') { Key(0x0D); continue; }
      if (c == '\r') continue;
      INPUT[] inputs = new INPUT[2];
      inputs[0].type = INPUT_KEYBOARD; inputs[0].u.ki.wScan = c; inputs[0].u.ki.dwFlags = KEYEVENTF_UNICODE;
      inputs[1].type = INPUT_KEYBOARD; inputs[1].u.ki.wScan = c; inputs[1].u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
      SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
      System.Threading.Thread.Sleep(2);
    }
  }

  static void Key(ushort vk) {
    INPUT[] inputs = new INPUT[2];
    inputs[0].type = INPUT_KEYBOARD; inputs[0].u.ki.wVk = vk;
    inputs[1].type = INPUT_KEYBOARD; inputs[1].u.ki.wVk = vk; inputs[1].u.ki.dwFlags = KEYEVENTF_KEYUP;
    SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void Click(int x, int y, string button, bool twice) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(30);
    uint down = button == "right" ? 0x0008u : 0x0002u;
    uint up = button == "right" ? 0x0010u : 0x0004u;
    int times = twice ? 2 : 1;
    for (int i = 0; i < times; i++) {
      INPUT[] inputs = new INPUT[2];
      inputs[0].type = INPUT_MOUSE; inputs[0].u.mi.dwFlags = down;
      inputs[1].type = INPUT_MOUSE; inputs[1].u.mi.dwFlags = up;
      SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
      System.Threading.Thread.Sleep(60);
    }
  }

  /** Windows only lets the foreground process change focus; a synthetic Alt press lifts that restriction. */
  public static bool Focus(IntPtr hWnd) {
    if (IsIconic(hWnd)) ShowWindow(hWnd, 9);
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    bool ok = SetForegroundWindow(hWnd);
    System.Threading.Thread.Sleep(150);
    return ok;
  }
}
'@
[OhNative]::SetProcessDPIAware() | Out-Null

$UIA = [System.Windows.Automation.AutomationElement]
$Tree = [System.Windows.Automation.TreeScope]
$refs = @{}
$shots = @{}

function To-Int($v) { if ([double]::IsInfinity($v) -or [double]::IsNaN($v)) { return 0 }; return [int]$v }

function Window-Info($el) {
  $c = $el.Current
  $r = $c.BoundingRectangle
  $proc = ''
  try { $proc = (Get-Process -Id $c.ProcessId).ProcessName } catch {}
  [ordered]@{ handle = [int64]$c.NativeWindowHandle; title = $c.Name; process = $proc; pid = $c.ProcessId; className = $c.ClassName
    x = (To-Int $r.X); y = (To-Int $r.Y); width = (To-Int $r.Width); height = (To-Int $r.Height); minimized = [OhNative]::IsIconic([IntPtr][int64]$c.NativeWindowHandle) }
}

function Top-Windows {
  $all = $UIA::RootElement.FindAll($Tree::Children, [System.Windows.Automation.Condition]::TrueCondition)
  $list = @()
  foreach ($el in $all) {
    try { if ($el.Current.NativeWindowHandle -ne 0 -and $el.Current.Name -and -not $el.Current.BoundingRectangle.IsEmpty -and -not [double]::IsInfinity($el.Current.BoundingRectangle.Width)) { $list += $el } } catch {}
  }
  return $list
}

function Find-Window($spec) {
  if ($null -eq $spec -or "$spec" -eq '') { throw 'window is required' }
  $windows = Top-Windows
  $text = "$spec".Trim()
  if ($text -match '^\d+$') {
    foreach ($w in $windows) { if ([int64]$w.Current.NativeWindowHandle -eq [int64]$text) { return $w } }
    foreach ($w in $windows) { if ([int64]$w.Current.ProcessId -eq [int64]$text) { return $w } }
  }
  foreach ($w in $windows) { if ($w.Current.Name -eq $text) { return $w } }
  foreach ($w in $windows) { if ($w.Current.Name -like "*$text*") { return $w } }
  foreach ($w in $windows) {
    try { if ((Get-Process -Id $w.Current.ProcessId).ProcessName -like "$text*") { return $w } } catch {}
  }
  throw "No window matches '$text'. Call desktop_windows to list open windows."
}

function Element-Line($el, $ref, $depth) {
  $c = $el.Current
  $type = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
  $parts = @("$('  ' * $depth)[$ref] $type")
  if ($c.Name) { $parts += '"' + ($c.Name -replace '\s+', ' ').Substring(0, [Math]::Min(80, $c.Name.Length)) + '"' }
  if ($c.AutomationId -and $c.AutomationId.Length -lt 40) { $parts += "id=$($c.AutomationId)" }
  try {
    $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $v = $vp.Current.Value
    if ($v) { $parts += 'value="' + ($v -replace '\s+', ' ').Substring(0, [Math]::Min(80, $v.Length)) + '"' }
  } catch {}
  try {
    $tp = $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    $parts += "toggle=$($tp.Current.ToggleState)"
  } catch {}
  if (-not $c.IsEnabled) { $parts += '(disabled)' }
  if ($c.HasKeyboardFocus) { $parts += '(focused)' }
  return ($parts -join ' ')
}

function Inspect($opt) {
  $window = Find-Window $opt.window
  $maxDepth = if ($opt.max_depth) { [int]$opt.max_depth } else { 12 }
  $maxNodes = if ($opt.max_nodes) { [int]$opt.max_nodes } else { 400 }
  $script:refs = @{}
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $lines = New-Object System.Collections.Generic.List[string]
  $count = 0
  $stack = New-Object System.Collections.Stack
  $stack.Push(@($window, 0))
  while ($stack.Count -gt 0 -and $count -lt $maxNodes) {
    $item = $stack.Pop()
    $el = $item[0]; $depth = $item[1]
    try { if ($el.Current.IsOffscreen -and $depth -gt 0) { continue } } catch { continue }
    $count++
    $ref = "e$count"
    $script:refs[$ref] = $el
    $lines.Add((Element-Line $el $ref $depth))
    if ($depth -ge $maxDepth) { continue }
    $children = New-Object System.Collections.Generic.List[object]
    $child = $walker.GetFirstChild($el)
    while ($null -ne $child) { $children.Add($child); $child = $walker.GetNextSibling($child) }
    for ($i = $children.Count - 1; $i -ge 0; $i--) { $stack.Push(@($children[$i], ($depth + 1))) }
  }
  $info = Window-Info $window
  $note = if ($stack.Count -gt 0) { "`n(stopped at $maxNodes elements; raise max_nodes or inspect a narrower window)" } else { '' }
  return "Window `"$($info.title)`" ($($info.process), handle $($info.handle)) at $($info.x),$($info.y) size $($info.width)x$($info.height)`n" + ($lines -join "`n") + $note
}

function Get-Ref($ref) {
  $el = $script:refs["$ref"]
  if ($null -eq $el) { throw "Unknown element ref '$ref'. Refs are only valid after the latest desktop_inspect; inspect again." }
  return $el
}

function Center($el) {
  $r = $el.Current.BoundingRectangle
  if ($r.IsEmpty) { throw 'The element has no on-screen bounds.' }
  return @([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
}

function Focus-WindowOf($el) {
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $node = $el
  while ($null -ne $node -and $node.Current.NativeWindowHandle -eq 0) { $node = $walker.GetParent($node) }
  if ($null -ne $node) { [OhNative]::Focus([IntPtr][int64]$node.Current.NativeWindowHandle) | Out-Null }
}

function Click($opt) {
  $button = if ($opt.button) { "$($opt.button)" } else { 'left' }
  $double = [bool]$opt.double
  if ($opt.ref) {
    $el = Get-Ref $opt.ref
    if ($button -eq 'left' -and -not $double -and -not $opt.mouse) {
      foreach ($pattern in @([System.Windows.Automation.InvokePattern]::Pattern, [System.Windows.Automation.SelectionItemPattern]::Pattern, [System.Windows.Automation.TogglePattern]::Pattern)) {
        try {
          $p = $el.GetCurrentPattern($pattern)
          if ($p -is [System.Windows.Automation.InvokePattern]) { $p.Invoke() }
          elseif ($p -is [System.Windows.Automation.SelectionItemPattern]) { $p.Select() }
          else { $p.Toggle() }
          return "Activated $($opt.ref) via $($pattern.ProgrammaticName -replace 'Identifiers.Pattern','')."
        } catch {}
      }
    }
    Focus-WindowOf $el
    $pt = Center $el
    [OhNative]::Click($pt[0], $pt[1], $button, $double)
    return "Clicked $($opt.ref) at screen $($pt[0]),$($pt[1])."
  }
  if ($null -ne $opt.x -and $null -ne $opt.y) {
    $x = [double]$opt.x; $y = [double]$opt.y
    if ($opt.window) {
      $window = Find-Window $opt.window
      $handle = [int64]$window.Current.NativeWindowHandle
      $shot = $script:shots["$handle"]
      if ($null -eq $shot) { throw 'Take a desktop_screenshot of this window first; x/y are coordinates in that screenshot.' }
      [OhNative]::Focus([IntPtr]$handle) | Out-Null
      $x = $shot.originX + $x / $shot.scale; $y = $shot.originY + $y / $shot.scale
    }
    [OhNative]::Click([int]$x, [int]$y, $button, $double)
    return "Clicked at screen $([int]$x),$([int]$y)."
  }
  throw 'Provide ref, or x and y.'
}

function TypeText($opt) {
  $text = "$($opt.text)"
  if ($opt.ref) {
    $el = Get-Ref $opt.ref
    if ($opt.replace) {
      try {
        $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        if (-not $vp.Current.IsReadOnly) { $vp.SetValue($text); return "Set value of $($opt.ref)." }
      } catch {}
    }
    Focus-WindowOf $el
    try { $el.SetFocus() } catch {}
  } elseif ($opt.window) {
    $window = Find-Window $opt.window
    [OhNative]::Focus([IntPtr][int64]$window.Current.NativeWindowHandle) | Out-Null
  }
  if ($text -match '[^\x00-\x7F]') {
    # Input methods (e.g. a Chinese IME) intercept synthetic key events, so non-ASCII text is pasted
    # and the user's clipboard is restored afterwards.
    $previous = $null
    try { $previous = Get-Clipboard -Raw } catch {}
    Set-Clipboard -Value $text
    [System.Windows.Forms.SendKeys]::SendWait('^v')
    Start-Sleep -Milliseconds 300
    if ($null -ne $previous) { Set-Clipboard -Value $previous }
    return "Pasted $($text.Length) characters."
  }
  [OhNative]::TypeText($text)
  return "Typed $($text.Length) characters."
}

function SendKeys($opt) {
  if ($opt.window) {
    $window = Find-Window $opt.window
    [OhNative]::Focus([IntPtr][int64]$window.Current.NativeWindowHandle) | Out-Null
  }
  [System.Windows.Forms.SendKeys]::SendWait("$($opt.keys)")
  return "Sent keys $($opt.keys)."
}

function Launch($opt) {
  $params = @{ FilePath = "$($opt.program)"; PassThru = $true }
  if ($opt.args) { $params.ArgumentList = @($opt.args) }
  $p = Start-Process @params
  Start-Sleep -Milliseconds 1500
  return "Started $($opt.program) (pid $($p.Id)). Call desktop_windows to find its window."
}

function Screenshot($opt) {
  $maxWidth = if ($opt.max_width) { [int]$opt.max_width } else { 1280 }
  $handle = 0
  if ($opt.window) {
    $window = Find-Window $opt.window
    $handle = [int64]$window.Current.NativeWindowHandle
    if ($opt.bring_to_front -ne $false) { [OhNative]::Focus([IntPtr]$handle) | Out-Null }
    $r = $window.Current.BoundingRectangle
    $bounds = New-Object System.Drawing.Rectangle([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height)
  } else {
    $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  }
  if ($bounds.Width -le 0 -or $bounds.Height -le 0) { throw 'The window has no visible area (minimized?).' }
  $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $g.Dispose()
  $scale = [Math]::Min(1.0, $maxWidth / [double]$bounds.Width)
  if ($scale -lt 1.0) {
    $w = [int]($bounds.Width * $scale); $h = [int]($bounds.Height * $scale)
    $small = New-Object System.Drawing.Bitmap($w, $h)
    $g2 = [System.Drawing.Graphics]::FromImage($small)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g2.DrawImage($bmp, 0, 0, $w, $h)
    $g2.Dispose(); $bmp.Dispose(); $bmp = $small
  }
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $result = [ordered]@{ data = [Convert]::ToBase64String($ms.ToArray()); width = $bmp.Width; height = $bmp.Height; originX = $bounds.X; originY = $bounds.Y; scale = $scale }
  $bmp.Dispose(); $ms.Dispose()
  $script:shots["$handle"] = $result
  return $result
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    $a = $req.args
    $result = switch ($req.cmd) {
      'ping' { 'pong' }
      'windows' { @(Top-Windows | ForEach-Object { Window-Info $_ }) }
      'inspect' { Inspect $a }
      'click' { Click $a }
      'type' { TypeText $a }
      'key' { SendKeys $a }
      'launch' { Launch $a }
      'screenshot' { Screenshot $a }
      default { throw "Unknown command $($req.cmd)" }
    }
    $out = [ordered]@{ id = $id; ok = $true; result = $result }
  } catch {
    $out = [ordered]@{ id = $id; ok = $false; error = "$($_.Exception.Message)" }
  }
  [Console]::Out.WriteLine(($out | ConvertTo-Json -Depth 6 -Compress))
  [Console]::Out.Flush()
}
