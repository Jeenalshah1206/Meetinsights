const OFFSCREEN_DOCUMENT = "offscreen.html";
const BACKEND_BASE = "http://127.0.0.1:8000";
const WS_BASE = "ws://127.0.0.1:8000";

let creatingOffscreenDocument = null;
let meetingWs = null;
let meetingWsReconnectTimer = null;
let meetingWsShouldReconnect = false;
let meetingWsAttempts = 0;
let stateUpdateQueue = Promise.resolve();

function defaultState() {
    return {
        active: false,
        sessionId: null,
        meetingId: null,
        startTime: null,
        micEnabled: false,
        tabEnabled: false,
        wsStatus: "disconnected",
        meetingWsStatus: "disconnected",
        tabWsStatus: "disconnected",
        micWsStatus: "disconnected",
        tabAudioStatus: "No Audio",
        micAudioStatus: "No Audio",
        tabLevel: 0,
        micLevel: 0,
        tabRms: 0,
        micRms: 0,
        tabSeq: 0,
        micSeq: 0,
        tabChunks: 0,
        micChunks: 0,
        tabBytes: 0,
        micBytes: 0,
        tabDropped: 0,
        micDropped: 0,
        tabSampleRate: null,
        micSampleRate: null,
        tabReconnectAttempts: 0,
        micReconnectAttempts: 0,
        transcriptionStatus: "waiting",
        transcriptSegments: [],
        lastError: null,
        micError: null
    };
}

async function getSessionState() {
    const data = await chrome.storage.session.get(["recordingState"]);
    return { ...defaultState(), ...(data.recordingState || {}) };
}

function updateSessionState(patch) {
    const run = async () => {
        const current = await getSessionState();
        const next = { ...current, ...patch };
        await chrome.storage.session.set({ recordingState: next });
        chrome.runtime.sendMessage({ type: "RECORDING_STATE_UPDATED", state: next }).catch(() => {});
        return next;
    };
    stateUpdateQueue = stateUpdateQueue.then(run, run);
    return stateUpdateQueue;
}

function connectMeetingWebSocket(meetingId) {
    if (!meetingId) return;
    if (meetingWs && (meetingWs.readyState === WebSocket.OPEN || meetingWs.readyState === WebSocket.CONNECTING)) {
        return;
    }
    meetingWsShouldReconnect = true;
    const url = WS_BASE + "/ws/meetings/" + encodeURIComponent(meetingId);
    meetingWs = new WebSocket(url);
    meetingWs.onopen = async () => {
        meetingWsAttempts = 0;
        await updateSessionState({ wsStatus: "connected", meetingWsStatus: "connected" });
    };
    meetingWs.onmessage = async (event) => {
        try {
            const payload = JSON.parse(event.data);
            if (payload.type === "transcript.final" || payload.type === "transcript.partial" || payload.type === "transcript_segment") {
                const seg = payload.segment;
                if (!seg || !seg.text) return;
                const state = await getSessionState();
                const segId = seg.segment_id || seg.id || String(Date.now());
                const list = [...(state.transcriptSegments || [])];
                const idx = list.findIndex((s) => (s.segment_id || s.id) === segId);
                if (idx >= 0) {
                    list[idx] = seg;
                } else {
                    list.push(seg);
                }
                await updateSessionState({
                    transcriptionStatus: "generated",
                    transcriptSegments: list.slice(-60)
                });
            } else if (payload.type === "transcription.status") {
                await updateSessionState({ transcriptionStatus: payload.status || "processing" });
            } else if (payload.type === "error") {
                await updateSessionState({
                    transcriptionStatus: "error",
                    lastError: payload.message || payload.detail || "Transcription error from backend."
                });
            }
        } catch {}
    };
    meetingWs.onclose = async () => {
        meetingWs = null;
        if (meetingWsShouldReconnect && meetingWsAttempts < 10) {
            meetingWsAttempts += 1;
            await updateSessionState({ wsStatus: "reconnecting", meetingWsStatus: "reconnecting" });
            const delay = Math.min(1000 * 2 ** (meetingWsAttempts - 1), 15000);
            meetingWsReconnectTimer = setTimeout(() => connectMeetingWebSocket(meetingId), delay);
        } else {
            await updateSessionState({ wsStatus: "disconnected", meetingWsStatus: "disconnected" });
        }
    };
    meetingWs.onerror = async () => {
        await updateSessionState({ meetingWsStatus: "error" });
    };
}

function disconnectMeetingWebSocket() {
    meetingWsShouldReconnect = false;
    if (meetingWsReconnectTimer) {
        clearTimeout(meetingWsReconnectTimer);
        meetingWsReconnectTimer = null;
    }
    if (meetingWs) {
        try { meetingWs.close(1000, "Recording stopped"); } catch {}
        meetingWs = null;
    }
}

async function setupOffscreenDocument() {
    const contexts = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT)]
    });
    if (contexts.length > 0) return;
    if (!creatingOffscreenDocument) {
        creatingOffscreenDocument = chrome.offscreen.createDocument({
            url: OFFSCREEN_DOCUMENT,
            reasons: ["USER_MEDIA", "AUDIO_PLAYBACK"],
            justification: "Capture user-authorized Google Meet tab audio and local microphone audio, keep tab audio audible, and stream both to the local MeetInsight backend."
        });
    }
    try {
        await creatingOffscreenDocument;
    } finally {
        creatingOffscreenDocument = null;
    }
}

async function isMeetingActive(tabId) {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.url || !tab.url.startsWith("https://meet.google.com/")) {
        return false;
    }
    const result = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
            const elements = Array.from(document.querySelectorAll('button, [role="button"]'));
            return elements.some((element) => {
                const label = (
                    (element.getAttribute("aria-label") || "") + " " +
                    (element.getAttribute("data-tooltip") || "") + " " +
                    (element.innerText || "")
                ).toLowerCase();
                return /leave call|leave meeting|hang up/.test(label);
            });
        }
    });
    return result[0] && result[0].result === true;
}

async function fetchExtensionToken() {
    const res = await fetch(BACKEND_BASE + "/extension/token", {
        method: "POST",
        credentials: "include"
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    return data.token || null;
}

async function startBackendSession(extensionToken, meetingId, meetUrl, outputLanguage) {
    return fetch(BACKEND_BASE + "/recording/start", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": "Bearer " + extensionToken
        },
        body: JSON.stringify({
            meeting_id: meetingId,
            meet_url: meetUrl,
            output_language: outputLanguage || "original"
        })
    });
}

async function handleStartRequest(request) {
    if (request.consentConfirmed !== true) {
        throw new Error("Participant consent must be confirmed before recording can start.");
    }
    const includeMic = request.includeMic !== false;
    const active = await isMeetingActive(request.tabId);
    if (!active) {
        throw new Error("Meeting not detected. Please join Google Meet.");
    }
    const tab = await chrome.tabs.get(request.tabId);
    const meetUrl = request.meetUrl || tab.url || "";
    const codeMatch = meetUrl.match(/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i);
    const meetingId = request.meetingId || (codeMatch ? codeMatch[1] : "ad-hoc-meeting");
    let stored = await chrome.storage.local.get(["extensionToken"]);
    let extensionToken = stored.extensionToken || null;
    if (!extensionToken) {
        extensionToken = await fetchExtensionToken();
        if (extensionToken) {
            await chrome.storage.local.set({ extensionToken });
        }
    }
    if (!extensionToken) {
        throw new Error("Not authenticated with MeetInsight AI. Please sign in at http://127.0.0.1:5173/login first.");
    }
    let startRes = await startBackendSession(extensionToken, meetingId, meetUrl, request.outputLanguage);
    if (startRes.status === 401) {
        await chrome.storage.local.remove(["extensionToken"]);
        extensionToken = await fetchExtensionToken();
        if (!extensionToken) {
            throw new Error("Session expired. Please sign in again at http://127.0.0.1:5173/login.");
        }
        await chrome.storage.local.set({ extensionToken });
        startRes = await startBackendSession(extensionToken, meetingId, meetUrl, request.outputLanguage);
    }
    if (!startRes.ok) {
        const errData = await startRes.json().catch(() => ({}));
        throw new Error(errData.detail || "Failed to start recording session on FastAPI.");
    }
    const sessionData = await startRes.json();
    await chrome.storage.local.set({
        activeSessionId: sessionData.session_id,
        activeMeetTabId: request.tabId,
        micEnabled: includeMic
    });
    await updateSessionState({
        ...defaultState(),
        active: true,
        sessionId: sessionData.session_id,
        meetingId,
        startTime: Date.now(),
        micEnabled: includeMic,
        tabEnabled: true,
        wsStatus: "connecting",
        meetingWsStatus: "connecting",
        tabWsStatus: "connecting",
        micWsStatus: includeMic ? "connecting" : "disabled",
        transcriptionStatus: "waiting",
        transcriptSegments: [],
        lastError: null,
        micError: null
    });
    connectMeetingWebSocket(meetingId);
    await setupOffscreenDocument();
    const response = await chrome.runtime.sendMessage({
        type: "START_CAPTURE",
        streamId: request.streamId,
        sessionId: sessionData.session_id,
        token: extensionToken,
        includeMic,
        wsBaseUrl: WS_BASE
    }).catch((err) => ({ success: false, message: err.message }));
    if (!response || !response.success) {
        const errMsg = (response && response.message) || "Audio recorder did not respond.";
        await stopActiveRecordingSession();
        await updateSessionState({
            transcriptionStatus: "error",
            lastError: errMsg,
            micError: includeMic && /microphone/i.test(errMsg) ? errMsg : null,
            micEnabled: false
        });
        return { success: false, message: errMsg };
    }
    await updateSessionState({
        micEnabled: Boolean(response.micStarted),
        tabSampleRate: response.tabSampleRate || null,
        micSampleRate: response.micSampleRate || null
    });
    if (chrome.sidePanel && chrome.sidePanel.open && tab && tab.windowId) {
        chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    }
    return response;
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.type === "START_CAPTURE_REQUEST") {
        handleStartRequest(request)
            .then((result) => sendResponse(result))
            .catch(async (error) => {
                await updateSessionState({ lastError: error.message }).catch(() => {});
                sendResponse({ success: false, message: error.message });
            });
        return true;
    }
    if (request.type === "GET_RECORDING_STATE") {
        getSessionState()
            .then((state) => sendResponse({ success: true, state }))
            .catch((err) => sendResponse({ success: false, message: err.message }));
        return true;
    }
    if (request.type === "AUDIO_STATUS_UPDATE") {
        updateSessionState(request.patch || {})
            .then(() => sendResponse({ success: true }))
            .catch(() => sendResponse({ success: false }));
        return true;
    }
    if (request.type === "CAPTURE_ENDED") {
        stopActiveRecordingSession()
            .then(() => sendResponse({ success: true }))
            .catch((error) => sendResponse({ success: false, message: error.message }));
        return true;
    }
    if (request.type === "STOP_CAPTURE_REQUEST") {
        stopActiveRecordingSession()
            .then(() => sendResponse({ success: true }))
            .catch((error) => sendResponse({ success: false, message: error.message }));
        return true;
    }
    if (request.type === "OPEN_MIC_PERMISSION") {
        chrome.tabs.create({ url: chrome.runtime.getURL("mic_permission.html") })
            .then(() => sendResponse({ success: true }))
            .catch((error) => sendResponse({ success: false, message: error.message }));
        return true;
    }
    if (request.type === "SET_EXTENSION_TOKEN") {
        chrome.storage.local.set({ extensionToken: request.token }, () => {
            sendResponse({ success: true });
        });
        return true;
    }
});

async function stopActiveRecordingSession() {
    const stored = await chrome.storage.local.get(["extensionToken", "activeSessionId"]);
    disconnectMeetingWebSocket();
    await chrome.runtime.sendMessage({ type: "STOP_CAPTURE" }).catch(() => {});
    await chrome.offscreen.closeDocument().catch(() => {});
    if (stored.extensionToken && stored.activeSessionId) {
        await fetch(BACKEND_BASE + "/recording/stop", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + stored.extensionToken
            },
            body: JSON.stringify({ session_id: stored.activeSessionId })
        }).catch(() => {});
    }
    await chrome.storage.local.remove(["activeSessionId", "activeMeetTabId"]);
    const current = await getSessionState();
    await updateSessionState({
        active: false,
        sessionId: null,
        startTime: null,
        tabEnabled: false,
        wsStatus: "disconnected",
        meetingWsStatus: "disconnected",
        tabWsStatus: "disconnected",
        micWsStatus: current.micEnabled ? "disconnected" : "disabled",
        tabLevel: 0,
        micLevel: 0,
        tabRms: 0,
        micRms: 0,
        transcriptionStatus: current.transcriptionStatus === "error" ? "error" : "stopped"
    });
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
    const stored = await chrome.storage.local.get(["activeMeetTabId"]);
    if (stored.activeMeetTabId && tabId === stored.activeMeetTabId) {
        await stopActiveRecordingSession();
    }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
    if (!changeInfo.url) return;
    const stored = await chrome.storage.local.get(["activeMeetTabId"]);
    if (stored.activeMeetTabId && tabId === stored.activeMeetTabId && !changeInfo.url.startsWith("https://meet.google.com/")) {
        await stopActiveRecordingSession();
    }
});
