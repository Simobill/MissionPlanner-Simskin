using MissionPlanner.OpsGCS.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace MissionPlannerTests.OpsGCS
{
    [TestClass]
    public class FlightActionsTests
    {
        private static ActionContext Ctx(VehicleClass c, bool armed = false, bool inAir = false, string mode = "LOITER",
            int count = 5, bool eng = false)
        {
            return new ActionContext { Class = c, Connected = true, Armed = armed, InAir = inAir, Mode = mode, MissionCount = count, Engineer = eng };
        }

        private static string Check(string act, double v, ActionContext c, bool force = false)
        {
            return FlightActions.Check(act, ref v, force, c);
        }

        [TestMethod]
        public void ClassifiesFirmwareNames()
        {
            Assert.AreEqual(VehicleClass.Plane, FlightActions.Classify("ArduPlane"));
            Assert.AreEqual(VehicleClass.Copter, FlightActions.Classify("ArduCopter2"));
            Assert.AreEqual(VehicleClass.Copter, FlightActions.Classify("ArduHeli"));
            Assert.AreEqual(VehicleClass.Rover, FlightActions.Classify("ArduRover"));
            Assert.AreEqual(VehicleClass.Other, FlightActions.Classify("ArduTracker"));
            Assert.AreEqual(VehicleClass.Other, FlightActions.Classify(null));
        }

        [TestMethod]
        public void RefusesWhenNotConnectedOrUnknown()
        {
            var c = Ctx(VehicleClass.Copter);
            c.Connected = false;
            Assert.IsNotNull(Check(FlightActions.Arm, 0, c));
            Assert.IsNotNull(Check("selfDestruct", 0, Ctx(VehicleClass.Copter)));
        }

        [TestMethod]
        public void DisarmInFlightNeedsEngineerForce()
        {
            var air = Ctx(VehicleClass.Copter, armed: true, inAir: true);
            Assert.IsNotNull(Check(FlightActions.Disarm, 0, air));
            Assert.IsNotNull(Check(FlightActions.Disarm, 0, air, force: true)); // operator may not force
            air.Engineer = true;
            Assert.IsNull(Check(FlightActions.Disarm, 0, air, force: true));
            Assert.IsNull(Check(FlightActions.Disarm, 0, Ctx(VehicleClass.Copter, armed: true)));
        }

        [TestMethod]
        public void ForceOnlyForArmAndDisarm()
        {
            Assert.IsNotNull(Check(FlightActions.Speed, 10, Ctx(VehicleClass.Plane, eng: true), force: true));
            Assert.IsNull(Check(FlightActions.Arm, 0, Ctx(VehicleClass.Plane, eng: true), force: true));
        }

        [TestMethod]
        public void TakeoffIsCopterOnlyArmedOnGroundAndInRange()
        {
            Assert.IsNotNull(Check(FlightActions.Takeoff, 30, Ctx(VehicleClass.Plane, armed: true)));
            Assert.IsNotNull(Check(FlightActions.Takeoff, 30, Ctx(VehicleClass.Copter)));
            Assert.IsNotNull(Check(FlightActions.Takeoff, 30, Ctx(VehicleClass.Copter, armed: true, inAir: true)));
            Assert.IsNotNull(Check(FlightActions.Takeoff, 1, Ctx(VehicleClass.Copter, armed: true)));
            Assert.IsNotNull(Check(FlightActions.Takeoff, double.NaN, Ctx(VehicleClass.Copter, armed: true)));
            Assert.IsNull(Check(FlightActions.Takeoff, 30, Ctx(VehicleClass.Copter, armed: true)));
        }

        [TestMethod]
        public void SetWpRoundsAndStaysInsideMission()
        {
            var v = 2.6;
            Assert.IsNull(FlightActions.Check(FlightActions.SetWp, ref v, false, Ctx(VehicleClass.Plane)));
            Assert.AreEqual(3, v, 1e-9);
            Assert.IsNotNull(Check(FlightActions.SetWp, 0, Ctx(VehicleClass.Plane)));   // home
            Assert.IsNotNull(Check(FlightActions.SetWp, 5, Ctx(VehicleClass.Plane)));   // 5 items = home + 1..4
            Assert.IsNotNull(Check(FlightActions.SetWp, 1, Ctx(VehicleClass.Plane, count: 1)));
        }

        [TestMethod]
        public void MissionStartNeedsMissionAndArmed()
        {
            Assert.IsNotNull(Check(FlightActions.MissionStart, 0, Ctx(VehicleClass.Plane, armed: true, count: 1)));
            Assert.IsNotNull(Check(FlightActions.MissionStart, 0, Ctx(VehicleClass.Plane)));
            Assert.IsNull(Check(FlightActions.MissionStart, 0, Ctx(VehicleClass.Plane, armed: true)));
        }

        [TestMethod]
        public void AltitudeRules()
        {
            Assert.IsNotNull(Check(FlightActions.Alt, 100, Ctx(VehicleClass.Rover, armed: true)));
            Assert.IsNotNull(Check(FlightActions.Alt, 100, Ctx(VehicleClass.Copter, armed: true, mode: "AUTO")));
            Assert.IsNull(Check(FlightActions.Alt, 100, Ctx(VehicleClass.Copter, armed: true, mode: "Guided")));
            Assert.IsNull(Check(FlightActions.Alt, 100, Ctx(VehicleClass.Plane, armed: true, mode: "AUTO")));
            Assert.IsNotNull(Check(FlightActions.Alt, 4000, Ctx(VehicleClass.Plane, armed: true)));
        }

        [TestMethod]
        public void EngineerActionsNeedEngineerAndDisarmed()
        {
            Assert.IsNotNull(Check(FlightActions.Reboot, 0, Ctx(VehicleClass.Plane)));
            Assert.IsNotNull(Check(FlightActions.Reboot, 0, Ctx(VehicleClass.Plane, armed: true, eng: true)));
            Assert.IsNull(Check(FlightActions.Reboot, 0, Ctx(VehicleClass.Plane, eng: true)));
            Assert.IsNull(Check(FlightActions.CalBaro, 0, Ctx(VehicleClass.Copter, eng: true)));
        }

        [TestMethod]
        public void ParamFixesAreWhitelistedAndEngineerOnly()
        {
            Assert.IsNull(FlightActions.CheckParam("TERRAIN_FOLLOW", 16, true, true));
            Assert.IsNotNull(FlightActions.CheckParam("TERRAIN_FOLLOW", 16, false, true));
            Assert.IsNotNull(FlightActions.CheckParam("TERRAIN_FOLLOW", 16, true, false));
            Assert.IsNotNull(FlightActions.CheckParam("ARMING_CHECK", 0, true, true));
            Assert.IsNotNull(FlightActions.CheckParam("TERRAIN_ENABLE", 2, true, true));
            Assert.IsNotNull(FlightActions.CheckParam("TERRAIN_FOLLOW", 1.5, true, true));
            Assert.IsTrue(FlightActions.PlaneRtlFollowsTerrain(16));
            Assert.IsTrue(FlightActions.PlaneRtlFollowsTerrain(1));
            Assert.IsFalse(FlightActions.PlaneRtlFollowsTerrain(10));   // FBWB + AUTO only
        }

        [TestMethod]
        public void InFlightSettingsAndGoto()
        {
            Assert.IsNull(Check(FlightActions.OrbitRadius, 150, Ctx(VehicleClass.Plane, armed: true, mode: "AUTO")));
            Assert.IsNotNull(Check(FlightActions.OrbitRadius, 5, Ctx(VehicleClass.Plane)));
            Assert.IsNotNull(Check(FlightActions.RtlAlt, 100, Ctx(VehicleClass.Rover)));
            Assert.IsNull(Check(FlightActions.RtlAlt, 100, Ctx(VehicleClass.Copter, armed: true, inAir: true, mode: "AUTO")));
            Assert.IsNull(Check(FlightActions.GimbalLock, 0, Ctx(VehicleClass.Plane)));
            Assert.IsNotNull(Check(FlightActions.Goto, 100, Ctx(VehicleClass.Copter, armed: true)));            // on the ground
            Assert.IsNull(Check(FlightActions.Goto, 100, Ctx(VehicleClass.Copter, armed: true, inAir: true)));
            Assert.IsNull(Check(FlightActions.Goto, 0, Ctx(VehicleClass.Rover, armed: true)));
            Assert.IsNull(FlightActions.CheckGoto(38.0, 23.7, 38.01, 23.71));
            Assert.IsNotNull(FlightActions.CheckGoto(39.0, 23.7, 38.0, 23.7));                                  // 111 km
            CollectionAssertFirst("RTL_ALTITUDE", FlightActions.SettingParams(FlightActions.RtlAlt, VehicleClass.Plane));
            Assert.AreEqual(15000, FlightActions.ToParamUnits(150, "cm", "RTL_ALT"), 1e-9);
            Assert.AreEqual(150, FlightActions.ToParamUnits(150, "m", "WP_LOITER_RAD"), 1e-9);
            Assert.AreEqual(15000, FlightActions.ToParamUnits(150, "", "ALT_HOLD_RTL"), 1e-9);
        }

        [TestMethod]
        public void OrbitRulesAndCopterEntry()
        {
            Assert.IsNull(Check(FlightActions.Orbit, 120, Ctx(VehicleClass.Plane, armed: true, inAir: true)));
            Assert.IsNotNull(Check(FlightActions.Orbit, 120, Ctx(VehicleClass.Rover, armed: true)));
            Assert.IsNotNull(Check(FlightActions.Orbit, 5, Ctx(VehicleClass.Copter, armed: true, inAir: true)));
            Assert.IsNull(Check(FlightActions.Roi, 0, Ctx(VehicleClass.Copter)));
            double la, lo, yaw;
            // vehicle due east of the centre: edge point 100 m east, facing west
            FlightActions.CopterOrbitEntry(38.0, 23.7, 38.0, 23.72, 100, out la, out lo, out yaw);
            Assert.AreEqual(100, FlightActions.DistanceM(38.0, 23.7, la, lo), 0.5);
            Assert.AreEqual(270, yaw, 0.5);
            Assert.AreEqual(90, FlightActions.BearingDeg(38.0, 23.7, 38.0, 23.72), 0.1);
        }

        private static void CollectionAssertFirst(string expected, string[] list)
        {
            Assert.IsTrue(list.Length > 0);
            Assert.AreEqual(expected, list[0]);
        }

        [TestMethod]
        public void AirborneGuessAndSpeedType()
        {
            Assert.IsFalse(FlightActions.LooksAirborne(false, 50, 20, VehicleClass.Plane));
            Assert.IsTrue(FlightActions.LooksAirborne(true, 10, 0, VehicleClass.Copter));
            Assert.IsTrue(FlightActions.LooksAirborne(true, 0, 5, VehicleClass.Plane));
            Assert.IsFalse(FlightActions.LooksAirborne(true, 0, 5, VehicleClass.Rover));
            Assert.AreEqual(0f, FlightActions.SpeedType(VehicleClass.Plane));
            Assert.AreEqual(1f, FlightActions.SpeedType(VehicleClass.Copter));
        }
    }
}
