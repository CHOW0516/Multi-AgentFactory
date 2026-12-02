(* OpenPLC v4.4.0 demo. The mapped words report simulated telemetry. *)
FUNCTION_BLOCK SimulatedMachine
VAR_INPUT
    cycle_length : UINT;
    run_length : UINT;
    simulated_fault : BOOL;
END_VAR
VAR_OUTPUT
    run_word : UINT;
    fault_word : UINT;
    heartbeat : UINT;
    count_hi : UINT;
    count_lo : UINT;
END_VAR
VAR
    cycle_tick : UINT := 0;
    lifetime : UDINT := 0;
END_VAR

heartbeat := heartbeat + 1;
fault_word := BOOL_TO_UINT(simulated_fault);
run_word := BOOL_TO_UINT((cycle_tick < run_length) AND NOT simulated_fault);
IF run_word = 1 THEN
    lifetime := lifetime + 1;
END_IF;
cycle_tick := (cycle_tick + 1) MOD cycle_length;
count_hi := UDINT_TO_UINT(lifetime / 65536);
count_lo := UDINT_TO_UINT(lifetime MOD 65536);
END_FUNCTION_BLOCK

PROGRAM Main
VAR
    demo_second : UINT := 0;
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

(* A short, isolated fault makes the laser's channel easy to verify. *)
demo_second := (demo_second + 1) MOD 60;

(* LATHE-01 *)
machine_0(cycle_length := 17, run_length := 12, simulated_fault := FALSE);
run_0 := machine_0.run_word;
fault_0 := machine_0.fault_word;
heartbeat_0 := machine_0.heartbeat;
signature_0 := 19782;
count_hi_0 := machine_0.count_hi;
count_lo_0 := machine_0.count_lo;
reserved_0 := 0;
channel_0 := 0;

(* LATHE-02 *)
machine_1(cycle_length := 23, run_length := 16, simulated_fault := FALSE);
run_1 := machine_1.run_word;
fault_1 := machine_1.fault_word;
heartbeat_1 := machine_1.heartbeat;
signature_1 := 19782;
count_hi_1 := machine_1.count_hi;
count_lo_1 := machine_1.count_lo;
reserved_1 := 0;
channel_1 := 1;

(* MILL-01 *)
machine_2(cycle_length := 19, run_length := 13, simulated_fault := FALSE);
run_2 := machine_2.run_word;
fault_2 := machine_2.fault_word;
heartbeat_2 := machine_2.heartbeat;
signature_2 := 19782;
count_hi_2 := machine_2.count_hi;
count_lo_2 := machine_2.count_lo;
reserved_2 := 0;
channel_2 := 2;

(* MILL-02 *)
machine_3(cycle_length := 29, run_length := 21, simulated_fault := FALSE);
run_3 := machine_3.run_word;
fault_3 := machine_3.fault_word;
heartbeat_3 := machine_3.heartbeat;
signature_3 := 19782;
count_hi_3 := machine_3.count_hi;
count_lo_3 := machine_3.count_lo;
reserved_3 := 0;
channel_3 := 3;

(* LASER-01 *)
machine_4(cycle_length := 13, run_length := 9, simulated_fault := (demo_second >= 12) AND (demo_second < 20));
run_4 := machine_4.run_word;
fault_4 := machine_4.fault_word;
heartbeat_4 := machine_4.heartbeat;
signature_4 := 19782;
count_hi_4 := machine_4.count_hi;
count_lo_4 := machine_4.count_lo;
reserved_4 := 0;
channel_4 := 4;

(* BRAKE-01 *)
machine_5(cycle_length := 31, run_length := 20, simulated_fault := FALSE);
run_5 := machine_5.run_word;
fault_5 := machine_5.fault_word;
heartbeat_5 := machine_5.heartbeat;
signature_5 := 19782;
count_hi_5 := machine_5.count_hi;
count_lo_5 := machine_5.count_lo;
reserved_5 := 0;
channel_5 := 5;

(* QC-01 *)
machine_6(cycle_length := 11, run_length := 7, simulated_fault := FALSE);
run_6 := machine_6.run_word;
fault_6 := machine_6.fault_word;
heartbeat_6 := machine_6.heartbeat;
signature_6 := 19782;
count_hi_6 := machine_6.count_hi;
count_lo_6 := machine_6.count_lo;
reserved_6 := 0;
channel_6 := 6;

(* PACK-01 *)
machine_7(cycle_length := 37, run_length := 24, simulated_fault := FALSE);
run_7 := machine_7.run_word;
fault_7 := machine_7.fault_word;
heartbeat_7 := machine_7.heartbeat;
signature_7 := 19782;
count_hi_7 := machine_7.count_hi;
count_lo_7 := machine_7.count_lo;
reserved_7 := 0;
channel_7 := 7;
END_PROGRAM

CONFIGURATION Config0
RESOURCE Res0 ON PLC
    TASK tick(INTERVAL := T#1s, PRIORITY := 0);
    PROGRAM demo_floor WITH tick : Main;
END_RESOURCE
END_CONFIGURATION
