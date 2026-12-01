PROGRAM Main
VAR
    fault1 AT %IX0.0 : BOOL;
    fault2 AT %IX0.1 : BOOL;
    run1 AT %QW0 : UINT;
    alarm1 AT %QW1 : UINT;
    heartbeat1 AT %QW2 : UINT;
    signature1 AT %QW3 : UINT;
    count1hi AT %QW4 : UINT;
    count1lo AT %QW5 : UINT;
    reserved1 AT %QW6 : UINT;
    channel1 AT %QW7 : UINT;
    run2 AT %QW8 : UINT;
    alarm2 AT %QW9 : UINT;
    heartbeat2 AT %QW10 : UINT;
    signature2 AT %QW11 : UINT;
    count2hi AT %QW12 : UINT;
    count2lo AT %QW13 : UINT;
    reserved2 AT %QW14 : UINT;
    channel2 AT %QW15 : UINT;
    lifetime1 : UDINT := 0;
    lifetime2 : UDINT := 0;
END_VAR
(* Isolated test machines, no physical I/O or power measurement. One scan/second. *)
heartbeat1 := heartbeat1 + 1;
heartbeat2 := heartbeat2 + 1;
signature1 := 19782;
signature2 := 19782;
reserved1 := 0;
reserved2 := 0;
channel1 := 0;
channel2 := 1;
alarm1 := BOOL_TO_UINT(fault1);
alarm2 := BOOL_TO_UINT(fault2);
run1 := BOOL_TO_UINT((heartbeat1 MOD 20 < 15) AND NOT fault1);
run2 := BOOL_TO_UINT((heartbeat2 MOD 16 < 12) AND NOT fault2);
IF run1 = 1 THEN lifetime1 := lifetime1 + 1; END_IF;
IF run2 = 1 THEN lifetime2 := lifetime2 + 2; END_IF;
count1hi := UDINT_TO_UINT(lifetime1 / 65536);
count1lo := UDINT_TO_UINT(lifetime1 MOD 65536);
count2hi := UDINT_TO_UINT(lifetime2 / 65536);
count2lo := UDINT_TO_UINT(lifetime2 MOD 65536);
END_PROGRAM

CONFIGURATION Config0
RESOURCE Res0 ON PLC
    TASK tick(INTERVAL := T#1s, PRIORITY := 0);
    PROGRAM test WITH tick : Main;
END_RESOURCE
END_CONFIGURATION
