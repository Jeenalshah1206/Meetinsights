const grantBtn = document.getElementById("grantBtn");
const statusEl = document.getElementById("status");
let requesting = false;

function showStatus(text, color) {
    statusEl.textContent = text;
    statusEl.style.color = color;
}

async function markGranted() {
    await chrome.storage.local.set({ micPermissionGranted: true });
    chrome.runtime.sendMessage({ type: "MIC_PERMISSION_GRANTED" }).catch(() => {});
    showStatus("Microphone permission granted. Returning to MeetInsight AI — click Start Recording again.", "#15803d");
    grantBtn.disabled = true;
    setTimeout(() => window.close(), 900);
}

async function requestPermission() {
    if (requesting) return;
    requesting = true;
    grantBtn.disabled = true;
    showStatus("Requesting microphone permission...", "#475569");
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
                channelCount: 1
            },
            video: false
        });
        stream.getTracks().forEach((track) => track.stop());
        await markGranted();
    } catch (err) {
        await chrome.storage.local.set({ micPermissionGranted: false });
        grantBtn.disabled = false;
        if (err.name === "NotFoundError" || err.name === "OverconstrainedError") {
            showStatus("No microphone was found. Connect a microphone, then click Allow Microphone Access again.", "#dc2626");
        } else if (err.name === "NotReadableError") {
            showStatus("Microphone is busy or blocked by another app. Close other apps using it, then try again.", "#dc2626");
        } else {
            showStatus("Permission denied (" + err.name + "). Click the tune/lock icon in the address bar, set Microphone to Allow for this extension page, then click Allow Microphone Access again.", "#dc2626");
        }
    } finally {
        requesting = false;
    }
}

grantBtn.addEventListener("click", requestPermission);

(async () => {
    try {
        if (navigator.permissions && navigator.permissions.query) {
            const result = await navigator.permissions.query({ name: "microphone" });
            if (result.state === "granted") {
                await markGranted();
                return;
            }
            if (result.state === "denied") {
                showStatus("Microphone is blocked for MeetInsight AI. Click the tune/lock icon in the address bar, set Microphone to Allow, then click Allow Microphone Access.", "#dc2626");
                return;
            }
        }
    } catch {}
    requestPermission();
})();
