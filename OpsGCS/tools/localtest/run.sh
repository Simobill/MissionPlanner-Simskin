#!/bin/sh
# Builds OpsGCS/Core with its MSTest tests against small stubs and runs them (no NuGet: Newtonsoft.Json comes from the .NET SDK).
# ./run.sh            all tests      ./run.sh FleetPatrol MissionEdit   only test classes whose name contains these words
# Known: MissionRepoTests.RejectsPathsAndNonMissions fails off Windows (a C:\ path is a plain file name there).
set -e
cd "$(dirname "$0")"
NJ=$(find "$(dirname "$(readlink -f "$(which dotnet)")")" -path '*/sdk/*' -name Newtonsoft.Json.dll | head -1)
[ -n "$NJ" ] || { echo "Newtonsoft.Json.dll not found in the .NET SDK"; exit 2; }
# MAV_CMD for CommandTable, cut from the generated MAVLink file
python3 - <<'P'
s = open('../../../ExtLibs/Mavlink/Mavlink.cs').read()
i = s.index('    public enum MAV_CMD: ushort'); j = s.index('{', i); d = 0; k = j
while True:
    d += {'{': 1, '}': -1}.get(s[k], 0)
    if s[k] == '}' and d == 0: break
    k += 1
open('Shim/MavCmd.g.cstub', 'w').write('using System;\nusing System.ComponentModel;\npublic partial class MAVLink\n{\n' + s[i:k + 1] + '\n}\npublic class hasLocationAttribute : Attribute { }\n')
P
dotnet build -v q -nologo -p:NewtonsoftPath="$NJ" | grep -E " error |warning CS8" || true
dotnet ../../../bin/localtest/Debug/net8.0/LocalTest.dll "$@"
