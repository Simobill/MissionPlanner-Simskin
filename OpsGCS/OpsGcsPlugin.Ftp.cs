using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using MissionPlanner.ArduPilot;
using MissionPlanner.ArduPilot.Mavlink;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.Utilities;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// Mission, fence and rally writes over MAVFTP (18 Dec, `Core/MissionFtpFile`): the list goes up as one file
    /// (@MISSION/mission.dat …) that the vehicle loads when the session closes, instead of a request and an answer per item.
    /// Used for writes while not flying a mission (an in-flight edit keeps the item protocol: `OpsGcsPlugin.MissionEdit`). Any FTP
    /// problem falls back to the item protocol, which then rewrites the list from scratch. Off with "MissionFtp": false in opsgcs.json.
    /// Mission Planner's MAVFtp sends 80-byte chunks (a fixed size in that upstream file); larger chunks need a change there.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private static MissionFileItem FileItem(Locationwp w)
        {
            var pos = Locationwp.isLocationCommand(w.id);
            return new MissionFileItem
            {
                Command = w.id, Frame = w.frame, Autocontinue = 1,
                X = pos ? (int)Math.Round(w.lat * 1e7) : (int)w.lat,
                Y = pos ? (int)Math.Round(w.lng * 1e7) : (int)w.lng,
                Z = w.alt, P1 = w.p1, P2 = w.p2, P3 = w.p3, P4 = w.p4
            };
        }

        private bool FtpUsable(MAVState mav)
        {
            if (_cfg == null || !_cfg.MissionFtp)
                return false;
            var fw = mav.cs.firmware.ToString();
            return (mav.cs.capabilities & (uint)MAVLink.MAV_PROTOCOL_CAPABILITY.FTP) != 0 && fw.StartsWith("Ardu", StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// Writes one list (mission with home at 0, fence or rally) by MAVFTP when the vehicle offers it, else, or on any FTP failure,
        /// by the item protocol. Returns how it went up, for the result line.
        /// </summary>
        private async Task<string> UploadList(MAVLinkInterface port, MAVState mav, MAVLink.MAV_MISSION_TYPE type, List<Locationwp> list, Action<int, string> progress)
        {
            uint sysid = mav.sysid;
            byte compid = mav.compid;
            string fallback = null;
            if (list.Count > 0 && FtpUsable(mav))
            {
                try
                {
                    var bytes = MissionFtpFile.Pack((int)type, list.Select(FileItem).ToList());
                    var ftp = new MAVFtp(port, (byte)sysid, compid);
                    ftp.Progress += (f, pct) => progress(pct, "MAVFTP " + bytes.Length + " bytes");
                    var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(60));
                    var size = 0;
                    ftp.kCmdResetSessions();
                    if (!ftp.kCmdCreateFile(MissionFtpFile.FileName((int)type), ref size, cancel))
                        throw new IOException("the vehicle does not take " + MissionFtpFile.FileName((int)type));
                    if (!ftp.kCmdWriteFile(new MemoryStream(bytes), MissionFtpFile.FileName((int)type), cancel))
                        throw new IOException("file transfer did not complete");
                    // closing the session is when the vehicle loads the file: a refused item comes back as an error here
                    if (!ftp.kCmdTerminateSession(0))
                        throw new IOException("no answer when the file was closed");

                    var count = await port.getWPCountAsync(sysid, compid, type).ConfigureAwait(false);
                    if (count != list.Count)
                        throw new IOException("the vehicle holds " + count + " items, " + list.Count + " were sent");

                    if (type == MAVLink.MAV_MISSION_TYPE.MISSION)
                    {
                        // keep Mission Planner's cache equal to the vehicle (the in-flight edit compares against it)
                        for (int i = 0; i < list.Count; i++)
                        {
                            MAVLink.mavlink_mission_item_int_t it = list[i];
                            it.seq = (ushort)i;
                            mav.wps[i] = it;
                        }

                        foreach (var k in mav.wps.Keys.Where(k => k >= list.Count).ToList())
                        {
                            MAVLink.mavlink_mission_item_int_t gone;
                            mav.wps.TryRemove(k, out gone);
                        }
                    }

                    return "MAVFTP, " + bytes.Length + " bytes";
                }
                catch (Exception ex)
                {
                    fallback = (ex.InnerException ?? ex).Message;
                    log.Warn("OpsGCS MAVFTP " + type + " write failed, using the item protocol: " + fallback);
                    try
                    {
                        new MAVFtp(port, (byte)sysid, compid).kCmdResetSessions();
                    }
                    catch
                    {
                        // the item protocol does not need the FTP session
                    }
                }
            }

            await mav_mission.upload(port, sysid, compid, type, list, progress).ConfigureAwait(false);
            return fallback == null ? "item by item" : "item by item (MAVFTP failed: " + fallback + ")";
        }
    }
}
