# Runs a program on a Windows desktop of its own and presses keys in its window. Nobody sees that desktop, and it
# can't take the keyboard or mouse away from whoever is using the PC. (pc.mjs uses this.)
# Reads one command per line and answers each with one line:
#   start <exe>|<arguments>   starts the program: "ok <process id>"
#   key <vk> <ms>             a key press: down, repeats while it is held like Windows makes them, up
#   down <vk>  /  up <vk>     the halves of one
#   command <n>               a remote's button that isn't a key to Windows (WM_APPCOMMAND), such as channel up
#   close                     closes the window, like its X
#   quit
param([string]$Name = 'iptviewer-test')
Add-Type -ReferencedAssemblies System.Console, System.Collections, System.Collections.Concurrent, System.Runtime.InteropServices, System.Threading, System.Threading.Thread -TypeDefinition @'
using System; using System.Text; using System.Threading; using System.Runtime.InteropServices; using System.Collections.Generic; using System.Collections.Concurrent;
public static class Desk {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO { public int cb; public string r; public string desktop; public string title; public int x, y, w, h, cw, ch, fill, flags; public short show, r2; public IntPtr r3, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr p, t; public int pid, tid; }
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateDesktop(string n, IntPtr d, IntPtr m, int f, uint a, IntPtr s);
  [DllImport("user32.dll", SetLastError = true)] static extern bool SetThreadDesktop(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcess(string a, StringBuilder c, IntPtr p, IntPtr t, bool inh, uint f, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr d, EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint c, uint t);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);

  static IntPtr desk; static string name; static int pid;
  static readonly BlockingCollection<Action> work = new();

  public static void Open(string n) {
    name = n;
    var ready = new ManualResetEvent(false); Exception err = null;
    new Thread(() => {
      desk = CreateDesktop(n, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
      if (desk == IntPtr.Zero || !SetThreadDesktop(desk)) err = new Exception("desktop: " + Marshal.GetLastWin32Error());
      ready.Set();
      foreach (var a in work.GetConsumingEnumerable()) a();
    }) { IsBackground = true }.Start();
    ready.WaitOne(); if (err != null) throw err;
  }
  // Only the thread that is on the desktop can reach its windows.
  static T On<T>(Func<T> f) { T r = default; Exception e = null; var d = new ManualResetEvent(false); work.Add(() => { try { r = f(); } catch (Exception x) { e = x; } d.Set(); }); d.WaitOne(); if (e != null) throw e; return r; }

  // A window starts with the keys that are held on the real keyboard at that moment, and never hears that they were let
  // go. So it waits until nobody holds Shift, Ctrl, Alt or a Windows key.
  static void FreeKeys() {
    for (int i = 0; i < 400 && Array.Exists(new[] { 0x10, 0x11, 0x12, 0x5B, 0x5C }, vk => (GetAsyncKeyState(vk) & 0x8000) != 0); i++) {
      if (i == 40) Console.Error.WriteLine("Waiting: somebody holds Shift, Ctrl, Alt or the Windows key on this PC's keyboard");
      Thread.Sleep(50);
    }
  }
  public static int Start(string exe, string args) { FreeKeys(); return On(() => {
    var si = new STARTUPINFO { desktop = "winsta0\\" + name }; si.cb = Marshal.SizeOf(si);
    if (!CreateProcess(exe, new StringBuilder("\"" + exe + "\" " + args), IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, null, ref si, out var pi)) throw new Exception("start: " + Marshal.GetLastWin32Error());
    return pid = pi.pid;
  }); }
  static IntPtr Window() {
    var found = IntPtr.Zero;
    EnumDesktopWindows(desk, (h, _) => {
      var c = new StringBuilder(200); var t = new StringBuilder(300);
      GetClassName(h, c, 200); GetWindowText(h, t, 300); GetWindowThreadProcessId(h, out int p);
      if (p == pid && IsWindowVisible(h) && c.ToString() == "Chrome_WidgetWin_1" && t.ToString().StartsWith("IPTViewer")) found = h;
      return true;
    }, IntPtr.Zero);
    if (found == IntPtr.Zero) throw new Exception("no window");
    return found;
  }
  static readonly HashSet<int> extended = new() { 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5D, 0xA6, 0xA7, 0xAC, 0xB0, 0xB1, 0xB2, 0xB3 };
  static void Send(int vk, bool down, bool repeat) {
    uint sc = MapVirtualKey((uint)vk, 0); if (sc == 0) sc = vk switch { 0xA6 => 0x6A, 0xA7 => 0x69, 0xAC => 0x32, _ => 0 };
    long l = 1 | ((long)sc << 16) | (extended.Contains(vk) ? 1L << 24 : 0) | (down ? (repeat ? 1L << 30 : 0) : (1L << 30 | 1L << 31));
    PostMessage(Window(), down ? 0x100u : 0x101u, (IntPtr)vk, (IntPtr)l);
  }
  public static void Down(int vk, bool repeat) => On(() => { Send(vk, true, repeat); return 0; });
  public static void Up(int vk) => On(() => { Send(vk, false, false); return 0; });
  /** Like Windows does it: the first repeat after half a second, then about 30 a second. */
  public static void Key(int vk, int hold) {
    Down(vk, false);
    var t = System.Diagnostics.Stopwatch.StartNew();
    for (int next = 500; t.ElapsedMilliseconds < hold;) {
      if (next <= hold && t.ElapsedMilliseconds >= next) { Down(vk, true); next += 33; } else Thread.Sleep(2);
    }
    Up(vk);
  }
  public static void Command(int n) => On(() => { var h = Window(); PostMessage(h, 0x319, h, (IntPtr)((long)n << 16)); return 0; });
  public static void Close() => On(() => { try { PostMessage(Window(), 0x10, IntPtr.Zero, IntPtr.Zero); } catch { } return 0; });
}
'@
[Desk]::Open($Name)
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $cmd, $rest = $line -split ' ', 2
  $out = 'ok'
  try {
    switch ($cmd) {
      'start' { $exe, $a = $rest -split '\|', 2; $out = "ok $([Desk]::Start($exe, $a))" }
      'key' { $vk, $ms = $rest -split ' '; [Desk]::Key([int]$vk, [int]$ms) }
      'down' { [Desk]::Down([int]$rest, $false) }
      'up' { [Desk]::Up([int]$rest) }
      'command' { [Desk]::Command([int]$rest) }
      'close' { [Desk]::Close() }
      'quit' { }
      default { $out = "error: no command $cmd" }
    }
  } catch { $out = "error: $($_.Exception.InnerException?.Message ?? $_.Exception.Message)" }
  [Console]::Out.WriteLine(($out -replace '[\r\n]+', ' '))
  if ($cmd -eq 'quit') { break }
}
