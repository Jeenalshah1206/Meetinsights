async function getMicPermissionState() {
    try {
        if (navigator.permissions && navigator.permissions.query) {
            const result = await navigator.permissions.query({ name: "microphone" });
            if (result && result.state) {
                return result.state;
            }
        }
    } catch {}
    const stored = await chrome.storage.local.get(["micPermissionGranted"]);
    return stored.micPermissionGranted ? "granted" : "prompt";
}

async function openMicPermissionPage() {
    await chrome.tabs.create({ url: chrome.runtime.getURL("mic_permission.html") });
}

async function ensureMicPermissionOrOpenPage() {
    const state = await getMicPermissionState();
    if (state === "granted") {
        await chrome.storage.local.set({ micPermissionGranted: true });
        return true;
    }
    await openMicPermissionPage();
    return false;
}

window.MeetInsightMicPermission = {
    getMicPermissionState,
    openMicPermissionPage,
    ensureMicPermissionOrOpenPage
};
