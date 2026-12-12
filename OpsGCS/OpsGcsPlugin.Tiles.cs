using System;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using MissionPlanner.OpsGCS.WebUI;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>PREFERENCES · MAP TILES: the tiles folder (offline basemap source and cache of online tiles).</summary>
    public partial class OpsGcsPlugin
    {
        private static string TilesSettingsPath
        {
            get { return Path.Combine(Settings.GetUserDataDirectory(), "OpsGCS", "tiles.json"); }
        }

        private void TilesInit()
        {
            TileStore.Instance.Load(TilesSettingsPath);
        }

        private bool HandleTilesMessage(string type, JObject m)
        {
            switch (type)
            {
                case "tilesGet":
                    PostTiles(null);
                    return true;

                case "tilesSet":
                    TileStore.Instance.Set(null, (string)m["source"], m.Value<bool?>("cache"));
                    PostTiles(null);
                    return true;

                case "tilesPick":
                    using (var dlg = new FolderBrowserDialog
                    {
                        Description = "Map tiles folder: z/x/y tile folders and .mbtiles files for the Offline map; online tiles are saved here too",
                        SelectedPath = Directory.Exists(TileStore.Instance.Folder) ? TileStore.Instance.Folder : Settings.GetUserDataDirectory(),
                        ShowNewFolderButton = true
                    })
                    {
                        if (dlg.ShowDialog(MainV2.instance) == DialogResult.OK)
                        {
                            TileStore.Instance.Set(dlg.SelectedPath, null, null);
                            PostTiles("Map tiles folder: " + dlg.SelectedPath);
                        }
                    }

                    return true;

                case "tilesClear":
                    TileStore.Instance.Set("", "", null);
                    PostTiles("Map tiles folder cleared: the Offline map shows nothing, online tiles are not saved");
                    return true;
            }

            return false;
        }

        private void PostTiles(string done)
        {
            var t = TileStore.Instance;
            var sources = t.Scan();
            _web.Post(new JObject
            {
                ["type"] = "tilesData", ["folder"] = t.Folder, ["exists"] = !string.IsNullOrEmpty(t.Folder) && Directory.Exists(t.Folder),
                ["source"] = t.Source, ["cache"] = t.CacheOnline, ["sources"] = new JArray(sources.Cast<object>().ToArray()), ["done"] = done
            });
        }
    }
}
