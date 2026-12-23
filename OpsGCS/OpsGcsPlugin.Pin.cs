using System;
using System.Runtime.InteropServices;
using MissionPlanner.OpsGCS.Core;
using MissionPlanner.Utilities;
using Newtonsoft.Json.Linq;

namespace MissionPlanner.OpsGCS
{
    /// <summary>
    /// Engineer PIN in the web UI (the HCDI dialog style). Every padlocked control asks for the PIN and carries on
    /// with what was clicked once it is accepted; the role in the top bar is only a sign. Five wrong PINs lock the
    /// prompt for a minute. Engineer mode locks again after <see cref="OpsConfig.EngineerRelockMin"/> minutes without
    /// mouse or keyboard input. Without the web UI the native prompt (ToggleRole) is used.
    /// </summary>
    public partial class OpsGcsPlugin
    {
        private const int PinMaxFails = 5;
        private const int PinLockSec = 60;
        private string _pinThen;
        private int _pinFails;
        private DateTime _pinLockedUntil = DateTime.MinValue;
        private DateTime _relockNext = DateTime.MinValue;

        private bool WebPin
        {
            get { return _web != null && _web.Visible; }
        }

        /// <summary>Asks for the PIN, then does <paramref name="then"/> (CONFIG, SIM, PREFS or null).</summary>
        private void RequestEngineer(string then)
        {
            if (_role == OpsRole.Engineer)
            {
                EngineerThen(then);
                return;
            }

            if (!WebPin)
            {
                ToggleRole();
                if (_role == OpsRole.Engineer)
                    EngineerThen(then);
                return;
            }

            _pinThen = then;
            var wait = (int)Math.Ceiling((_pinLockedUntil - DateTime.UtcNow).TotalSeconds);
            _web.Post(new JObject
            {
                ["type"] = "pinAsk",
                ["mode"] = _cfg.EngineerModeAvailable ? "enter" : "set",
                ["for"] = then,
                ["lockSec"] = wait > 0 ? wait : 0
            });
        }

        private void PinTry(JObject m)
        {
            var pin = (string)m["pin"] ?? "";
            Action<bool, string> reply = (ok, text) => _web.Post(new JObject { ["type"] = "pinResult", ["ok"] = ok, ["text"] = text });
            if (!_cfg.EngineerModeAvailable)
            {
                // first use: the PIN is chosen here (typed twice on the page)
                if (pin != ((string)m["pin2"] ?? ""))
                {
                    reply(false, "The two PINs differ. Nothing was saved.");
                    return;
                }

                var err = _cfg.SetUserPin(Settings.GetUserDataDirectory(), pin);
                if (err != null)
                {
                    reply(false, "PIN not saved: " + err);
                    return;
                }

                log.Info("OpsGCS engineer PIN set (user folder)");
                PinAccepted();
                reply(true, "PIN set. Engineer mode on");
                return;
            }

            if (DateTime.UtcNow < _pinLockedUntil)
            {
                reply(false, "Too many wrong PINs: try again in " + Math.Ceiling((_pinLockedUntil - DateTime.UtcNow).TotalSeconds) + " s");
                return;
            }

            if (_cfg.CheckPin(pin))
            {
                _pinFails = 0;
                PinAccepted();
                reply(true, "Engineer mode on" + (_cfg.EngineerRelockMin > 0 ? " · locks again after " + _cfg.EngineerRelockMin + " min idle" : ""));
                return;
            }

            _pinFails++;
            log.Warn("OpsGCS engineer PIN rejected (" + _pinFails + ")");
            if (_pinFails >= PinMaxFails)
            {
                _pinFails = 0;
                _pinLockedUntil = DateTime.UtcNow.AddSeconds(PinLockSec);
                _alerts.Add("GCS", HealthLevel.Caution, "Engineer PIN: " + PinMaxFails + " wrong tries, prompt locked for " + PinLockSec + " s");
                reply(false, "Wrong PIN. Locked for " + PinLockSec + " s");
                return;
            }

            reply(false, "Wrong PIN (" + (PinMaxFails - _pinFails) + " tries left)");
        }

        private void PinAccepted()
        {
            ApplyRole(OpsRole.Engineer);
            var then = _pinThen;
            _pinThen = null;
            EngineerThen(then);
        }

        /// <summary>What the padlocked click asked for, now that the role allows it.</summary>
        private void EngineerThen(string then)
        {
            if (string.IsNullOrEmpty(then))
                return;
            if (then == "CONFIG")
                WebEngineerScreen("CONFIG");
            else
                _web.Post(new JObject { ["type"] = "engOpen", ["screen"] = then });
        }

        /// <summary>Ctrl+Shift+E: lock again when engineer, else ask for the PIN.</summary>
        private void RoleShortcut()
        {
            if (_role == OpsRole.Engineer)
            {
                ApplyRole(OpsRole.Operator);
                _alerts.Add("GCS", HealthLevel.Ok, "Engineer mode locked");
            }
            else
            {
                RequestEngineer(null);
            }
        }

        // ------------------------------------------------------------------ idle re-lock

        [StructLayout(LayoutKind.Sequential)]
        private struct LastInputInfo
        {
            public uint cbSize;
            public uint dwTime;
        }

        [DllImport("user32.dll")]
        private static extern bool GetLastInputInfo(ref LastInputInfo plii);

        private static double IdleSeconds()
        {
            try
            {
                var li = new LastInputInfo { cbSize = (uint)Marshal.SizeOf(typeof(LastInputInfo)) };
                if (!GetLastInputInfo(ref li))
                    return 0;
                return unchecked((uint)Environment.TickCount - li.dwTime) / 1000.0;
            }
            catch
            {
                return 0;
            }
        }

        /// <summary>Called on every state tick, on the UI thread; checks every 15 s.</summary>
        private void RelockObserve()
        {
            if (_role != OpsRole.Engineer || _cfg.EngineerRelockMin <= 0 || DateTime.UtcNow < _relockNext)
                return;
            _relockNext = DateTime.UtcNow.AddSeconds(15);
            if (IdleSeconds() < _cfg.EngineerRelockMin * 60)
                return;
            log.Info("OpsGCS engineer mode locked after " + _cfg.EngineerRelockMin + " min idle");
            ApplyRole(OpsRole.Operator);
            _alerts.Add("GCS", HealthLevel.Ok, "Engineer mode locked after " + _cfg.EngineerRelockMin + " min without input");
        }
    }
}
