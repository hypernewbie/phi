import { connectControl } from './client.js';
import { mountChatPi } from './index.js';
import { hideSubagentStrip } from './subagents.js';
const chats = new Map();
const lastFleetSnapshots = new Map();
const statuses = new Map();
const controls = new Map();
const statusListeners = new Set();
function cloneStatus(status) {
    return {
        ...status,
        skills: status.skills ? [...status.skills] : status.skills,
        commands: status.commands
            ? status.commands.map((entry) => ({ ...entry }))
            : status.commands,
    };
}
function cloneControls(state) {
    return { ...state };
}
function notifyPiRpcStatus(paneId) {
    const status = statuses.get(paneId);
    for (const listener of statusListeners)
        listener(paneId, status ? cloneStatus(status) : null);
}
function setPiRpcStatus(paneId, status) {
    if (status === null)
        statuses.delete(paneId);
    else
        statuses.set(paneId, cloneStatus(status));
    notifyPiRpcStatus(paneId);
}
function setPiRpcControls(paneId, state) {
    if (state === null)
        controls.delete(paneId);
    else
        controls.set(paneId, cloneControls(state));
    // Readiness, busy/queue state, transcript changes, and teardown share the
    // existing status subscription so terminal controls repaint without a
    // second browser-wide listener contract.
    notifyPiRpcStatus(paneId);
}
function missingPane(paneId) {
    return Promise.reject(new Error(`unknown or destroyed Pi RPC pane: ${paneId}`));
}
export function mountRpcChat(paneId, container, cwd, sessionPath, agent = 'pi') {
    destroyRpcChat(paneId);
    // The transport can refuse the stream while no call is pending; report
    // that to the mounted chat instead of leaving it looking ready.
    let reportStreamFailure = null;
    const chat = mountChatPi(container, cwd, connectControl((message) => reportStreamFailure?.(message)), sessionPath, (status) => setPiRpcStatus(paneId, status), (state) => setPiRpcControls(paneId, state), (snapshot) => lastFleetSnapshots.set(paneId, snapshot), 
    // The composer and staged attachments belong to the terminal, so a
    // recovered draft travels as a document event rather than a second
    // DOM writer.
    (recovery) => {
        document.dispatchEvent(new CustomEvent('phi:pi-queue-recovery', {
            detail: { paneId, recovery },
        }));
    }, agent, () => {
        if (chats.get(paneId) === chat)
            mountRpcChat(paneId, container, cwd, sessionPath, agent);
    });
    reportStreamFailure = (message) => chat.streamFailed(message);
    chats.set(paneId, chat);
}
/** Repaint the shared subagent strip for the active tab: replay the
 * pane's last fleet snapshot via its handle, or hide the strip when the
 * tab has no chat handle (plain terminal/review tabs). */
export function syncPiSubagentStrip(paneId) {
    const chat = chats.get(paneId);
    if (chat)
        chat.refreshFleet();
    else
        hideSubagentStrip();
}
/** `followUp` queues behind the running turn (Pi's Alt+Enter) instead of
 * steering into it; the chat demotes it to a normal prompt while idle. */
export function rpcChatSend(paneId, payload, options) {
    return chats.get(paneId)?.send(payload, options) ?? false;
}
export async function rpcChatSendPsi(paneId, payload) {
    const chat = chats.get(paneId);
    if (!chat)
        return false;
    const accepted = await chat.sendPsi(payload);
    if (chat !== chats.get(paneId))
        throw new Error('Psi pane replaced');
    return accepted;
}
export function rpcChatSearch(paneId, query, onUpdate) {
    return chats.get(paneId)?.searchTranscript(query, onUpdate) ?? null;
}
export function rpcChatReveal(paneId, result) {
    return chats.get(paneId)?.revealTranscriptSearchResult(result) ?? false;
}
export function rpcChatModels(paneId) {
    return chats.get(paneId)?.getModels() ?? missingPane(paneId);
}
export function rpcChatThinkingLevels(paneId) {
    return chats.get(paneId)?.getThinkingLevels() ?? missingPane(paneId);
}
export function rpcChatSetModel(paneId, provider, modelId) {
    return (chats.get(paneId)?.setModel(provider, modelId) ?? missingPane(paneId));
}
export function rpcChatSetThinking(paneId, level) {
    return chats.get(paneId)?.setThinking(level) ?? missingPane(paneId);
}
export function rpcChatReset(paneId) {
    return chats.get(paneId)?.resetChat() ?? missingPane(paneId);
}
export function rpcChatCompact(paneId) {
    return chats.get(paneId)?.compact() ?? missingPane(paneId);
}
export function rpcChatInterrupt(paneId) {
    return chats.get(paneId)?.interrupt() ?? missingPane(paneId);
}
export function closePiSubagentViewer(paneId) {
    return chats.get(paneId)?.closeSubagentViewer() ?? false;
}
export function rpcChatSetName(paneId, name) {
    return chats.get(paneId)?.setName(name) ?? missingPane(paneId);
}
export function destroyRpcChat(paneId) {
    const chat = chats.get(paneId);
    if (!chat) {
        lastFleetSnapshots.delete(paneId);
        setPiRpcStatus(paneId, null);
        setPiRpcControls(paneId, null);
        return;
    }
    chats.delete(paneId);
    lastFleetSnapshots.delete(paneId);
    statuses.delete(paneId);
    controls.delete(paneId);
    chat.destroy();
}
export function getPiRpcStatus(paneId) {
    const status = statuses.get(paneId);
    return status ? cloneStatus(status) : null;
}
export function getPiRpcControls(paneId) {
    const state = controls.get(paneId);
    return state ? cloneControls(state) : null;
}
export function subscribePiRpcStatus(listener) {
    statusListeners.add(listener);
    return () => statusListeners.delete(listener);
}
