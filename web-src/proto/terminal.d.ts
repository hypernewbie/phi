import { BinaryReader, BinaryWriter } from "@bufbuild/protobuf/wire";
import { Notification } from "./events.js";
export declare const protobufPackage = "phi.websocket.terminal.v1";
export declare const protobufFileName = "terminal.proto";
/**
 * TerminalRefreshOutcome is the repaint receipt vocabulary. UNSPECIFIED is
 * never sent; a client treats it as UNKNOWN.
 */
export declare enum TerminalRefreshOutcome {
    TERMINAL_REFRESH_OUTCOME_UNSPECIFIED = 0,
    TERMINAL_REFRESH_OUTCOME_DISPATCHED = 1,
    TERMINAL_REFRESH_OUTCOME_NOT_SENT = 2,
    TERMINAL_REFRESH_OUTCOME_UNKNOWN = 3,
    UNRECOGNIZED = -1
}
export interface TerminalClientFrame {
    payload: {
        $case: "input";
        value: Uint8Array;
    } | {
        $case: "resize";
        value: TerminalResize;
    } | {
        $case: "ping";
        value: TerminalPing;
    } | undefined;
}
export interface TerminalResize {
    cols?: number | undefined;
    rows?: number | undefined;
    /**
     * Correlates an attach-time Pi repaint with its receipt. Absent or empty
     * is an ordinary resize; a repaint request never travels as PTY input.
     */
    refreshRequestId?: string | undefined;
}
export interface TerminalPing {
}
export interface TerminalServerFrame {
    payload: {
        $case: "attach";
        value: TerminalAttach;
    } | {
        $case: "output";
        value: TerminalOutput;
    } | {
        $case: "pong";
        value: TerminalPong;
    } | {
        $case: "exit";
        value: TerminalExit;
    } | {
        $case: "dropNotice";
        value: TerminalDropNotice;
    } | {
        $case: "title";
        value: TerminalTitle;
    } | {
        $case: "bridgeState";
        value: TerminalBridgeState;
    } | {
        $case: "settlement";
        value: TerminalSettlement;
    } | {
        $case: "notification";
        value: Notification;
    } | {
        $case: "geometry";
        value: TerminalGeometry;
    } | {
        $case: "refreshResult";
        value: TerminalRefreshResult;
    } | {
        $case: "fastModeDowngraded";
        value: TerminalFastModeDowngraded;
    } | undefined;
}
export interface TerminalAttach {
    epoch?: bigint | undefined;
    oldest?: bigint | undefined;
    head?: bigint | undefined;
    checkpoint: TerminalCheckpoint | undefined;
    replayFrom?: bigint | undefined;
    initialCols?: number | undefined;
    initialRows?: number | undefined;
    eventCursor?: string | undefined;
    historyIncomplete?: boolean | undefined;
    ephemeral?: boolean | undefined;
    /**
     * Certified RAM-window floor. Byte positions below floor are gone and
     * a replay from there is refused. The geometry fields are the grid the
     * server had in effect at the floor and at the head.
     */
    floorEventCursor?: string | undefined;
    floorCols?: number | undefined;
    floorRows?: number | undefined;
    headCols?: number | undefined;
    headRows?: number | undefined;
    /** True when the attached Pi can redraw its own live screen on request. */
    terminalRefreshAvailable?: boolean | undefined;
}
export interface TerminalCheckpoint {
    kind?: string | undefined;
    through?: bigint | undefined;
    cols?: number | undefined;
    rows?: number | undefined;
    data: Uint8Array;
    eventCursor?: string | undefined;
}
export interface TerminalOutput {
    start?: bigint | undefined;
    data: Uint8Array;
}
/**
 * TerminalGeometry is one committed backend resize on the live stream.
 * Every byte at seq >= at_seq was produced under cols x rows. Receivers
 * adopt it for their parser and never answer with a resize of their own.
 */
export interface TerminalGeometry {
    atSeq?: bigint | undefined;
    cols?: number | undefined;
    rows?: number | undefined;
    eventCursor?: string | undefined;
}
export interface TerminalPong {
}
/**
 * TerminalRefreshResult is one repaint receipt, delivered only to the
 * socket that asked. The repainting terminal's PTY bytes stay pane-wide.
 */
export interface TerminalRefreshResult {
    requestId?: string | undefined;
    outcome?: TerminalRefreshOutcome | undefined;
    reason?: string | undefined;
}
export interface TerminalExit {
    code?: number | undefined;
}
/**
 * TerminalDropNotice is the slow-client warning. It renders beside the
 * byte stream, so sequence accounting is untouched.
 */
export interface TerminalDropNotice {
}
/**
 * TerminalTitle carries one Pi session-title push. Revision is capped
 * server-side below 2^53, so it always fits a safe JS integer.
 */
export interface TerminalTitle {
    paneId?: string | undefined;
    sessionId?: string | undefined;
    title?: string | undefined;
    revision?: bigint | undefined;
}
/**
 * TerminalBridgeState is one Pi-bridge view push. Absent booleans differ
 * from false: the UI adopts a flipped value only when the key arrives.
 * Identifiers stay exact uint64 on the wire; the UI keeps decimal
 * strings, so adapters convert at the boundary.
 */
export interface TerminalBridgeState {
    state?: string | undefined;
    reason?: string | undefined;
    generation?: bigint | undefined;
    telemetryRevision?: bigint | undefined;
    lastRun?: bigint | undefined;
    lastOutcome?: string | undefined;
    running?: boolean | undefined;
    connected?: boolean | undefined;
    model?: string | undefined;
    capabilities: string[];
    paneId?: string | undefined;
    thinkingLevel?: string | undefined;
    contextTokens?: number | undefined;
    contextWindow?: number | undefined;
    contextPercent?: number | undefined;
    compactIdle?: boolean | undefined;
    compactQueued?: boolean | undefined;
    compactActive?: boolean | undefined;
    compactPending?: boolean | undefined;
    processId?: string | undefined;
    runId?: bigint | undefined;
    contextRevision?: bigint | undefined;
    reloadIdle?: boolean | undefined;
    reloadQueued?: boolean | undefined;
    reloadActive?: boolean | undefined;
    reloadCompactPending?: boolean | undefined;
    reloadPending?: boolean | undefined;
    reloadHighWater?: bigint | undefined;
    serviceTier?: string | undefined;
    serviceTierApplies?: boolean | undefined;
}
/** TerminalSettlement reports one observed Pi run outcome. */
export interface TerminalSettlement {
    generation?: bigint | undefined;
    run?: bigint | undefined;
    outcome?: string | undefined;
    paneId?: string | undefined;
}
/**
 * TerminalFastModeDowngraded reports that a Fast-mode reply was served at the
 * standard tier. sequence is positive and monotonic per runtime generation so
 * browsers show each warning once.
 */
export interface TerminalFastModeDowngraded {
    paneId?: string | undefined;
    generation?: bigint | undefined;
    sequence?: bigint | undefined;
    runId?: bigint | undefined;
}
export declare const TerminalClientFrame: MessageFns<TerminalClientFrame>;
export declare const TerminalResize: MessageFns<TerminalResize>;
export declare const TerminalPing: MessageFns<TerminalPing>;
export declare const TerminalServerFrame: MessageFns<TerminalServerFrame>;
export declare const TerminalAttach: MessageFns<TerminalAttach>;
export declare const TerminalCheckpoint: MessageFns<TerminalCheckpoint>;
export declare const TerminalOutput: MessageFns<TerminalOutput>;
export declare const TerminalGeometry: MessageFns<TerminalGeometry>;
export declare const TerminalPong: MessageFns<TerminalPong>;
export declare const TerminalRefreshResult: MessageFns<TerminalRefreshResult>;
export declare const TerminalExit: MessageFns<TerminalExit>;
export declare const TerminalDropNotice: MessageFns<TerminalDropNotice>;
export declare const TerminalTitle: MessageFns<TerminalTitle>;
export declare const TerminalBridgeState: MessageFns<TerminalBridgeState>;
export declare const TerminalSettlement: MessageFns<TerminalSettlement>;
export declare const TerminalFastModeDowngraded: MessageFns<TerminalFastModeDowngraded>;
type Builtin = Date | Function | Uint8Array | string | number | boolean | bigint | undefined;
export type DeepPartial<T> = T extends bigint ? string | number | bigint : T extends Builtin ? T : T extends globalThis.Array<infer U> ? globalThis.Array<DeepPartial<U>> : T extends ReadonlyArray<infer U> ? ReadonlyArray<DeepPartial<U>> : T extends {
    $case: string;
    value: unknown;
} ? {
    $case: T["$case"];
    value?: DeepPartial<T["value"]>;
} : T extends {} ? {
    [K in keyof T]?: DeepPartial<T[K]>;
} : Partial<T>;
type KeysOfUnion<T> = T extends T ? keyof T : never;
export type Exact<P, I extends P> = P extends Builtin ? P : P & {
    [K in keyof P]: Exact<P[K], I[K]>;
} & {
    [K in Exclude<keyof I, KeysOfUnion<P>>]: never;
};
export interface MessageFns<T> {
    encode(message: T, writer?: BinaryWriter): BinaryWriter;
    decode(input: BinaryReader | Uint8Array, length?: number): T;
    create<I extends Exact<DeepPartial<T>, I>>(base?: I): T;
    fromPartial<I extends Exact<DeepPartial<T>, I>>(object: I): T;
}
export {};
