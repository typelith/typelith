# The helper of windows.mjs: one JSON command per stdin line, one JSON reply per command; "ev" lines come on their own.
param([int]$App, [string]$Out, [int]$HangMs = 2000)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Diagnostics; using System.IO; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class Soak {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public U u; }
  [StructLayout(LayoutKind.Explicit)] struct U { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy, data; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct SYSCALL_INFO { public IntPtr arg; public ushort number; public ulong waitTime; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] i, int size);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint code, uint type);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeoutW(IntPtr h, uint m, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr res);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern int GetGuiResources(IntPtr p, int flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr LoadKeyboardLayoutW(string id, uint flags);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("kernel32.dll")] public static extern bool GetExitCodeThread(IntPtr h, out uint code);
  [DllImport("kernel32.dll")] static extern IntPtr OpenThread(uint access, bool inherit, int id);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern uint SuspendThread(IntPtr h);
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GetThreadContext(IntPtr h, IntPtr context);
  [DllImport("kernel32.dll")] static extern int GetThreadDescription(IntPtr h, out IntPtr s);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationThread(IntPtr h, int kind, out SYSCALL_INFO info, int size, IntPtr len);

  public static IntPtr Window(int pid) {
    var found = IntPtr.Zero;
    EnumWindows((h, p) => {
      uint id; GetWindowThreadProcessId(h, out id);
      var s = new StringBuilder(64); GetClassNameW(h, s, 64);
      if (id == pid && IsWindowVisible(h) && s.ToString() == "LithLapisWindow") { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  // ---- stacks and dumps
  [StructLayout(LayoutKind.Sequential)] struct ADDRESS64 { public ulong Offset; public ushort Segment; public int Mode; }
  [DllImport("dbghelp.dll", CharSet = CharSet.Unicode)] static extern bool SymInitializeW(IntPtr p, string path, bool invade);
  [DllImport("dbghelp.dll")] static extern bool SymRefreshModuleList(IntPtr p);
  [DllImport("dbghelp.dll")] static extern uint SymSetOptions(uint o);
  [DllImport("dbghelp.dll")] static extern bool StackWalk64(uint machine, IntPtr p, IntPtr t, IntPtr frame, IntPtr context, IntPtr read, IntPtr access, IntPtr modbase, IntPtr translate);
  [DllImport("dbghelp.dll")] static extern bool SymFromAddr(IntPtr p, ulong addr, out ulong disp, IntPtr symbol);
  [DllImport("dbghelp.dll")] static extern ulong SymGetModuleBase64(IntPtr p, ulong addr);
  [DllImport("dbghelp.dll", SetLastError = true)] static extern bool MiniDumpWriteDump(IntPtr p, int pid, IntPtr file, int type, IntPtr ex, IntPtr user, IntPtr callback);
  [DllImport("kernel32.dll")] static extern IntPtr LoadLibraryW([MarshalAs(UnmanagedType.LPWStr)] string name);
  [DllImport("kernel32.dll")] static extern IntPtr GetProcAddress(IntPtr m, string name);

  static IntPtr process; static bool symbols;
  static readonly object dbg = new object();
  public static string Stack(int tid) {
    lock (dbg) {
      var t = OpenThread(0x1F03FF, false, tid);
      if (t == IntPtr.Zero) return "no thread";
      var raw = Marshal.AllocHGlobal(1232 + 16); var ctx = new IntPtr((raw.ToInt64() + 15) & ~15L);
      var frame = Marshal.AllocHGlobal(512); var symbol = Marshal.AllocHGlobal(88 + 1024);
      var text = new StringBuilder();
      try {
        if (!symbols) { SymSetOptions(0x6); symbols = SymInitializeW(process, null, true); } else SymRefreshModuleList(process);
        SuspendThread(t);
        for (int i = 0; i < 1232; i++) Marshal.WriteByte(ctx, i, 0);
        Marshal.WriteInt32(ctx, 0x30, 0x10000B);
        if (!GetThreadContext(t, ctx)) return "no context";
        for (int i = 0; i < 512; i++) Marshal.WriteByte(frame, i, 0);
        // STACKFRAME64: AddrPC @0, AddrReturn @16, AddrFrame @32, AddrStack @48; each { Offset @0, Segment @8, Mode @12 }.
        Marshal.WriteInt64(frame, 0, Marshal.ReadInt64(ctx, 0xF8)); Marshal.WriteInt32(frame, 12, 3);
        Marshal.WriteInt64(frame, 32, Marshal.ReadInt64(ctx, 0xA0)); Marshal.WriteInt32(frame, 44, 3);
        Marshal.WriteInt64(frame, 48, Marshal.ReadInt64(ctx, 0x98)); Marshal.WriteInt32(frame, 60, 3);
        var lib = LoadLibraryW("dbghelp.dll");
        var access = GetProcAddress(lib, "SymFunctionTableAccess64"); var modbase = GetProcAddress(lib, "SymGetModuleBase64");
        for (int n = 0; n < 48 && StackWalk64(0x8664, process, t, frame, ctx, IntPtr.Zero, access, modbase, IntPtr.Zero); n++) {
          ulong pc = (ulong)Marshal.ReadInt64(frame, 0); if (pc == 0) break;
          for (int i = 0; i < 88; i++) Marshal.WriteByte(symbol, i, 0);
          Marshal.WriteInt32(symbol, 0, 88); Marshal.WriteInt32(symbol, 80, 1000);
          string name = "?"; ulong disp = 0;
          if (SymFromAddr(process, pc, out disp, symbol)) name = Marshal.PtrToStringAnsi(new IntPtr(symbol.ToInt64() + 84));
          ulong mb = SymGetModuleBase64(process, pc); string mod = "?";
          foreach (ProcessModule m in Process.GetProcessById(target).Modules) if ((ulong)m.BaseAddress.ToInt64() == mb) mod = m.ModuleName;
          text.Append("  #").Append(n).Append(' ').Append(mod).Append('!').Append(name).Append("+0x").Append(disp.ToString("x")).Append(" (rva 0x").Append((pc - mb).ToString("x")).Append(")\n");
        }
      } finally { ResumeThread(t); CloseHandle(t); Marshal.FreeHGlobal(raw); Marshal.FreeHGlobal(frame); Marshal.FreeHGlobal(symbol); }
      return text.ToString();
    }
  }
  public static string Dump(string path) {
    using (var f = File.Create(path)) {
      if (!MiniDumpWriteDump(process, target, f.SafeFileHandle.DangerousGetHandle(), 0x1004, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero)) return "no dump " + Marshal.GetLastWin32Error();
    }
    return path;
  }

  // ---- crashes: attach as a debugger, and on a second-chance exception write the dump and the stack
  [DllImport("kernel32.dll")] static extern bool DebugActiveProcess(int pid);
  [DllImport("kernel32.dll")] static extern bool DebugSetProcessKillOnExit(bool kill);
  [DllImport("kernel32.dll")] static extern bool WaitForDebugEvent(IntPtr e, uint ms);
  [DllImport("kernel32.dll")] static extern bool ContinueDebugEvent(int pid, int tid, uint status);
  static void Debugger_() {
    if (!DebugActiveProcess(target)) { Emit("{\"ev\":\"note\"}"); return; }
    DebugSetProcessKillOnExit(false);
    var e = Marshal.AllocHGlobal(256);
    while (true) {
      if (!WaitForDebugEvent(e, 0xFFFFFFFF)) break;
      int code = Marshal.ReadInt32(e, 0), pid = Marshal.ReadInt32(e, 4), tid = Marshal.ReadInt32(e, 8);
      uint status = 0x00010002; // DBG_CONTINUE
      if (code == 1) {
        uint ex = (uint)Marshal.ReadInt32(e, 16); int first = Marshal.ReadInt32(e, 16 + 152);
        if (ex != 0x80000003 && ex != 0x4000001F) status = 0x80010001; // not handled
        if (first == 0) {
          var dump = Dump(Path.Combine(outDir, "crash.dmp"));
          Emit("{\"ev\":\"crash\",\"code\":\"0x" + ex.ToString("X8") + "\",\"dump\":" + Json(dump) + ",\"stack\":" + Json(Stack(tid)) + "}");
        }
      }
      ContinueDebugEvent(pid, tid, status);
      if (code == 5) break; // the process is gone
    }
  }

  public static string Json(string s) {
    var b = new StringBuilder("\"");
    foreach (var c in s ?? "") {
      if (c == '"' || c == '\\') b.Append('\\').Append(c);
      else if (c < 32 || c > 126) b.Append("\\u").Append(((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }
  static readonly object wire = new object();
  public static void Emit(string line) { lock (wire) { Console.Out.WriteLine(line); Console.Out.Flush(); } }

  // ---- the watched threads: the process's first (the program), the window's pump and the compositor. Away from the waits
  // they sit in at rest is time they do not answer in.
  static int target, hangMs; static string outDir;
  class Watched { public int tid; public string name; public IntPtr h; public double since = -1; public bool hung; }
  static List<Watched> watched = new List<Watched>();
  static HashSet<string> idle = new HashSet<string>();
  public static volatile bool Learning = true;
  static double longest; static List<double> busy = new List<double>();
  public static IntPtr Hwnd;
  public static void Start(int pid, int hang, string dir) {
    target = pid; hangMs = hang; outDir = dir; process = OpenProcess(0x1FFFFF, false, pid);
    new Thread(Debugger_) { IsBackground = true }.Start();
    new Thread(Watch) { IsBackground = true }.Start();
    new Thread(Pump) { IsBackground = true }.Start();
  }
  static void FindThreads() {
    Process p; try { p = Process.GetProcessById(target); } catch { return; }
    ProcessThread first = null;
    foreach (ProcessThread t in p.Threads) {
      try { if (first == null || t.StartTime < first.StartTime) first = t; } catch {}
      var h = OpenThread(0x1F03FF, false, t.Id); if (h == IntPtr.Zero) continue;
      IntPtr s; string name = ""; if (GetThreadDescription(h, out s) >= 0) name = Marshal.PtrToStringUni(s);
      if ((name == "lith-compositor" || name == "lith-win32") && !watched.Exists(w => w.tid == t.Id)) watched.Add(new Watched { tid = t.Id, name = name, h = h }); else CloseHandle(h);
    }
    if (first != null && !watched.Exists(w => w.name == "main")) watched.Add(new Watched { tid = first.Id, name = "main", h = OpenThread(0x1F03FF, false, first.Id) });
  }
  static void Watch() {
    var clock = Stopwatch.StartNew(); double found = -1000, sampled = -1000;
    while (true) {
      double now = clock.Elapsed.TotalMilliseconds;
      if (now - found > 500) { FindThreads(); found = now; }
      foreach (var w in watched) {
        uint exit; if (GetExitCodeThread(w.h, out exit) && exit != 259) continue;  // gone, as while the window closes
        if (w.name == "lith-win32") continue;  // it rests inside GetMessage whatever its number; Pump() times its answers
        SYSCALL_INFO info;
        int rc = NtQueryInformationThread(w.h, 21, out info, Marshal.SizeOf(typeof(SYSCALL_INFO)), IntPtr.Zero);
        // The number alone: a parked thread's argument is the address it waits on, which differs from one wait to the next.
        string wait = w.tid + " " + info.number;
        if (Learning && rc == 0) idle.Add(wait);
        if (rc == 0 && idle.Contains(wait)) {
          if (w.since >= 0) { double ms = now - w.since; if (w.name == "main") lock (busy) busy.Add(Math.Round(ms)); longest = Math.Max(longest, ms); if (w.hung) Emit("{\"ev\":\"note\",\"hangEnded\":" + (int)ms + "}"); }
          w.since = -1; w.hung = false; continue;
        }
        if (w.since < 0) w.since = now;
        double away = now - w.since;
        if (away > hangMs && !w.hung && !Learning) {
          w.hung = true;
          var stack = Stack(w.tid); Dump(Path.Combine(outDir, "hang-" + w.name + ".dmp"));
          Emit("{\"ev\":\"hang\",\"thread\":\"" + w.name + "\",\"ms\":" + (int)away + ",\"stack\":" + Json("waiting in " + (rc == 0 ? "syscall " + info.number : "user code") + "\n" + stack) + "}");
        }
      }
      if (now - sampled > 1000) {
        sampled = now;
        try {
          var p = Process.GetProcessById(target);
          string b; lock (busy) { b = string.Join(",", busy); busy.Clear(); }
          Emit("{\"ev\":\"sample\",\"t\":" + (int)(now / 1000) + ",\"rssKB\":" + p.WorkingSet64 / 1024 + ",\"privateKB\":" + p.PrivateMemorySize64 / 1024 + ",\"cpuMs\":" + (long)p.TotalProcessorTime.TotalMilliseconds +
            ",\"handles\":" + p.HandleCount + ",\"gdi\":" + GetGuiResources(p.Handle, 0) + ",\"user\":" + GetGuiResources(p.Handle, 1) + ",\"threads\":" + p.Threads.Count +
            ",\"pumpMaxMs\":" + (int)PumpMax + ",\"pumpOver100\":" + PumpOver100 + ",\"longestMs\":" + (int)longest + ",\"busy\":[" + b + "]}");
        } catch {}
      }
      Thread.Sleep(20);
    }
  }
  public static double PumpMax; public static int PumpOver100;
  static void Pump() {
    var sw = new Stopwatch();
    while (true) {
      if (Hwnd != IntPtr.Zero && IsWindow(Hwnd) && !Learning) {
        IntPtr r; sw.Restart(); SendMessageTimeoutW(Hwnd, 0, IntPtr.Zero, IntPtr.Zero, 0, 30000, out r);
        double ms = sw.Elapsed.TotalMilliseconds; PumpMax = Math.Max(PumpMax, ms); if (ms > 100) PumpOver100++;
        var w = watched.Find(x => x.name == "lith-win32");
        if (ms > hangMs && w != null) { Dump(Path.Combine(outDir, "hang-pump.dmp")); Emit("{\"ev\":\"hang\",\"thread\":\"lith-win32\",\"ms\":" + (int)ms + ",\"stack\":" + Json("no answer to a message\n" + Stack(w.tid)) + "}"); }
      }
      Thread.Sleep(20);
    }
  }
  public static void Settled() { Learning = false; longest = 0; PumpMax = 0; PumpOver100 = 0; lock (busy) busy.Clear(); }

  // ---- input
  static void Send(INPUT i) { SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT))); }
  public static void Mouse(uint flags, int data) { var i = new INPUT { type = 0 }; i.u.mi = new MOUSEINPUT { flags = flags, data = data }; Send(i); }
  public static void Key(ushort vk, bool up) {
    var i = new INPUT { type = 1 };
    uint extended = (vk >= 0x21 && vk <= 0x2E) || vk == 0x5D ? 1u : 0u;
    i.u.ki = new KEYBDINPUT { vk = vk, scan = (ushort)MapVirtualKeyW(vk, 0), flags = extended | (up ? 2u : 0u) }; Send(i);
  }
  public static void Text(string s) { foreach (var c in s) foreach (var up in new[] { false, true }) { var i = new INPUT { type = 1 }; i.u.ki = new KEYBDINPUT { scan = c, flags = 4u | (up ? 2u : 0u) }; Send(i); } }
}
'@
[Soak]::SetProcessDpiAwarenessContext([IntPtr]-4) | Out-Null
[Soak]::Start($App, $HangMs, $Out)

$VK = @{ Escape = 0x1B; Return = 0x0D; Tab = 0x09; space = 0x20; Up = 0x26; Down = 0x28; Left = 0x25; Right = 0x27; Home = 0x24; End = 0x23; Page_Down = 0x22; Page_Up = 0x21
  BackSpace = 0x08; Delete = 0x2E; Menu = 0x5D; F6 = 0x75; ctrl = 0x11; shift = 0x10; alt = 0x12 }
foreach ($c in 'abcdefghijklmnopqrstuvwxyz'.ToCharArray()) { $VK[[string]$c] = [int][char]::ToUpper($c) }
$hwnd = [IntPtr]::Zero

function Size() { $r = New-Object Soak+RECT; [Soak]::GetClientRect($hwnd, [ref]$r) | Out-Null; @{ width = $r.r; height = $r.b } }
function Move-To($x, $y) { $p = New-Object Soak+POINT; $p.x = [int]$x; $p.y = [int]$y; [Soak]::ClientToScreen($hwnd, [ref]$p) | Out-Null; [Soak]::SetCursorPos($p.x, $p.y) | Out-Null }
function Button([int]$b, [bool]$down) { $f = if ($b -eq 3) { if ($down) { 8 } else { 16 } } else { if ($down) { 2 } else { 4 } }; [Soak]::Mouse($f, 0) }
function Press([int]$b = 1) { Button $b $true; Start-Sleep -Milliseconds 15; Button $b $false }
function Chord([string]$chord) {
  $keys = @($chord.Split('+') | % { $VK[$_] })
  foreach ($k in $keys) { [Soak]::Key($k, $false) }
  [array]::Reverse($keys); foreach ($k in $keys) { [Soak]::Key($k, $true) }
}
# Keyboard and mouse input goes to whatever is in front: it must be the app (or a dialog of the app).
function Front() {
  if ([Soak]::GetForegroundWindow() -ne $hwnd) {
    [Soak]::Key(0x12, $false); [Soak]::SetForegroundWindow($hwnd) | Out-Null; [Soak]::Key(0x12, $true)
  }
}

function Targets() {
  $p = New-Object Soak+POINT; [Soak]::ClientToScreen($hwnd, [ref]$p) | Out-Null
  $size = Size
  $cache = New-Object Windows.Automation.CacheRequest
  foreach ($prop in 'NameProperty', 'ControlTypeProperty', 'BoundingRectangleProperty') { $cache.Add([Windows.Automation.AutomationElement]::$prop) }
  $scope = $cache.Activate()
  try { $all = [Windows.Automation.AutomationElement]::FromHandle($hwnd).FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) } finally { $scope.Dispose() }
  $found = New-Object Collections.ArrayList
  foreach ($e in $all) {
    $i = $e.Cached; $r = $i.BoundingRectangle
    if ($r.IsEmpty -or $r.Width -le 0 -or $r.Height -le 0) { continue }
    $role = $i.ControlType.ProgrammaticName.Replace('ControlType.', '')
    if ($role -notmatch 'Button|Edit|Document|CheckBox|Radio|ComboBox|ListItem|TabItem|MenuItem|Hyperlink|Slider|TreeItem|DataItem') { continue }
    $x = [int]($r.X - $p.x); $y = [int]($r.Y - $p.y)
    if ($x + $r.Width -le 0 -or $y + $r.Height -le 0 -or $x -ge $size.width -or $y -ge $size.height) { continue }
    [void]$found.Add(@{ x = $x; y = $y; w = [int]$r.Width; h = [int]$r.Height; role = $role; name = $i.Name })
  }
  , $found
}

function Run-Op($op) {
  Front
  switch ($op.kind) {
    'click' { Move-To $op.x $op.y; Press }
    'burst' { Move-To $op.x $op.y; for ($i = 0; $i -lt $op.count; $i++) { Press } }
    'context' { Move-To $op.x $op.y; Press 3 }
    'scroll' { Move-To $op.x $op.y; $d = if ($op.dy -gt 0) { -120 } else { 120 }; for ($i = 0; $i -lt [math]::Abs($op.dy); $i++) { [Soak]::Mouse(0x800, $d); Start-Sleep -Milliseconds 4 } }
    'drag' { Move-To $op.x $op.y; Button 1 $true; for ($i = 1; $i -le 6; $i++) { Start-Sleep -Milliseconds 10; Move-To ($op.x + ($op.x2 - $op.x) * $i / 6) ($op.y + ($op.y2 - $op.y) * $i / 6) }; Button 1 $false }
    'key' { for ($i = 0; $i -lt $op.count; $i++) { Chord $op.key } }
    'type' { [Soak]::Text($op.text) }
    'compose' {
      $zh = [Soak]::LoadKeyboardLayoutW('00000804', 0); $en = [Soak]::LoadKeyboardLayoutW('00000409', 0)
      [Soak]::PostMessageW($hwnd, 0x50, [IntPtr]::Zero, $zh) | Out-Null; Start-Sleep -Milliseconds 250
      foreach ($c in $op.text.ToCharArray()) { Chord ([string]$c); Start-Sleep -Milliseconds 30 }
      Start-Sleep -Milliseconds 250; Chord $op.finish; Start-Sleep -Milliseconds 100
      [Soak]::PostMessageW($hwnd, 0x50, [IntPtr]::Zero, $en) | Out-Null
    }
    'resize' {
      if ([Soak]::IsZoomed($hwnd)) { [Soak]::ShowWindow($hwnd, 9) | Out-Null }
      $w = New-Object Soak+RECT; [Soak]::GetWindowRect($hwnd, [ref]$w) | Out-Null; $c = Size
      [Soak]::SetWindowPos($hwnd, [IntPtr]::Zero, 0, 0, $op.width + ($w.r - $w.l - $c.width), $op.height + ($w.b - $w.t - $c.height), 0x4004) | Out-Null
      Start-Sleep -Milliseconds 100
    }
    'cover' { [Soak]::ShowWindow($hwnd, 6) | Out-Null; Start-Sleep -Milliseconds $op.ms; [Soak]::ShowWindow($hwnd, 9) | Out-Null; Front }
  }
}

$stdin = New-Object IO.StreamReader([Console]::OpenStandardInput(), (New-Object Text.UTF8Encoding $false))
while ($null -ne ($line = $stdin.ReadLine())) {
  try {
    $m = $line | ConvertFrom-Json
    $reply = @{ ok = 1 }
    switch ($m.cmd) {
      'window' {
        $t = Get-Date
        while ($hwnd -eq [IntPtr]::Zero) {
          $hwnd = [Soak]::Window($App)
          if (((Get-Date) - $t).TotalSeconds -gt 60 -or -not (Get-Process -Id $App -EA 0)) { throw 'no window' }
          Start-Sleep -Milliseconds 100
        }
        [Soak]::Hwnd = $hwnd
        [Soak]::SetWindowPos($hwnd, [IntPtr]::Zero, 0, 0, 0, 0, 5) | Out-Null
        Front
        $reply = Size
      }
      'settled' { [Soak]::Settled() }
      'targets' { $reply = Size; $reply.targets = Targets }
      'op' { Run-Op $m; if ([Soak]::IsWindow($hwnd)) { $reply = Size } }
      'rest' { Front; Chord 'Escape'; Chord 'Escape'; [Soak]::SetCursorPos(1279, 799) | Out-Null }
      'close' { [Soak]::PostMessageW($hwnd, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null }
    }
    [Soak]::Emit((ConvertTo-Json $reply -Compress -Depth 4))
  } catch {
    [Soak]::Emit((ConvertTo-Json @{ error = "$($_.Exception.Message) @ $($_.InvocationInfo.ScriptLineNumber)" } -Compress))
  }
}
