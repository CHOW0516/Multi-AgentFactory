(* OpenPLC v4.4.0 press-to-stroke demo (200 ms scan, 1 Hz heartbeat & idle timer).
   Each rising edge of start_* (Force True) counts +1 stroke, sets the machine Running,
   and keeps it Running until 120 seconds (2 minutes) pass without a new stroke, then returns to Idle.
   reset_start / reset_fault write FALSE back to start_* / fault_* every scan: while forced TRUE
   they remain TRUE, and the moment you click Release Force they snap back to FALSE automatically
   with zero extra stroke count, ready for the next Force True. *)
FUNCTION_BLOCK SimulatedMachine
VAR_INPUT
    start_button : BOOL;
    fault_input : BOOL;
    idle_timeout_seconds : UINT;
    channel_id : UINT;
END_VAR
VAR_OUTPUT
    running_out : BOOL;
    run_word : UINT;
    fault_word : UINT;
    heartbeat : UINT;
    signature_word : UINT;
    count_hi : UINT;
    count_lo : UINT;
    reserved_word : UINT;
    channel_word : UINT;
    reset_start : BOOL;
    reset_fault : BOOL;
END_VAR
VAR
    initialized : BOOL := FALSE;
    prev_start : BOOL := FALSE;
    stroke_pulse : BOOL := FALSE;
    hb_ticks : UINT := 4;
    idle_ticks : UINT := 0;
    idle_remaining : UINT := 0;
    lifetime : UDINT := 0;
END_VAR

hb_ticks := hb_ticks + 1;
IF hb_ticks >= 5 THEN
    hb_ticks := 0;
    heartbeat := heartbeat + 1;
END_IF;

IF NOT initialized THEN
    prev_start := start_button;
    initialized := TRUE;
    stroke_pulse := FALSE;
ELSE
    (* Strict rising edge (FALSE -> TRUE): Force True counts +1; Release Force or Force False never counts. *)
    stroke_pulse := start_button AND NOT prev_start;
    prev_start := start_button;
END_IF;

IF fault_input THEN
    (* Fault/E-stop sets machine down immediately and ignores strokes until cleared. *)
    idle_remaining := 0;
    idle_ticks := 0;
    fault_word := 1;
    run_word := 0;
    running_out := FALSE;
ELSE
    fault_word := 0;
    IF stroke_pulse THEN
        lifetime := lifetime + 1;
        idle_ticks := 0;
        IF idle_timeout_seconds = 0 THEN
            idle_remaining := 120;
        ELSE
            idle_remaining := idle_timeout_seconds;
        END_IF;
    ELSIF idle_remaining > 0 THEN
        idle_ticks := idle_ticks + 1;
        IF idle_ticks >= 5 THEN
            idle_ticks := 0;
            idle_remaining := idle_remaining - 1;
        END_IF;
    END_IF;

    IF idle_remaining > 0 THEN
        run_word := 1;
        running_out := TRUE;
    ELSE
        run_word := 0;
        running_out := FALSE;
    END_IF;
END_IF;

signature_word := 19782;
count_hi := UDINT_TO_UINT(lifetime / 65536);
count_lo := UDINT_TO_UINT(lifetime MOD 65536);
reserved_word := 0;
channel_word := channel_id;
reset_start := FALSE;
reset_fault := FALSE;
END_FUNCTION_BLOCK

PROGRAM Main
VAR
    (* Operator stroke buttons: Force True = +1 stroke (Running for 120s); Release Force snaps back to FALSE with 0 extra count. *)
    start_lathe_01 : BOOL := FALSE;
    start_lathe_02 : BOOL := FALSE;
    start_mill_01 : BOOL := FALSE;
    start_mill_02 : BOOL := FALSE;
    start_laser_01 : BOOL := FALSE;
    start_brake_01 : BOOL := FALSE;
    start_qc_01 : BOOL := FALSE;
    start_pack_01 : BOOL := FALSE;

    (* Fault / E-stop switches: TRUE puts the machine down immediately. *)
    fault_lathe_01 : BOOL := FALSE;
    fault_lathe_02 : BOOL := FALSE;
    fault_mill_01 : BOOL := FALSE;
    fault_mill_02 : BOOL := FALSE;
    fault_laser_01 : BOOL := FALSE;
    fault_brake_01 : BOOL := FALSE;
    fault_qc_01 : BOOL := FALSE;
    fault_pack_01 : BOOL := FALSE;

    (* LATHE-01 *)
    machine_0 : SimulatedMachine;
    run_0 AT %QW0 : UINT;
    fault_0 AT %QW1 : UINT;
    heartbeat_0 AT %QW2 : UINT;
    signature_0 AT %QW3 : UINT;
    count_hi_0 AT %QW4 : UINT;
    count_lo_0 AT %QW5 : UINT;
    reserved_0 AT %QW6 : UINT;
    channel_0 AT %QW7 : UINT;

    (* LATHE-02 *)
    machine_1 : SimulatedMachine;
    run_1 AT %QW8 : UINT;
    fault_1 AT %QW9 : UINT;
    heartbeat_1 AT %QW10 : UINT;
    signature_1 AT %QW11 : UINT;
    count_hi_1 AT %QW12 : UINT;
    count_lo_1 AT %QW13 : UINT;
    reserved_1 AT %QW14 : UINT;
    channel_1 AT %QW15 : UINT;

    (* MILL-01 *)
    machine_2 : SimulatedMachine;
    run_2 AT %QW16 : UINT;
    fault_2 AT %QW17 : UINT;
    heartbeat_2 AT %QW18 : UINT;
    signature_2 AT %QW19 : UINT;
    count_hi_2 AT %QW20 : UINT;
    count_lo_2 AT %QW21 : UINT;
    reserved_2 AT %QW22 : UINT;
    channel_2 AT %QW23 : UINT;

    (* MILL-02 *)
    machine_3 : SimulatedMachine;
    run_3 AT %QW24 : UINT;
    fault_3 AT %QW25 : UINT;
    heartbeat_3 AT %QW26 : UINT;
    signature_3 AT %QW27 : UINT;
    count_hi_3 AT %QW28 : UINT;
    count_lo_3 AT %QW29 : UINT;
    reserved_3 AT %QW30 : UINT;
    channel_3 AT %QW31 : UINT;

    (* LASER-01 *)
    machine_4 : SimulatedMachine;
    run_4 AT %QW32 : UINT;
    fault_4 AT %QW33 : UINT;
    heartbeat_4 AT %QW34 : UINT;
    signature_4 AT %QW35 : UINT;
    count_hi_4 AT %QW36 : UINT;
    count_lo_4 AT %QW37 : UINT;
    reserved_4 AT %QW38 : UINT;
    channel_4 AT %QW39 : UINT;

    (* BRAKE-01 *)
    machine_5 : SimulatedMachine;
    run_5 AT %QW40 : UINT;
    fault_5 AT %QW41 : UINT;
    heartbeat_5 AT %QW42 : UINT;
    signature_5 AT %QW43 : UINT;
    count_hi_5 AT %QW44 : UINT;
    count_lo_5 AT %QW45 : UINT;
    reserved_5 AT %QW46 : UINT;
    channel_5 AT %QW47 : UINT;

    (* QC-01 *)
    machine_6 : SimulatedMachine;
    run_6 AT %QW48 : UINT;
    fault_6 AT %QW49 : UINT;
    heartbeat_6 AT %QW50 : UINT;
    signature_6 AT %QW51 : UINT;
    count_hi_6 AT %QW52 : UINT;
    count_lo_6 AT %QW53 : UINT;
    reserved_6 AT %QW54 : UINT;
    channel_6 AT %QW55 : UINT;

    (* PACK-01 *)
    machine_7 : SimulatedMachine;
    run_7 AT %QW56 : UINT;
    fault_7 AT %QW57 : UINT;
    heartbeat_7 AT %QW58 : UINT;
    signature_7 AT %QW59 : UINT;
    count_hi_7 AT %QW60 : UINT;
    count_lo_7 AT %QW61 : UINT;
    reserved_7 AT %QW62 : UINT;
    channel_7 AT %QW63 : UINT;
END_VAR

(* LATHE-01 *)
machine_0(start_button := start_lathe_01, fault_input := fault_lathe_01, idle_timeout_seconds := 120, channel_id := 0);
run_0 := machine_0.run_word;
fault_0 := machine_0.fault_word;
heartbeat_0 := machine_0.heartbeat;
signature_0 := machine_0.signature_word;
count_hi_0 := machine_0.count_hi;
count_lo_0 := machine_0.count_lo;
reserved_0 := machine_0.reserved_word;
channel_0 := machine_0.channel_word;
start_lathe_01 := machine_0.reset_start;
fault_lathe_01 := machine_0.reset_fault;

(* LATHE-02 *)
machine_1(start_button := start_lathe_02, fault_input := fault_lathe_02, idle_timeout_seconds := 120, channel_id := 1);
run_1 := machine_1.run_word;
fault_1 := machine_1.fault_word;
heartbeat_1 := machine_1.heartbeat;
signature_1 := machine_1.signature_word;
count_hi_1 := machine_1.count_hi;
count_lo_1 := machine_1.count_lo;
reserved_1 := machine_1.reserved_word;
channel_1 := machine_1.channel_word;
start_lathe_02 := machine_1.reset_start;
fault_lathe_02 := machine_1.reset_fault;

(* MILL-01 *)
machine_2(start_button := start_mill_01, fault_input := fault_mill_01, idle_timeout_seconds := 120, channel_id := 2);
run_2 := machine_2.run_word;
fault_2 := machine_2.fault_word;
heartbeat_2 := machine_2.heartbeat;
signature_2 := machine_2.signature_word;
count_hi_2 := machine_2.count_hi;
count_lo_2 := machine_2.count_lo;
reserved_2 := machine_2.reserved_word;
channel_2 := machine_2.channel_word;
start_mill_01 := machine_2.reset_start;
fault_mill_01 := machine_2.reset_fault;

(* MILL-02 *)
machine_3(start_button := start_mill_02, fault_input := fault_mill_02, idle_timeout_seconds := 120, channel_id := 3);
run_3 := machine_3.run_word;
fault_3 := machine_3.fault_word;
heartbeat_3 := machine_3.heartbeat;
signature_3 := machine_3.signature_word;
count_hi_3 := machine_3.count_hi;
count_lo_3 := machine_3.count_lo;
reserved_3 := machine_3.reserved_word;
channel_3 := machine_3.channel_word;
start_mill_02 := machine_3.reset_start;
fault_mill_02 := machine_3.reset_fault;

(* LASER-01 *)
machine_4(start_button := start_laser_01, fault_input := fault_laser_01, idle_timeout_seconds := 120, channel_id := 4);
run_4 := machine_4.run_word;
fault_4 := machine_4.fault_word;
heartbeat_4 := machine_4.heartbeat;
signature_4 := machine_4.signature_word;
count_hi_4 := machine_4.count_hi;
count_lo_4 := machine_4.count_lo;
reserved_4 := machine_4.reserved_word;
channel_4 := machine_4.channel_word;
start_laser_01 := machine_4.reset_start;
fault_laser_01 := machine_4.reset_fault;

(* BRAKE-01 *)
machine_5(start_button := start_brake_01, fault_input := fault_brake_01, idle_timeout_seconds := 120, channel_id := 5);
run_5 := machine_5.run_word;
fault_5 := machine_5.fault_word;
heartbeat_5 := machine_5.heartbeat;
signature_5 := machine_5.signature_word;
count_hi_5 := machine_5.count_hi;
count_lo_5 := machine_5.count_lo;
reserved_5 := machine_5.reserved_word;
channel_5 := machine_5.channel_word;
start_brake_01 := machine_5.reset_start;
fault_brake_01 := machine_5.reset_fault;

(* QC-01 *)
machine_6(start_button := start_qc_01, fault_input := fault_qc_01, idle_timeout_seconds := 120, channel_id := 6);
run_6 := machine_6.run_word;
fault_6 := machine_6.fault_word;
heartbeat_6 := machine_6.heartbeat;
signature_6 := machine_6.signature_word;
count_hi_6 := machine_6.count_hi;
count_lo_6 := machine_6.count_lo;
reserved_6 := machine_6.reserved_word;
channel_6 := machine_6.channel_word;
start_qc_01 := machine_6.reset_start;
fault_qc_01 := machine_6.reset_fault;

(* PACK-01 *)
machine_7(start_button := start_pack_01, fault_input := fault_pack_01, idle_timeout_seconds := 120, channel_id := 7);
run_7 := machine_7.run_word;
fault_7 := machine_7.fault_word;
heartbeat_7 := machine_7.heartbeat;
signature_7 := machine_7.signature_word;
count_hi_7 := machine_7.count_hi;
count_lo_7 := machine_7.count_lo;
reserved_7 := machine_7.reserved_word;
channel_7 := machine_7.channel_word;
start_pack_01 := machine_7.reset_start;
fault_pack_01 := machine_7.reset_fault;
END_PROGRAM

CONFIGURATION Config0
RESOURCE Res0 ON PLC
    TASK tick(INTERVAL := T#200ms, PRIORITY := 0);
    PROGRAM demo_floor WITH tick : Main;
END_RESOURCE
END_CONFIGURATION
