namespace MissionPlanner.OpsGCS.Core
{
    /// <summary>
    /// Battery percentage as the vehicle meant it. Mission Planner's CurrentState turns "unknown" (MAVLink -1, sent
    /// when the autopilot has no capacity to count against) into 0, which read as an empty battery on every
    /// simulator start (15 Dec). Returns -1 for unknown: the dashboard then shows volts and judges by voltage.
    /// </summary>
    public static class BatteryPct
    {
        /// <param name="reported">CurrentState.battery_remaining (0 to 100; MP's 0 can mean unknown).</param>
        /// <param name="capacityMah">BATT_CAPACITY, null while the parameters are not loaded.</param>
        /// <param name="usedMah">Consumed so far (CurrentState.battery_usedmah).</param>
        public static int Resolve(int reported, double? capacityMah, double usedMah)
        {
            if (reported > 0 && reported <= 100)
                return reported;
            if (reported != 0)
                return -1;
            // a real 0 % means the capacity is spent; anything else is MP's clamp of "unknown"
            if (!capacityMah.HasValue || capacityMah.Value <= 0)
                return -1;
            return usedMah >= 0.9 * capacityMah.Value ? 0 : -1;
        }
    }
}
