const recBadge = document.getElementById("recBadge");
const timerEl = document.getElementById("timerEl");
const micEl = document.getElementById("micEl");
const tabEl = document.getElementById("tabEl");
const wsEl = document.getElementById("wsEl");
const tabWsEl = document.getElementById("tabWsEl");
const micWsEl = document.getElementById("micWsEl");
const ratesEl = document.getElementById("ratesEl");
const txEl = document.getElementById("txEl");
const spConsentCheck = document.getElementById("spConsentCheck");
const spMicCheck = document.getElementById("spMicCheck");
const micStatus = document.getElementById("micStatus");
const allowMicBtn = document.getElementById("allowMicBtn");
const outputLangSelect = document.getElementById("outputLangSelect");
const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const transcriptBox = document.getElementById("transcriptBox");
const errorBanner = document.getElementById("errorBanner");
const tabMeter = document.getElementById("tabMeter");
const micMeter = document.getElementById("micMeter");
const tabChunksEl = document.getElementById("tabChunksEl");
const micChunksEl = document.getElementById("micChunksEl");
const micPermission = window.MeetInsightMicPermission;

let timerInterval = null;
let recordingActive = false;

function formatElapsed(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = String(Math.floor(totalSec / 60)).padStart(2, "0");
    const s = String(totalSec % 60).padStart(2, "0");
    return m + ":" + s;
}

function escapeHtml(value) {
    return String(value == null ? "" : value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function txLabel(state) {
    if (state.tabWsStatus === "reconnecting" || state.micWsStatus === "reconnecting") {
        return "Audio connection reconnecting...";
    }
    if (state.meetingWsStatus === "reconnecting") return "Transcript connection reconnecting...";
    if (state.transcriptionStatus === "generated") return "Transcript generated";
    if (state.transcriptionStatus === "processing") return "Audio received — transcription processing...";
    if (state.transcriptionStatus === "error") return "Transcription error";
    if (state.transcriptionStatus === "stopped") return "Recording stopped";
    if (state.active) return "Listening for speech...";
    return "Waiting for audio";
}

function showError(text) {
    if (!text) {
        errorBanner.style.display = "none";
        errorBanner.textContent = "";
        return;
    }
    errorBanner.style.display = "block";
    errorBanner.textContent = text;
}

function meterPercent(level) {
    return Math.min(100, Math.round((level || 0) * 100)) + "%";
}

async function refreshMicStatus() {
    const state = await micPermission.getMicPermissionState();
    if (!spMicCheck.checked) {
        micStatus.textContent = "Microphone: Off (remote tab audio only)";
        allowMicBtn.style.display = "none";
        return;
    }
    if (state === "granted") {
        micStatus.textContent = "Microphone: On, permission granted (will stream separately)";
        allowMicBtn.style.display = "none";
    } else if (state === "denied") {
        micStatus.textContent = "Microphone: On, but permission is blocked. Allow access or uncheck the microphone to record tab audio only.";
        allowMicBtn.style.display = "block";
    } else {
        micStatus.textContent = "Microphone: On, permission not granted yet. Allow access before starting.";
        allowMicBtn.style.display = "block";
    }
}

function updateStartButton() {
    startBtn.disabled = recordingActive || !spConsentCheck.checked;
    stopBtn.disabled = !recordingActive;
}

function renderState(state) {
    if (!state) return;
    recordingActive = Boolean(state.active);
    recBadge.textContent = state.active ? "ACTIVE" : "IDLE";
    recBadge.className = "badge " + (state.active ? "active" : "idle");
    micEl.textContent = !state.active
        ? (spMicCheck.checked ? "Ready" : "Off")
        : state.micEnabled
            ? (state.micAudioStatus || "No Audio")
            : "Off";
    tabEl.textContent = !state.active ? "Inactive" : (state.tabAudioStatus || "No Audio");
    wsEl.textContent = state.meetingWsStatus || state.wsStatus || "disconnected";
    tabWsEl.textContent = state.tabWsStatus || "disconnected";
    micWsEl.textContent = state.micWsStatus || "disconnected";
    ratesEl.textContent =
        "tab " + (state.tabSampleRate ? state.tabSampleRate + "Hz" : "-") +
        " / mic " + (state.micSampleRate ? state.micSampleRate + "Hz" : "-") +
        " to 16000Hz";
    txEl.textContent = txLabel(state);
    tabMeter.style.width = meterPercent(state.tabLevel);
    micMeter.style.width = meterPercent(state.micLevel);
    tabChunksEl.textContent = (state.tabChunks || 0) + " chunks" + (state.tabDropped ? ", " + state.tabDropped + " dropped" : "");
    micChunksEl.textContent = (state.micChunks || 0) + " chunks" + (state.micDropped ? ", " + state.micDropped + " dropped" : "");
    showError(state.micError || state.lastError || null);
    updateStartButton();
    if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
    }
    if (state.active && state.startTime) {
        timerEl.textContent = formatElapsed(Date.now() - state.startTime);
        timerInterval = setInterval(() => {
            timerEl.textContent = formatElapsed(Date.now() - state.startTime);
        }, 1000);
    } else {
        timerEl.textContent = "00:00";
    }
    const segments = state.transcriptSegments || [];
    if (segments.length === 0) {
        transcriptBox.innerHTML = "<p style=\"color:#64748b;\">" + escapeHtml(txLabel(state)) + "</p>";
    } else {
        transcriptBox.innerHTML = segments.map((seg) => {
            const spk = seg.participant_name || seg.speaker_id || seg.speaker || "Speaker";
            const ts = seg.timestamp || "";
            const lang = seg.language ? " • " + seg.language : "";
            const orig = seg.original_text || seg.text || "";
            const trans = seg.translated_text
                ? "<div style=\"color:#1d4ed8; margin-top:2px;\">→ " + escapeHtml(seg.translated_text) + "</div>"
                : "";
            return "<div class=\"seg\"><div class=\"seg-meta\">[" + escapeHtml(ts) + "] " +
                escapeHtml(spk) + escapeHtml(lang) + "</div><div>" + escapeHtml(orig) + "</div>" + trans + "</div>";
        }).join("");
        transcriptBox.scrollTop = transcriptBox.scrollHeight;
    }
}

spConsentCheck.addEventListener("change", updateStartButton);

spMicCheck.addEventListener("change", async () => {
    await chrome.storage.local.set({ micEnabled: spMicCheck.checked, micPreferenceV2: spMicCheck.checked });
    await refreshMicStatus();
});

allowMicBtn.addEventListener("click", async () => {
    await micPermission.openMicPermissionPage();
    micStatus.textContent = "Allow microphone access in the opened tab, then click Start Recording here.";
});

chrome.storage.local.get(["micPreferenceV2"], async (data) => {
    spMicCheck.checked = data.micPreferenceV2 !== false;
    await refreshMicStatus();
});

chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.micPreferenceV2) {
        spMicCheck.checked = changes.micPreferenceV2.newValue !== false;
    }
    if (changes.micPermissionGranted || changes.micPreferenceV2) {
        refreshMicStatus();
    }
});

startBtn.addEventListener("click", async () => {
    if (!spConsentCheck.checked) {
        showError("Confirm participant consent before starting recording.");
        txEl.textContent = "Please confirm participant consent first.";
        return;
    }
    const includeMic = spMicCheck.checked;
    startBtn.disabled = true;
    showError(null);
    txEl.textContent = "Starting recording...";
    try {
        if (includeMic) {
            const granted = await micPermission.ensureMicPermissionOrOpenPage();
            await refreshMicStatus();
            if (!granted) {
                throw new Error("Recording not started: microphone is on but permission is not granted. Allow access in the opened tab, then click Start Recording again. To record tab audio only, uncheck \"Include my microphone\".");
            }
        }
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const tab = tabs[0];
        if (!tab || !tab.id || !tab.url || !tab.url.startsWith("https://meet.google.com/")) {
            throw new Error("Switch to an active Google Meet tab to start.");
        }
        let streamId;
        try {
            streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
        } catch (captureErr) {
            if (captureErr.message && captureErr.message.includes("active stream")) {
                await chrome.runtime.sendMessage({ type: "STOP_CAPTURE_REQUEST" }).catch(() => {});
                await new Promise((resolve) => setTimeout(resolve, 300));
                streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
            } else {
                throw new Error("Tab capture was refused (" + captureErr.message + "). Click the MeetInsight AI extension icon on the Google Meet tab first, then start from the popup or this panel.");
            }
        }
        await chrome.storage.local.set({ micEnabled: includeMic, micPreferenceV2: includeMic });
        const res = await chrome.runtime.sendMessage({
            type: "START_CAPTURE_REQUEST",
            streamId,
            tabId: tab.id,
            includeMic,
            consentConfirmed: true,
            outputLanguage: outputLangSelect ? outputLangSelect.value : "original"
        });
        if (!res || !res.success) {
            throw new Error((res && res.message) || "Failed to start recording.");
        }
        txEl.textContent = includeMic
            ? "Recording: meeting audio + microphone streaming separately."
            : "Recording: meeting tab audio only (microphone off).";
    } catch (err) {
        txEl.textContent = "Error: " + err.message;
        showError(err.message);
        updateStartButton();
    }
});

stopBtn.addEventListener("click", async () => {
    stopBtn.disabled = true;
    txEl.textContent = "Stopping recording...";
    const res = await chrome.runtime.sendMessage({ type: "STOP_CAPTURE_REQUEST" }).catch((err) => ({ success: false, message: err.message }));
    if (!res || !res.success) {
        showError((res && res.message) || "Unable to stop recording.");
        stopBtn.disabled = false;
    }
});

chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "RECORDING_STATE_UPDATED") {
        renderState(msg.state);
    }
    if (msg.type === "MIC_PERMISSION_GRANTED") {
        refreshMicStatus();
    }
});

chrome.runtime.sendMessage({ type: "GET_RECORDING_STATE" }, (res) => {
    if (res && res.success) renderState(res.state);
});

refreshMicStatus();
updateStartButton();
