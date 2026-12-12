using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Microsoft.Data.Sqlite;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS.WebUI
{
    /// <summary>
    /// The map tiles folder (PREFERENCES · MAP TILES). One folder serves two jobs:
    ///   offline basemap: tiles read from a z/x/y folder tree (the folder itself or one of its subfolders) or from an
    ///     MBTiles file in it, whichever the operator picked;
    ///   cache: online tiles, when caching is on, are also written to &lt;folder&gt;/&lt;basemap&gt;/z/x/y, and read back from
    ///     there when the server does not answer. Such a subfolder is then itself an offline source.
    /// Settings live in Documents\Mission Planner\OpsGCS\tiles.json.
    /// </summary>
    public class TileStore
    {
        public static readonly TileStore Instance = new TileStore();

        private static readonly string[] Exts = { ".png", ".jpg", ".jpeg", ".webp" };
        private readonly object _lock = new object();
        private readonly ConcurrentDictionary<string, SqliteConnection> _db = new ConcurrentDictionary<string, SqliteConnection>(StringComparer.OrdinalIgnoreCase);
        private string _settingsPath;

        public string Folder { get; private set; } = "";

        /// <summary>"root", "dir:&lt;name&gt;" or "mbtiles:&lt;file name&gt;"; empty = the first one found.</summary>
        public string Source { get; private set; } = "";

        public bool CacheOnline { get; private set; } = true;

        public void Load(string settingsPath)
        {
            _settingsPath = settingsPath;
            try
            {
                if (!File.Exists(settingsPath))
                    return;
                var o = JObject.Parse(File.ReadAllText(settingsPath));
                Folder = (string)o["folder"] ?? "";
                Source = (string)o["source"] ?? "";
                CacheOnline = o.Value<bool?>("cache") ?? true;
            }
            catch
            {
                // defaults
            }
        }

        public void Set(string folder, string source, bool? cache)
        {
            lock (_lock)
            {
                if (folder != null && !string.Equals(folder, Folder, StringComparison.OrdinalIgnoreCase))
                {
                    Folder = folder;
                    Source = "";
                    CloseAll();
                }

                if (source != null)
                    Source = source;
                if (cache.HasValue)
                    CacheOnline = cache.Value;
            }

            try
            {
                if (_settingsPath == null)
                    return;
                Directory.CreateDirectory(Path.GetDirectoryName(_settingsPath));
                File.WriteAllText(_settingsPath, new JObject { ["folder"] = Folder, ["source"] = Source, ["cache"] = CacheOnline }.ToString(Formatting.Indented));
            }
            catch
            {
                // settings not saved; they still apply for this run
            }
        }

        /// <summary>What the folder offers as an offline basemap.</summary>
        public List<JObject> Scan()
        {
            var list = new List<JObject>();
            var f = Folder;
            if (string.IsNullOrEmpty(f) || !Directory.Exists(f))
                return list;
            try
            {
                if (IsZxyTree(f))
                    list.Add(Item("root", "This folder (z/x/y)", "folder"));
                foreach (var d in Directory.GetDirectories(f).OrderBy(x => x, StringComparer.OrdinalIgnoreCase))
                    if (IsZxyTree(d))
                        list.Add(Item("dir:" + Path.GetFileName(d), Path.GetFileName(d) + " (z/x/y)", "folder"));
                foreach (var m in Directory.GetFiles(f, "*.mbtiles").OrderBy(x => x, StringComparer.OrdinalIgnoreCase))
                    list.Add(Item("mbtiles:" + Path.GetFileName(m), Path.GetFileName(m), "MBTiles"));
            }
            catch
            {
                // unreadable folder: nothing offered
            }

            return list;
        }

        private static JObject Item(string id, string label, string kind)
        {
            return new JObject { ["id"] = id, ["label"] = label, ["kind"] = kind };
        }

        /// <summary>A folder whose children include a zoom-level folder (a number 0..23) holding x folders.</summary>
        public static bool IsZxyTree(string dir)
        {
            try
            {
                return Directory.GetDirectories(dir).Any(z =>
                {
                    int n;
                    return int.TryParse(Path.GetFileName(z), out n) && n >= 0 && n <= 23 && Directory.EnumerateDirectories(z).Any();
                });
            }
            catch
            {
                return false;
            }
        }

        /// <summary>A tile of the chosen offline source, or null.</summary>
        public byte[] GetOffline(int z, int x, int y)
        {
            var f = Folder;
            if (string.IsNullOrEmpty(f) || !Directory.Exists(f))
                return null;
            var src = Source;
            if (string.IsNullOrEmpty(src))
            {
                var first = Scan().FirstOrDefault();
                if (first == null)
                    return null;
                src = (string)first["id"];
            }

            if (src == "root")
                return ReadZxy(f, z, x, y);
            if (src.StartsWith("dir:"))
                return ReadZxy(Path.Combine(f, SafeName(src.Substring(4))), z, x, y);
            if (src.StartsWith("mbtiles:"))
                return ReadMbtiles(Path.Combine(f, SafeName(src.Substring(8))), z, x, y);
            return null;
        }

        /// <summary>A cached copy of an online basemap's tile (&lt;folder&gt;/&lt;basemap&gt;/z/x/y), or null.</summary>
        public byte[] GetCached(string basemap, int z, int x, int y)
        {
            var f = Folder;
            if (string.IsNullOrEmpty(f))
                return null;
            return ReadZxy(Path.Combine(f, SafeName(basemap)), z, x, y);
        }

        public void SaveCached(string basemap, int z, int x, int y, byte[] data)
        {
            var f = Folder;
            if (!CacheOnline || string.IsNullOrEmpty(f) || data == null || data.Length == 0)
                return;
            try
            {
                var dir = Path.Combine(f, SafeName(basemap), z.ToString(), x.ToString());
                var path = Path.Combine(dir, y + ExtOf(data));
                if (File.Exists(path))
                    return;
                Directory.CreateDirectory(dir);
                var tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
                File.WriteAllBytes(tmp, data);
                try
                {
                    File.Move(tmp, path);
                }
                catch
                {
                    File.Delete(tmp); // another request wrote it first
                }
            }
            catch
            {
                // a full or read-only disk must not break the map
            }
        }

        public static string ExtOf(byte[] d)
        {
            var t = TileUrl.SniffImageType(d);
            return t == "image/jpeg" ? ".jpg" : t == "image/webp" ? ".webp" : ".png";
        }

        /// <summary>Keeps a source name inside the folder: no path separators, no "..".</summary>
        public static string SafeName(string s)
        {
            s = (s ?? "").Replace("..", "").Replace("/", "").Replace("\\", "").Replace(":", "");
            return s.Length == 0 ? "_" : s;
        }

        private static byte[] ReadZxy(string root, int z, int x, int y)
        {
            foreach (var e in Exts)
            {
                var p = Path.Combine(root, z.ToString(), x.ToString(), y + e);
                if (File.Exists(p))
                {
                    try
                    {
                        return File.ReadAllBytes(p);
                    }
                    catch
                    {
                        return null;
                    }
                }
            }

            return null;
        }

        private byte[] ReadMbtiles(string file, int z, int x, int y)
        {
            if (!File.Exists(file))
                return null;
            try
            {
                var con = _db.GetOrAdd(file, f =>
                {
                    var c = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = f, Mode = SqliteOpenMode.ReadOnly }.ToString());
                    c.Open();
                    return c;
                });
                lock (con)
                {
                    using (var cmd = con.CreateCommand())
                    {
                        // MBTiles rows count from the south (TMS)
                        cmd.CommandText = "SELECT tile_data FROM tiles WHERE zoom_level = $z AND tile_column = $x AND tile_row = $y LIMIT 1";
                        cmd.Parameters.AddWithValue("$z", z);
                        cmd.Parameters.AddWithValue("$x", x);
                        cmd.Parameters.AddWithValue("$y", MbtilesRow(z, y));
                        return cmd.ExecuteScalar() as byte[];
                    }
                }
            }
            catch
            {
                return null;
            }
        }

        /// <summary>XYZ row (from the north) to MBTiles/TMS row (from the south).</summary>
        public static int MbtilesRow(int z, int y)
        {
            return (1 << z) - 1 - y;
        }

        private void CloseAll()
        {
            foreach (var k in _db.Keys.ToList())
            {
                SqliteConnection c;
                if (_db.TryRemove(k, out c))
                {
                    try
                    {
                        c.Dispose();
                    }
                    catch
                    {
                        // already closed
                    }
                }
            }
        }
    }
}
