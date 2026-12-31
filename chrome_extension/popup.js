const meetingStatus = document.getElementById("meetingStatus");
const meetingDetails = document.getElementById("meetingDetails");
const consentCheck = document.getElementById("consentCheck");
const micConsentCheck = document.getElementById("micConsentCheck");
const micStatus = document.getElementById("micStatus");
const allowMicBtn = document.getElementById("allowMicBtn");
const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const sidePanelBtn = document.getElementById("sidePanelBtn");
const liveSummaryCard = document.getElementById("liveSummaryCard");
const popupTimer = document.getElementById("popupTimer");
const popupTxStatus = document.getElementById("popupTxStatus");
const tabMeter = document.getElementById("tabMeter");
const micMeter = document.getElementById("micMeter");
const tabMeterState = document.getElementById("tabMeterState");
const micMeterState = document.getElementById("micMeterState");
const popupCounters = document.getElementById("popupCounters");
const errorBanner = document.getElementById("errorBanner");
const message = document.getElementById("message");
const micPermission = window.MeetInsightMicPermission;

let popupTimerInterval = null;
let meetingDetected = false;
let activeTabId = null;
let recording = false;
let micPermissionState = "prompt";
let startTime = null;

function showMeetingStatus(detected, title, details) {
    meetingDetected = detected;
    meetingStatus.textContent = title;
    meetingDetails.textContent = details;
    meetingStatus.className = detected ? "status success" : "status error";
    updateStartButton();
}

function updateStartButton() {
    if (recording) {
        startBtn.disabled = true;
        stopBtn.disabled = false;
        return;
    }
    stopBtn.disabled = true;
    startBtn.disabled = !meetingDetected || !consentCheck.checked;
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

async function refreshMicStatus() {
    micPermissionState = await micPermission.getMicPermissionState();
    if (!micConsentCheck.checked) {
        micStatus.textContent = "Microphone: Off (remote tab audio only)";
        micStatus.className = "info";
        allowMicBtn.style.display = "none";
        return;
    }
    if (micPermissionState === "granted") {
        micStatus.textContent = "Microphone: On, permission granted (will stream separately)";
        micStatus.className = "info success";
        allowMicBtn.style.display = "none";
    } else if (micPermissionState === "denied") {
        micStatus.textContent = "Microphone: On, but permission is blocked. Allow access or uncheck the microphone to record tab audio only.";
        micStatus.className = "info error";
        allowMicBtn.style.display = "block";
    } else {
        micStatus.textContent = "Microphone: On, permission not granted yet. Allow access before starting.";
        micStatus.className = "info";
        allowMicBtn.style.display = "block";
    }
}

async function checkMeeting() {
    meetingDetected = false;
    activeTabId = null;
    meetingStatus.textContent = "Checking meeting...";
    meetingDetails.textContent = "Please wait...";
    startBtn.disabled = true;
    try {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        const tab = tabs[0];
        if (!tab || !tab.id || !tab.url) {
            showMeetingStatus(false, "Meeting not detected", "No active browser tab found.");
            return;
        }
        activeTabId = tab.id;
        if (!tab.url.startsWith("https://meet.google.com/")) {
            showMeetingStatus(false, "Meeting not detected", "Please open Google Meet and join a meeting.");
            return;
        }
        const result = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => {
                const elements = Array.from(document.querySelectorAll('button, [role="button"], [aria-label], [data-tooltip]'));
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
        const detected = Boolean(result && result[0] && result[0].result === true);
        if (detected) {
            showMeetingStatus(true, "Meeting detected", "An active Google Meet call appears to be running.");
        } else {
            showMeetingStatus(false, "Meeting not detected", "Google Meet is open, but an active call was not confirmed.");
        }
    } catch (error) {
        showMeetingStatus(false, "Detection failed", error.message);
    }
}

consentCheck.addEventListener("change", updateStartButton);

micConsentCheck.addEventListener("change", async () => {
    await chrome.storage.local.set({ micEnabled: micConsentCheck.checked, micPreferenceV2: micConsentCheck.checked });
    await refreshMicStatus();
});

allowMicBtn.addEventListener("click", async () => {
    await micPermission.openMicPermissionPage();
    message.textContent = "Allow microphone access in the opened tab, then reopen MeetInsight AI and click Start Recording.";
});

chrome.storage.local.get(["micPreferenceV2"], async (data) => {
    micConsentCheck.checked = data.micPreferenceV2 !== false;
    await refreshMicStatus();
});

chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.micPermissionGranted || changes.micPreferenceV2) {
        if (changes.micPreferenceV2) {
            micConsentCheck.checked = changes.micPreferenceV2.newValue !== false;
        }
        refreshMicStatus();
    }
});

startBtn.addEventListener("click", async () => {
    if (!meetingDetected || !activeTabId) return;
    if (!consentCheck.checked) {
        showError("Confirm participant consent before starting recording.");
        return;
    }
    const includeMic = micConsentCheck.checked;
    try {
        startBtn.disabled = true;
        showError(null);
        if (includeMic) {
            const granted = await micPermission.ensureMicPermissionOrOpenPage();
            await refreshMicStatus();
            if (!granted) {
                message.textContent = "Microphone permission needed. Allow access in the opened tab, then click Start Recording again. To record tab audio only, uncheck \"Include my microphone\".";
                showError("Recording not started: microphone is on but permission is not granted.");
                updateStartButton();
                return;
            }
        }
        message.textContent = "Starting recording...";
        let streamId;
        try {
            streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: activeTabId });
        } catch (captureErr) {
            if (captureErr.message && captureErr.message.includes("active stream")) {
                await chrome.runtime.sendMessage({ type: "STOP_CAPTURE_REQUEST" }).catch(() => {});
                await new Promise((resolve) => setTimeout(resolve, 300));
                streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: activeTabId });
            } else {
                throw captureErr;
            }
        }
        const response = await chrome.runtime.sendMessage({
            type: "START_CAPTURE_REQUEST",
            streamId,
            tabId: activeTabId,
            includeMic,
            consentConfirmed: true
        });
        if (!response || !response.success) {
            throw new Error((response && response.message) || "Recording could not start.");
        }
        recording = true;
        message.textContent = includeMic
            ? "Recording started: meeting audio + microphone streaming separately."
            : "Recording started: meeting tab audio only (microphone off).";
        updateStartButton();
    } catch (error) {
        message.textContent = error.message;
        showError(error.message);
        updateStartButton();
    }
});

stopBtn.addEventListener("click", async () => {
    try {
        stopBtn.disabled = true;
        message.textContent = "Stopping recording...";
        const response = await chrome.runtime.sendMessage({ type: "STOP_CAPTURE_REQUEST" });
        if (!response || !response.success) {
            throw new Error((response && response.message) || "Unable to stop recording.");
        }
        recording = false;
        message.textContent = "Recording stopped successfully!";
        updateStartButton();
    } catch (error) {
        message.textContent = error.message;
        showError(error.message);
        stopBtn.disabled = false;
    }
});

function meterPercent(level) {
    return Math.min(100, Math.round((level || 0) * 100)) + "%";
}

function applyPersistentState(state) {
    if (!state) return;
    recording = Boolean(state.active);
    startTime = state.startTime || null;
    updateStartButton();
    showError(state.micError || (recording ? state.lastError : null));
    if (popupTimerInterval) {
        clearInterval(popupTimerInterval);
        popupTimerInterval = null;
    }
    if (recording) {
        liveSummaryCard.style.display = "block";
        const updateTimer = () => {
            const sec = Math.max(0, Math.floor((Date.now() - (startTime || Date.now())) / 1000));
            popupTimer.textContent = String(Math.floor(sec / 60)).padStart(2, "0") + ":" + String(sec % 60).padStart(2, "0");
        };
        updateTimer();
        popupTimerInterval = setInterval(updateTimer, 1000);
        popupTxStatus.textContent =
            state.tabWsStatus === "reconnecting" || state.micWsStatus === "reconnecting"
                ? "Audio connection reconnecting..."
                : state.transcriptionStatus === "generated"
                    ? "Live transcript active (" + (state.transcriptSegments || []).length + " segments)"
                    : state.transcriptionStatus === "error"
                        ? "Transcription error"
                        : "Listening for speech...";
        tabMeter.style.width = meterPercent(state.tabLevel);
        micMeter.style.width = meterPercent(state.micLevel);
        tabMeterState.textContent = state.tabAudioStatus || "No Audio";
        micMeterState.textContent = state.micEnabled ? (state.micAudioStatus || "No Audio") : "Off";
        popupCounters.textContent =
            "Tab: " + (state.tabChunks || 0) + " chunks, WS " + (state.tabWsStatus || "disconnected") +
            (state.tabSampleRate ? ", captured " + state.tabSampleRate + "Hz to 16000Hz" : "") +
            (state.tabDropped ? ", dropped " + state.tabDropped : "") +
            " | Mic: " + (state.micChunks || 0) + " chunks, WS " + (state.micWsStatus || "disconnected") +
            (state.micSampleRate ? ", captured " + state.micSampleRate + "Hz to 16000Hz" : "") +
            (state.micDropped ? ", dropped " + state.micDropped : "");
        if (!state.lastError) {
            message.textContent = "Recording is active. You can close this popup.";
        }
    } else {
        liveSummaryCard.style.display = "none";
        if (state.lastError) {
            showError(state.lastError);
        }
    }
}

sidePanelBtn.addEventListener("click", async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (tab && chrome.sidePanel && chrome.sidePanel.open) {
        await chrome.sidePanel.open({ windowId: tab.windowId });
    }
});

chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "RECORDING_STATE_UPDATED") {
        applyPersistentState(msg.state);
    }
    if (msg.type === "MIC_PERMISSION_GRANTED") {
        refreshMicStatus();
    }
});

chrome.runtime.sendMessage({ type: "GET_RECORDING_STATE" }, (res) => {
    if (res && res.success) applyPersistentState(res.state);
});

refreshMicStatus();
checkMeeting();
