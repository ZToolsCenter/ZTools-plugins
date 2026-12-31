// WinMenuHelper - 提权执行助手（独立进程，与 ZTools 宿主解耦）
// 兼容 C# 5（.NET Framework 4.x 自带 csc.exe）
//
// 编译：csc.exe /nologo /target:winexe /optimize+ /r:System.Web.Extensions.dll /out:WinMenuHelper.exe WinMenuHelper.cs
//
// 模式：
//   serve --session <dir> --token <token>   常驻服务：通过会话目录收发 JSON 请求/响应（一次 UAC）
//   scan  --out <file>                      单次扫描，结果写入文件（可非提权运行）
//   apply --in <file> --out <file>          单次批量应用 + 重新扫描，结果写入文件
//   probe                                   输出自身信息（是否已提权）

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace ZTools.WinMenuManager
{
    internal static class Program
    {
        private static readonly JavaScriptSerializer Json = CreateSerializer();

        private static JavaScriptSerializer CreateSerializer()
        {
            JavaScriptSerializer s = new JavaScriptSerializer();
            s.MaxJsonLength = int.MaxValue;
            s.RecursionLimit = 256;
            return s;
        }

        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                if (args.Length == 0) return 2;
                string mode = args[0].ToLowerInvariant();
                if (mode == "serve") return Serve(args);
                if (mode == "scan") return CliScan(args);
                if (mode == "apply") return CliApply(args);
                if (mode == "probe")
                {
                    Dictionary<string, object> d = new Dictionary<string, object>();
                    d["elevated"] = Engine.IsElevated;
                    d["version"] = Engine.Version;
                    d["pid"] = Process.GetCurrentProcess().Id;
                    WriteOut(Json.Serialize(Envelope(true, d, null)));
                    return 0;
                }
                return 2;
            }
            catch (Exception ex)
            {
                try { WriteOut(Json.Serialize(Envelope(false, null, ex.Message))); } catch { }
                return 1;
            }
        }

        private static Dictionary<string, object> Envelope(bool ok, object data, string error)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["ok"] = ok;
            if (data != null) d["data"] = data;
            if (error != null) d["error"] = error;
            return d;
        }

        private static string GetArg(string[] args, string name)
        {
            for (int i = 1; i < args.Length - 1; i++)
            {
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
            }
            return null;
        }

        private static int CliScan(string[] args)
        {
            string outPath = GetArg(args, "--out");
            if (string.IsNullOrEmpty(outPath)) return 2;
            WriteAtomic(outPath, Json.Serialize(Envelope(true, Engine.Scan(), null)));
            return 0;
        }

        private static int CliApply(string[] args)
        {
            string inPath = GetArg(args, "--in");
            string outPath = GetArg(args, "--out");
            if (string.IsNullOrEmpty(inPath) || string.IsNullOrEmpty(outPath)) return 2;
            string text = File.ReadAllText(inPath, Encoding.UTF8);
            Dictionary<string, object> req = Json.Deserialize<Dictionary<string, object>>(text);
            WriteAtomic(outPath, Json.Serialize(Envelope(true, Engine.Apply(req.ContainsKey("ops") ? req["ops"] : null), null)));
            return 0;
        }

        // ---------------- 常驻提权服务：会话目录文件 IPC ----------------

        private static int Serve(string[] args)
        {
            string session = GetArg(args, "--session");
            string token = GetArg(args, "--token") ?? "";
            if (string.IsNullOrEmpty(session)) return 2;
            Directory.CreateDirectory(session);

            int idleSeconds = Engine.IdleTimeoutSeconds;
            string idleArg = GetArg(args, "--idle");
            int parsedIdle;
            if (!string.IsNullOrEmpty(idleArg) && int.TryParse(idleArg, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedIdle) && parsedIdle > 0)
            {
                idleSeconds = parsedIdle;
            }

            Dictionary<string, object> ready = new Dictionary<string, object>();
            ready["pid"] = Process.GetCurrentProcess().Id;
            ready["elevated"] = Engine.IsElevated;
            ready["version"] = Engine.Version;
            ready["startedAt"] = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
            WriteAtomic(Path.Combine(session, "ready.json"), Json.Serialize(Envelope(true, ready, null)));

            string heartbeatPath = Path.Combine(session, "heartbeat");
            string lockPath = Path.Combine(session, "session.lock");
            string stopPath = Path.Combine(session, "stop.flag");
            DateTime lastActivity = DateTime.UtcNow;

            while (true)
            {
                if (!Directory.Exists(session)) break;
                if (File.Exists(stopPath)) break;

                // 客户端心跳（非提权插件页面每 10 秒写入一次）。所有页面关闭/暂停后停止心跳，助手自动退出。
                try
                {
                    if (File.Exists(heartbeatPath))
                    {
                        DateTime beat = File.GetLastWriteTimeUtc(heartbeatPath);
                        if (beat > lastActivity) lastActivity = beat;
                    }
                }
                catch { }
                if ((DateTime.UtcNow - lastActivity).TotalSeconds > idleSeconds) break;

                // 多客户端共享同一会话：请求文件名 req-<clientId>-<seq>.json，处理完即删除并回写 res-<id>.json
                string[] files = Directory.GetFiles(session, "req-*.json");
                Array.Sort(files, StringComparer.Ordinal);
                string bestFile = null;
                for (int i = 0; i < files.Length; i++)
                {
                    // 忽略仍在写入的临时文件
                    if (!files[i].EndsWith(".json", StringComparison.OrdinalIgnoreCase)) continue;
                    bestFile = files[i];
                    break;
                }

                if (bestFile == null)
                {
                    Thread.Sleep(60);
                    continue;
                }

                string reqId = Path.GetFileNameWithoutExtension(bestFile);
                if (reqId.Length > 4) reqId = reqId.Substring(4);
                lastActivity = DateTime.UtcNow;

                string text = "";
                try { text = File.ReadAllText(bestFile, Encoding.UTF8); } catch { }
                try { File.Delete(bestFile); } catch { }

                Dictionary<string, object> resp = new Dictionary<string, object>();
                resp["id"] = reqId;
                bool shouldExit = false;
                try
                {
                    Dictionary<string, object> req = Json.Deserialize<Dictionary<string, object>>(text);
                    string reqToken = Engine.GetStr(req, "token");
                    if (!string.Equals(reqToken, token, StringComparison.Ordinal)) throw new Exception("无效的会话令牌");
                    string type = Engine.GetStr(req, "type").ToLowerInvariant();
                    if (type == "exit")
                    {
                        resp["ok"] = true;
                        shouldExit = true;
                    }
                    else if (type == "ping")
                    {
                        resp["ok"] = true;
                        Dictionary<string, object> pd = new Dictionary<string, object>();
                        pd["pid"] = Process.GetCurrentProcess().Id;
                        resp["data"] = pd;
                    }
                    else if (type == "scan")
                    {
                        resp["ok"] = true;
                        resp["data"] = Engine.Scan();
                    }
                    else if (type == "apply")
                    {
                        resp["ok"] = true;
                        resp["data"] = Engine.Apply(req.ContainsKey("ops") ? req["ops"] : null);
                    }
                    else
                    {
                        throw new Exception("未知请求类型: " + type);
                    }
                }
                catch (Exception ex)
                {
                    resp = new Dictionary<string, object>();
                    resp["id"] = reqId;
                    resp["ok"] = false;
                    resp["error"] = ex.Message;
                }

                SafeFileNameCheck(reqId);
                WriteAtomic(Path.Combine(session, "res-" + reqId + ".json"), Json.Serialize(resp));
                if (shouldExit) break;
            }
            return 0;
        }

        // 防止异常文件名导致 res 路径逃逸（正常 id 仅包含字母、数字、短横线）
        private static void SafeFileNameCheck(string id)
        {
            if (string.IsNullOrEmpty(id)) throw new Exception("无效的请求 ID");
            for (int i = 0; i < id.Length; i++)
            {
                char c = id[i];
                bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_';
                if (!ok) throw new Exception("无效的请求 ID");
            }
        }

        private static void WriteAtomic(string path, string content)
        {
            string tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllText(tmp, content, new UTF8Encoding(false));
            try
            {
                if (File.Exists(path)) File.Delete(path);
                File.Move(tmp, path);
            }
            catch
            {
                try { File.Copy(tmp, path, true); File.Delete(tmp); } catch { }
            }
        }

        // winexe 没有控制台，probe 模式输出到 stdout 仅在从控制台规范运行时可见（调试用）
        private static void WriteOut(string s)
        {
            try { Console.WriteLine(s); } catch { }
        }
    }

    internal sealed class PackagedInfo
    {
        public string Clsid;
        public string Package;
        public string DllPath;
        public string AppName;
        public string ServerName;
    }

    internal sealed class MenuEntry
    {
        public string Id;
        public string Kind;          // clsid | verb
        public string Menu;          // modern | legacy
        public string Source;        // handler | command | packaged | builtin | mixed | verb
        public string Clsid;
        public string Scope;         // verb only
        public string Verb;          // verb only
        public string VerbName;
        public string ClsidDef;
        public string Dll;
        public string Key;
        public string Command;
        public List<string> Scopes = new List<string>();
        public List<string> HandlerNames = new List<string>();
        public List<string> HandlerKeys = new List<string>();
        public List<string> VerbKeys = new List<string>();
        public bool HandlerModern;
        public bool PackagedCommand;
        public bool Builtin;
        public string PackagedApp;
        public string PackagedDesc;
        public bool LegacyDisable;
        public bool BlockedHkcu;
        public bool BlockedHklm;
    }

    internal static class Engine
    {
        public const string Version = "1.0.0";
        // 共享会话助手在无心跳/无请求 45 秒后自动退出（插件页面存活时每 10 秒写入 heartbeat）
        public const int IdleTimeoutSeconds = 45;

        private const string IidExplorerCommand = "{A08CE4D0-FA25-44AB-B57C-C7B1C323E0B9}";
        private const string BlockedHkcuPath = "Software\\Microsoft\\Windows\\CurrentVersion\\Shell Extensions\\Blocked";
        private const string BlockedHklmPath = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Shell Extensions\\Blocked";
        private const string CachedHkcuPath = "Software\\Microsoft\\Windows\\CurrentVersion\\Shell Extensions\\Cached";
        private const string CachedHklmPath = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Shell Extensions\\Cached";

        private static readonly string[] Scopes = new string[]
        {
            "*", "AllFilesystemObjects", "Directory", "Directory\\Background",
            "Drive", "Folder", "DesktopBackground", "LibraryFolder"
        };

        private static readonly string[] ScopeNames = new string[]
        {
            "文件", "所有文件系统对象", "文件夹", "文件夹空白处",
            "驱动器", "文件夹（通用）", "桌面", "库"
        };

        // 系统内置 CLSID 的友好名称
        private static readonly Dictionary<string, string> FriendlyNames = BuildFriendlyNames();

        private static Dictionary<string, string> BuildFriendlyNames()
        {
            Dictionary<string, string> d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            d["{E2BF9676-5F8F-435C-97EB-11607A5BEDF7}"] = "共享";
            d["{F3D06E7C-1E45-4A26-847E-F9FCDEE59BE0}"] = "复制文件地址";
            d["{7BA4C740-9E81-11CF-99D3-00AA004AE837}"] = "发送到（经典）";
            d["{09799AFB-AD67-11D1-ABCD-00C04FC30936}"] = "打开方式";
            d["{A470F8CF-A1E8-4F65-8335-227475AA5C46}"] = "BitLocker 加密";
            d["{09A47860-11B0-4DA5-AFA5-26D86198A780}"] = "Microsoft Defender 扫描";
            d["{F81E9010-6EA4-11CE-A7FF-00AA003CA9F6}"] = "共享（经典扩展）";
            d["{D969A300-E7FF-11D0-A93B-00A0C90F2719}"] = "新建";
            d["{90AA3A4E-1CBA-4233-B8BB-535773D48449}"] = "固定到任务栏";
            d["{A2A9545D-A0C2-42B4-9708-A0B2BADD77C8}"] = "固定到“开始”";
            d["{E61BF828-5E63-4287-BEF1-60B1A4FDE0E3}"] = "工作文件夹";
            d["{CB3D0F55-BC2C-4C1A-85ED-23ED75B5106B}"] = "OneDrive";
            return d;
        }

        // 系统内置 CommandStore 中的 Win11 新菜单命令（短菜单内置项）
        private static readonly string[,] BuiltinCommands = new string[,]
        {
            { "Windows.CompressTo", "压缩为…" },
            { "Windows.OpenWith", "打开方式" },
            { "Windows.SendTo", "发送到" },
            { "Windows.AddToFavorites", "添加到收藏夹" },
            { "Windows.PinToHome", "固定到快速访问" },
            { "Windows.PinToHomeFile", "固定到快速访问（文件）" }
        };

        private static readonly HashSet<string> AllowedScopes = new HashSet<string>(Scopes, StringComparer.OrdinalIgnoreCase);

        [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
        private static extern int SHLoadIndirectString(string pszSource, StringBuilder pszOutBuf, int cchOutBuf, IntPtr ppvReserved);

        public static bool IsElevated
        {
            get
            {
                try
                {
                    using (WindowsIdentity id = WindowsIdentity.GetCurrent())
                    {
                        WindowsPrincipal p = new WindowsPrincipal(id);
                        return p.IsInRole(WindowsBuiltInRole.Administrator);
                    }
                }
                catch { return false; }
            }
        }

        // ---------------- 公共小工具 ----------------

        public static string GetStr(Dictionary<string, object> d, string key)
        {
            if (d == null || !d.ContainsKey(key)) return "";
            object v = d[key];
            return v == null ? "" : Convert.ToString(v);
        }

        private static bool GetBool(Dictionary<string, object> d, string key)
        {
            if (d == null || !d.ContainsKey(key)) return false;
            object v = d[key];
            if (v is bool) return (bool)v;
            string s = Convert.ToString(v);
            return string.Equals(s, "true", StringComparison.OrdinalIgnoreCase) || s == "1";
        }

        private static string NormalizeClsid(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return null;
            string s = raw.Trim();
            if (s.Length == 0) return null;
            if (!s.StartsWith("{")) s = "{" + s + "}";
            Guid g;
            if (!Guid.TryParse(s, out g)) return null;
            return "{" + g.ToString().ToUpperInvariant() + "}";
        }

        private static string CleanName(string s)
        {
            if (s == null) return "";
            return s.Trim();
        }

        private static void AddUnique(List<string> list, string value)
        {
            if (string.IsNullOrEmpty(value)) return;
            for (int i = 0; i < list.Count; i++)
            {
                if (string.Equals(list[i], value, StringComparison.OrdinalIgnoreCase)) return;
            }
            list.Add(value);
        }

        private static string ScopeName(string scope)
        {
            for (int i = 0; i < Scopes.Length; i++)
            {
                if (string.Equals(Scopes[i], scope, StringComparison.OrdinalIgnoreCase)) return ScopeNames[i];
            }
            return scope;
        }

        private static string LoadIndirect(string source)
        {
            try
            {
                StringBuilder sb = new StringBuilder(1024);
                int hr = SHLoadIndirectString(source, sb, sb.Capacity, IntPtr.Zero);
                if (hr == 0 && sb.Length > 0) return sb.ToString();
            }
            catch { }
            return null;
        }

        private static string ResolveName(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return null;
            string s = raw.Trim();
            if (s.Length == 0) return null;
            if (s[0] == '@')
            {
                string r = LoadIndirect(s);
                if (r == null) return null;
                s = r.Trim();
            }
            s = s.Replace("&", "");
            if (s.Length == 0) return null;
            if (s.Length > 150) s = s.Substring(0, 150);
            return s;
        }

        private static string StripAccelerator(string s)
        {
            if (string.IsNullOrEmpty(s)) return s;
            return Regex.Replace(s, @"\s*\(&?[A-Za-z0-9]\)\s*$", "").Trim();
        }

        private static string ResolveVerbName(RegistryKey vk, string verb)
        {
            string mui = Convert.ToString(vk.GetValue("MUIVerb")) ?? "";
            string n = ResolveName(mui);
            if (n != null) return StripAccelerator(n);
            string def = Convert.ToString(vk.GetValue("")) ?? "";
            n = ResolveName(def);
            if (n != null) return StripAccelerator(n);
            return CleanName(verb);
        }

        // ---------------- 扫描 ----------------

        public static Dictionary<string, object> Scan()
        {
            Dictionary<string, MenuEntry> map = new Dictionary<string, MenuEntry>(StringComparer.OrdinalIgnoreCase);
            List<MenuEntry> entries = new List<MenuEntry>();
            Dictionary<string, bool> dllModernCache = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
            Dictionary<string, HashSet<string>> cachedIids = LoadCachedIids();
            HashSet<string> blockedHkcu = LoadBlocked(Registry.CurrentUser, BlockedHkcuPath);
            HashSet<string> blockedHklm = LoadBlocked(Registry.LocalMachine, BlockedHklmPath);
            Dictionary<string, PackagedInfo> packaged = LoadPackagedInfo();

            for (int si = 0; si < Scopes.Length; si++)
            {
                string scope = Scopes[si];

                // 1) shellex\ContextMenuHandlers（COM 右键扩展，可能是新菜单也可能是经典菜单）
                using (RegistryKey hk = Registry.ClassesRoot.OpenSubKey(scope + "\\shellex\\ContextMenuHandlers"))
                {
                    if (hk != null)
                    {
                        string[] names = hk.GetSubKeyNames();
                        for (int i = 0; i < names.Length; i++)
                        {
                            string handlerName = names[i];
                            using (RegistryKey sub = hk.OpenSubKey(handlerName))
                            {
                                if (sub == null) continue;
                                string raw = Convert.ToString(sub.GetValue("")) ?? "";
                                string clsid = NormalizeClsid(raw);
                                if (clsid == null) clsid = NormalizeClsid(handlerName);
                                if (clsid == null) continue;

                                MenuEntry e = GetOrCreate(map, clsid);
                                AddUnique(e.HandlerNames, CleanName(handlerName));
                                AddUnique(e.Scopes, scope);
                                AddUnique(e.HandlerKeys, scope + "\\shellex\\ContextMenuHandlers\\" + CleanName(handlerName));
                                if (e.Dll == null) e.Dll = ReadInprocServer(clsid);
                                if (!e.HandlerModern && IsModernHandler(clsid, e.Dll, cachedIids, dllModernCache)) e.HandlerModern = true;
                            }
                        }
                    }
                }

                // 2) shell 动词（经典命令 或 ExplorerCommandHandler 新式命令）
                using (RegistryKey sk = Registry.ClassesRoot.OpenSubKey(scope + "\\shell"))
                {
                    if (sk != null)
                    {
                        string[] verbs = sk.GetSubKeyNames();
                        for (int i = 0; i < verbs.Length; i++)
                        {
                            string verb = verbs[i];
                            using (RegistryKey vk = sk.OpenSubKey(verb))
                            {
                                if (vk == null) continue;
                                if (IsHiddenVerb(verb)) continue;
                                string ech = NormalizeClsid(Convert.ToString(vk.GetValue("ExplorerCommandHandler")) ?? "");
                                if (ech != null)
                                {
                                    MenuEntry e = GetOrCreate(map, ech);
                                    AddUnique(e.Scopes, scope);
                                    AddUnique(e.VerbKeys, scope + "\\shell\\" + verb);
                                    string vn = ResolveVerbName(vk, verb);
                                    if (vn != null && string.IsNullOrEmpty(e.VerbName)) e.VerbName = vn;
                                    if (e.Dll == null) e.Dll = ReadInprocServer(ech);
                                    continue;
                                }

                                if (HasValue(vk, "ProgrammaticAccessOnly")) continue;

                                MenuEntry v = new MenuEntry();
                                v.Kind = "verb";
                                v.Menu = "legacy";
                                v.Source = "verb";
                                v.Id = "verb:" + scope + ":" + verb;
                                v.Scope = scope;
                                v.Verb = verb;
                                v.VerbName = ResolveVerbName(vk, verb);
                                v.LegacyDisable = HasValue(vk, "LegacyDisable");
                                string cmd = "";
                                using (RegistryKey ck = vk.OpenSubKey("command"))
                                {
                                    if (ck != null) cmd = Convert.ToString(ck.GetValue("")) ?? "";
                                }
                                v.Command = cmd;
                                v.Dll = ExtractModule(cmd);
                                v.Key = "HKCR\\" + scope + "\\shell\\" + verb;
                                entries.Add(v);
                            }
                        }
                    }
                }
            }

            // 3) 应用包（PackagedCom）：补全信息 + 发现 ExplorerCommand 新菜单命令
            foreach (KeyValuePair<string, PackagedInfo> kv in packaged)
            {
                MenuEntry e;
                if (map.TryGetValue(kv.Key, out e))
                {
                    ApplyPackaged(e, kv.Value);
                }
                else if (kv.Value.DllPath != null && kv.Value.DllPath.IndexOf("ExplorerCommand", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    e = GetOrCreate(map, kv.Key);
                    e.PackagedCommand = true;
                    ApplyPackaged(e, kv.Value);
                    if (string.IsNullOrEmpty(e.Key)) e.Key = "HKCR\\CLSID\\" + kv.Key;
                }
            }

            // 4) 系统内置 CommandStore 新菜单命令
            AddBuiltinCommands(map);

            // 5) 合并 CLSID 条目
            foreach (KeyValuePair<string, MenuEntry> kv in map) entries.Add(kv.Value);

            // 6) 状态与输出
            List<object> items = new List<object>();
            int modernCount = 0, legacyCount = 0, disabledCount = 0, modernDisabled = 0, legacyDisabled = 0;
            for (int i = 0; i < entries.Count; i++)
            {
                MenuEntry e = entries[i];
                if (e.Kind == "clsid")
                {
                    e.BlockedHkcu = blockedHkcu.Contains(e.Clsid);
                    e.BlockedHklm = blockedHklm.Contains(e.Clsid);
                    bool isModern = e.HandlerModern || e.PackagedCommand || e.Builtin || e.VerbKeys.Count > 0;
                    e.Menu = isModern ? "modern" : "legacy";
                    if (e.Builtin) e.Source = "builtin";
                    else if (e.VerbKeys.Count > 0 && e.HandlerNames.Count > 0) e.Source = "mixed";
                    else if (e.VerbKeys.Count > 0) e.Source = "command";
                    else if (e.HandlerNames.Count > 0) e.Source = "handler";
                    else e.Source = "packaged";
                }
                Dictionary<string, object> d = ToDict(e);
                bool enabled = (bool)d["enabled"];
                if (e.Menu == "modern") { modernCount++; if (!enabled) modernDisabled++; }
                else { legacyCount++; if (!enabled) legacyDisabled++; }
                if (!enabled) disabledCount++;
                items.Add(d);
            }

            Dictionary<string, object> stats = new Dictionary<string, object>();
            stats["total"] = items.Count;
            stats["modern"] = modernCount;
            stats["legacy"] = legacyCount;
            stats["disabled"] = disabledCount;
            stats["modernDisabled"] = modernDisabled;
            stats["legacyDisabled"] = legacyDisabled;

            List<object> scopeList = new List<object>();
            for (int i = 0; i < Scopes.Length; i++)
            {
                Dictionary<string, object> sd = new Dictionary<string, object>();
                sd["id"] = Scopes[i];
                sd["name"] = ScopeNames[i];
                scopeList.Add(sd);
            }

            Dictionary<string, object> catalog = new Dictionary<string, object>();
            catalog["generatedAt"] = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
            catalog["isElevated"] = IsElevated;
            catalog["version"] = Version;
            catalog["items"] = items.ToArray();
            catalog["scopes"] = scopeList.ToArray();
            catalog["stats"] = stats;
            return catalog;
        }

        // 内部隐藏动词（如 .SpotlightXxx）不作为可管理项展示
        private static bool IsHiddenVerb(string verb)
        {
            if (string.IsNullOrEmpty(verb)) return true;
            if (verb.StartsWith(".")) return true;
            return false;
        }

        private static MenuEntry GetOrCreate(Dictionary<string, MenuEntry> map, string clsid)
        {
            MenuEntry e;
            if (map.TryGetValue(clsid, out e)) return e;
            e = new MenuEntry();
            e.Kind = "clsid";
            e.Clsid = clsid;
            e.Id = "clsid:" + clsid;
            map[clsid] = e;

            using (RegistryKey ck = Registry.ClassesRoot.OpenSubKey("CLSID\\" + clsid))
            {
                if (ck != null)
                {
                    string def = ResolveName(Convert.ToString(ck.GetValue("")) ?? "");
                    if (def != null) e.ClsidDef = def;
                }
            }
            return e;
        }

        private static void ApplyPackaged(MenuEntry e, PackagedInfo p)
        {
            if (string.IsNullOrEmpty(e.PackagedApp) && !string.IsNullOrEmpty(p.AppName)) e.PackagedApp = p.AppName;
            if (string.IsNullOrEmpty(e.PackagedDesc))
            {
                string desc = "应用包: " + p.Package;
                if (!string.IsNullOrEmpty(p.DllPath)) desc += " (" + p.DllPath + ")";
                e.PackagedDesc = desc;
            }
            if (string.IsNullOrEmpty(e.Dll) && !string.IsNullOrEmpty(p.DllPath)) e.Dll = p.DllPath;
        }

        private static void AddBuiltinCommands(Dictionary<string, MenuEntry> map)
        {
            using (RegistryKey cs = Registry.LocalMachine.OpenSubKey("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\CommandStore\\shell"))
            {
                if (cs == null) return;
                for (int i = 0; i < BuiltinCommands.GetLength(0); i++)
                {
                    string cmdName = BuiltinCommands[i, 0];
                    string fallbackLabel = BuiltinCommands[i, 1];
                    using (RegistryKey k = cs.OpenSubKey(cmdName))
                    {
                        if (k == null) continue;
                        string ech = NormalizeClsid(Convert.ToString(k.GetValue("ExplorerCommandHandler")) ?? "");
                        if (ech == null) continue;
                        if (map.ContainsKey(ech)) continue;
                        MenuEntry e = GetOrCreate(map, ech);
                        e.Builtin = true;
                        e.Key = "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\CommandStore\\shell\\" + cmdName;
                        string mui = ResolveName(Convert.ToString(k.GetValue("MUIVerb")) ?? "");
                        e.VerbName = mui != null ? StripAccelerator(mui) : fallbackLabel;
                    }
                }
            }
        }

        private static string ResolveEntryName(MenuEntry e)
        {
            string friendly;
            if (FriendlyNames.TryGetValue(e.Clsid, out friendly)) return friendly;
            if (!string.IsNullOrEmpty(e.PackagedApp)) return e.PackagedApp;
            if (!string.IsNullOrEmpty(e.VerbName)) return e.VerbName;
            if (e.HandlerNames.Count > 0) return e.HandlerNames[0];
            if (!string.IsNullOrEmpty(e.ClsidDef)) return e.ClsidDef;
            return e.Clsid;
        }

        private static string BuildDescription(MenuEntry e)
        {
            if (e.Builtin) return "Windows 11 系统内置命令";
            List<string> parts = new List<string>();
            if (e.HandlerNames.Count > 0) parts.Add("右键扩展: " + string.Join(" / ", e.HandlerNames.ToArray()));
            if (e.HandlerKeys.Count > 0) parts.Add("扩展注册: " + string.Join(" / ", e.HandlerKeys.ToArray()));
            if (e.VerbKeys.Count > 0) parts.Add("注册动词: " + string.Join(" / ", e.VerbKeys.ToArray()));
            if (!string.IsNullOrEmpty(e.PackagedDesc)) parts.Add(e.PackagedDesc);
            return string.Join(" · ", parts.ToArray());
        }

        private static Dictionary<string, object> ToDict(MenuEntry e)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["id"] = e.Id;
            d["kind"] = e.Kind;
            d["menu"] = e.Menu;
            d["source"] = e.Source;

            if (e.Kind == "verb")
            {
                d["name"] = string.IsNullOrEmpty(e.VerbName) ? e.Verb : e.VerbName;
                d["enabled"] = !e.LegacyDisable;
                d["scope"] = e.Scope;
                d["verb"] = e.Verb;
                d["scopes"] = new string[] { e.Scope };
                d["scopeNames"] = new string[] { ScopeName(e.Scope) };
                d["description"] = string.IsNullOrEmpty(e.Command) ? "经典菜单命令" : e.Command;
                d["dll"] = e.Dll ?? "";
                d["key"] = e.Key ?? "";
                Dictionary<string, object> t = new Dictionary<string, object>();
                t["type"] = "verb";
                t["scope"] = e.Scope;
                t["verb"] = e.Verb;
                d["toggle"] = t;
            }
            else
            {
                d["name"] = ResolveEntryName(e);
                d["enabled"] = !(e.BlockedHkcu || e.BlockedHklm);
                d["clsid"] = e.Clsid;
                d["scopes"] = e.Scopes.ToArray();
                string[] sn = new string[e.Scopes.Count];
                for (int i = 0; i < e.Scopes.Count; i++) sn[i] = ScopeName(e.Scopes[i]);
                d["scopeNames"] = sn;
                d["description"] = BuildDescription(e);
                d["dll"] = e.Dll ?? "";
                d["key"] = e.Key ?? "";
                d["blockedHkcu"] = e.BlockedHkcu;
                d["blockedHklm"] = e.BlockedHklm;
                Dictionary<string, object> t = new Dictionary<string, object>();
                t["type"] = "clsid";
                d["toggle"] = t;
            }
            return d;
        }

        private static bool HasValue(RegistryKey k, string name)
        {
            string[] names = k.GetValueNames();
            for (int i = 0; i < names.Length; i++)
            {
                if (string.Equals(names[i], name, StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        private static string ReadInprocServer(string clsid)
        {
            try
            {
                using (RegistryKey ck = Registry.ClassesRoot.OpenSubKey("CLSID\\" + clsid))
                {
                    if (ck == null) return null;
                    using (RegistryKey ik = ck.OpenSubKey("InprocServer32"))
                    {
                        if (ik == null) return null;
                        return Convert.ToString(ik.GetValue("")) ?? "";
                    }
                }
            }
            catch { return null; }
        }

        private static HashSet<string> LoadBlocked(RegistryKey hive, string path)
        {
            HashSet<string> set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                using (RegistryKey k = hive.OpenSubKey(path))
                {
                    if (k == null) return set;
                    string[] names = k.GetValueNames();
                    for (int i = 0; i < names.Length; i++)
                    {
                        string c = NormalizeClsid(names[i]);
                        if (c != null) set.Add(c);
                    }
                }
            }
            catch { }
            return set;
        }

        private static Dictionary<string, HashSet<string>> LoadCachedIids()
        {
            Dictionary<string, HashSet<string>> map = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
            LoadCachedFrom(Registry.CurrentUser, CachedHkcuPath, map);
            LoadCachedFrom(Registry.LocalMachine, CachedHklmPath, map);
            return map;
        }

        private static void LoadCachedFrom(RegistryKey hive, string path, Dictionary<string, HashSet<string>> map)
        {
            try
            {
                using (RegistryKey k = hive.OpenSubKey(path))
                {
                    if (k == null) return;
                    Regex re = new Regex(@"^\s*(\{[0-9A-Fa-f\-]+\})\s+(\{[0-9A-Fa-f\-]+\})");
                    string[] names = k.GetValueNames();
                    for (int i = 0; i < names.Length; i++)
                    {
                        Match m = re.Match(names[i]);
                        if (!m.Success) continue;
                        string c = NormalizeClsid(m.Groups[1].Value);
                        string iid = NormalizeClsid(m.Groups[2].Value);
                        if (c == null || iid == null) continue;
                        HashSet<string> set;
                        if (!map.TryGetValue(c, out set)) { set = new HashSet<string>(StringComparer.OrdinalIgnoreCase); map[c] = set; }
                        set.Add(iid);
                    }
                }
            }
            catch { }
        }

        private static bool IsModernHandler(string clsid, string dll, Dictionary<string, HashSet<string>> cachedIids, Dictionary<string, bool> dllCache)
        {
            HashSet<string> iids;
            if (cachedIids.TryGetValue(clsid, out iids))
            {
                // Explorer 已经加载过该扩展：以它记录的接口为准（支持 IExplorerCommand 即新菜单项）
                return iids.Contains(IidExplorerCommand);
            }
            if (string.IsNullOrEmpty(dll)) return false;
            return DllContainsExplorerCommandIid(dll, dllCache);
        }

        private static bool DllContainsExplorerCommandIid(string dll, Dictionary<string, bool> cache)
        {
            string key = dll.Trim().Trim('"');
            bool cached;
            if (cache.TryGetValue(key, out cached)) return cached;
            bool found = false;
            try
            {
                string path = Environment.ExpandEnvironmentVariables(key);
                if (File.Exists(path))
                {
                    FileInfo fi = new FileInfo(path);
                    if (fi.Length > 0 && fi.Length < 96L * 1024 * 1024)
                    {
                        byte[] data = File.ReadAllBytes(path);
                        // GUID A08CE4D0-FA25-44AB-B57C-C7B1C323E0B9 的内存布局
                        byte[] pat = new byte[] { 0xD0, 0xE4, 0x8C, 0xA0, 0x25, 0xFA, 0xAB, 0x44, 0xB5, 0x7C, 0xC7, 0xB1, 0xC3, 0x23, 0xE0, 0xB9 };
                        int limit = data.Length - pat.Length;
                        for (int i = 0; i <= limit; i++)
                        {
                            if (data[i] != pat[0]) continue;
                            bool ok = true;
                            for (int j = 1; j < pat.Length; j++)
                            {
                                if (data[i + j] != pat[j]) { ok = false; break; }
                            }
                            if (ok) { found = true; break; }
                        }
                    }
                }
            }
            catch { }
            cache[key] = found;
            return found;
        }

        private static Dictionary<string, PackagedInfo> LoadPackagedInfo()
        {
            Dictionary<string, PackagedInfo> result = new Dictionary<string, PackagedInfo>(StringComparer.OrdinalIgnoreCase);
            ScanPackagedHive(Registry.LocalMachine, "SOFTWARE\\Classes\\PackagedCom\\Package", result);
            ScanPackagedHive(Registry.CurrentUser, "Software\\Classes\\PackagedCom\\Package", result);
            return result;
        }

        private static void ScanPackagedHive(RegistryKey hive, string basePath, Dictionary<string, PackagedInfo> result)
        {
            try
            {
                using (RegistryKey pk = hive.OpenSubKey(basePath))
                {
                    if (pk == null) return;
                    string[] pkgs = pk.GetSubKeyNames();
                    for (int pi = 0; pi < pkgs.Length; pi++)
                    {
                        string pkgName = pkgs[pi];
                        using (RegistryKey pkg = pk.OpenSubKey(pkgName))
                        {
                            if (pkg == null) continue;
                            using (RegistryKey classes = pkg.OpenSubKey("Class"))
                            {
                                if (classes == null) continue;
                                string[] clss = classes.GetSubKeyNames();
                                for (int ci = 0; ci < clss.Length; ci++)
                                {
                                    string clsid = NormalizeClsid(clss[ci]);
                                    if (clsid == null) continue;
                                    using (RegistryKey ck = classes.OpenSubKey(clss[ci]))
                                    {
                                        if (ck == null) continue;
                                        string dllPath = Convert.ToString(ck.GetValue("DllPath")) ?? "";
                                        object sidObj = ck.GetValue("ServerId");
                                        string serverId = sidObj == null ? "0" : Convert.ToString(sidObj);
                                        string appName = null;
                                        string serverName = null;
                                        using (RegistryKey sk = pkg.OpenSubKey("Server\\" + serverId))
                                        {
                                            if (sk != null)
                                            {
                                                appName = ResolveName(Convert.ToString(sk.GetValue("ApplicationDisplayName")) ?? "");
                                                serverName = ResolveName(Convert.ToString(sk.GetValue("DisplayName")) ?? "");
                                                if (appName == null) appName = serverName;
                                            }
                                        }
                                        if (appName == null) appName = ResolveName(Convert.ToString(ck.GetValue("DisplayName")) ?? "");
                                        if (appName == null) appName = PackageFallbackName(pkgName);

                                        PackagedInfo info = new PackagedInfo();
                                        info.Clsid = clsid;
                                        info.Package = pkgName;
                                        info.DllPath = dllPath;
                                        info.AppName = appName;
                                        info.ServerName = serverName;
                                        result[clsid] = info;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            catch { }
        }

        private static string PackageFallbackName(string pkgName)
        {
            if (string.IsNullOrEmpty(pkgName)) return null;
            string s = pkgName;
            int us = s.IndexOf('_');
            if (us > 0) s = s.Substring(0, us);
            int dot = s.LastIndexOf('.');
            if (dot >= 0 && dot < s.Length - 1) s = s.Substring(dot + 1);
            return s;
        }

        // ---------------- 批量应用 ----------------

        public static Dictionary<string, object> Apply(object opsObj)
        {
            List<object> results = new List<object>();
            System.Collections.IList ops = opsObj as System.Collections.IList;
            if (ops != null)
            {
                for (int i = 0; i < ops.Count; i++)
                {
                    Dictionary<string, object> op = ops[i] as Dictionary<string, object>;
                    Dictionary<string, object> r = new Dictionary<string, object>();
                    r["index"] = i;
                    string opName = op == null ? "" : GetStr(op, "op");
                    r["op"] = opName;
                    try
                    {
                        if (op == null) throw new Exception("无效操作");
                        if (opName == "setBlocked") ApplySetBlocked(op);
                        else if (opName == "setVerbDisabled") ApplySetVerbDisabled(op);
                        else throw new Exception("未知操作: " + opName);
                        r["ok"] = true;
                    }
                    catch (Exception ex)
                    {
                        r["ok"] = false;
                        r["error"] = ex.Message;
                    }
                    results.Add(r);
                }
            }
            Dictionary<string, object> data = new Dictionary<string, object>();
            data["results"] = results.ToArray();
            data["catalog"] = Scan();
            return data;
        }

        private static void ApplySetBlocked(Dictionary<string, object> op)
        {
            string clsid = NormalizeClsid(GetStr(op, "clsid"));
            if (clsid == null) throw new Exception("无效的 CLSID");
            bool blocked = GetBool(op, "blocked");
            string name = GetStr(op, "name");
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(BlockedHkcuPath))
            {
                if (k == null) throw new Exception("无法打开 Blocked 注册表项");
                if (blocked) k.SetValue(clsid, string.IsNullOrEmpty(name) ? clsid : name, RegistryValueKind.String);
                else k.DeleteValue(clsid, false);
            }
            if (!blocked)
            {
                // 如果之前被系统级（HKLM）屏蔽，同时尝试解除（失败则忽略，由调用方权限决定）
                try
                {
                    using (RegistryKey hk = Registry.LocalMachine.OpenSubKey(BlockedHklmPath, true))
                    {
                        if (hk != null) hk.DeleteValue(clsid, false);
                    }
                }
                catch { }
            }
        }

        private static void ApplySetVerbDisabled(Dictionary<string, object> op)
        {
            string scope = GetStr(op, "scope");
            if (!AllowedScopes.Contains(scope)) throw new Exception("不支持的菜单范围: " + scope);
            string verb = GetStr(op, "verb");
            ValidateVerbName(verb);
            bool disabled = GetBool(op, "disabled");
            string subPath = scope + "\\shell\\" + verb;

            RegistryKey target = null;
            using (RegistryKey hkcu = Registry.CurrentUser.OpenSubKey("Software\\Classes", true))
            {
                if (hkcu != null) target = hkcu.OpenSubKey(subPath, true);
            }
            if (target == null)
            {
                using (RegistryKey hklm = Registry.LocalMachine.OpenSubKey("SOFTWARE\\Classes", true))
                {
                    if (hklm != null) target = hklm.OpenSubKey(subPath, true);
                }
            }
            if (target == null)
            {
                using (RegistryKey hkcu = Registry.CurrentUser.CreateSubKey("Software\\Classes\\" + subPath))
                {
                    if (hkcu == null) throw new Exception("无法创建菜单项注册表键");
                    if (disabled) hkcu.SetValue("LegacyDisable", "", RegistryValueKind.String);
                }
                return;
            }
            using (target)
            {
                if (disabled) target.SetValue("LegacyDisable", "", RegistryValueKind.String);
                else target.DeleteValue("LegacyDisable", false);
            }
        }

        // 从经典动词命令行中提取可执行模块路径（用于界面展示「所属模块」）
        private static string ExtractModule(string command)
        {
            if (string.IsNullOrEmpty(command)) return "";
            string s = command.Trim();
            if (s.Length == 0) return "";
            if (s[0] == '"')
            {
                int end = s.IndexOf('"', 1);
                if (end > 1) return s.Substring(1, end - 1).Trim();
                return s.Trim('"').Trim();
            }
            // 未加引号但带空格的完整路径：匹配到 .exe/.com/.bat/.cmd 为止
            Match m = Regex.Match(s, @"^([A-Za-z]:\\.*?\.(?:exe|com|bat|cmd))(?=\s|$)", RegexOptions.IgnoreCase);
            if (m.Success) return m.Groups[1].Value.Trim();
            int sp = s.IndexOf(' ');
            return (sp > 0 ? s.Substring(0, sp) : s).Trim();
        }

        private static void ValidateVerbName(string verb)
        {
            if (string.IsNullOrEmpty(verb)) throw new Exception("无效的动词名称");
            if (verb.Length > 200) throw new Exception("动词名称过长");
            if (verb == "." || verb == "..") throw new Exception("无效的动词名称");
            for (int i = 0; i < verb.Length; i++)
            {
                char c = verb[i];
                if (c == '\\' || c == '/' || c == '\0') throw new Exception("动词名称包含非法字符");
            }
        }
    }
}
