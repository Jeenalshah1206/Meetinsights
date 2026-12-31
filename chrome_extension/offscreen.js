const pcm = window.MeetInsightPcm;
const FATAL_CLOSE_CODES = [4001, 4002, 4003];
const MAX_BUFFERED_BYTES = 1000000;
const STATUS_INTERVAL_MS = 500;

let captureSession = null;

function makeSourceState(name) {
    return {
        name,
        stream: null,
        context: null,
        sourceNode: null,
        workletNode: null,
        muteGain: null,
        ws: null,
        resampler: null,
        chunker: null,
        sampleRate: null,
        seq: 0,
        chunksSent: 0,
        bytesSent: 0,
        droppedChunks: 0,
        level: 0,
        rms: 0,
        lastAudioAt: 0,
        wsStatus: "disconnected",
        audioStatus: "No Audio",
        reconnectAttempts: 0,
        reconnectTimer: null,
        fatalError: null,
        ended: false
    };
}

function sendStatus(patch) {
    chrome.runtime.sendMessage({ type: "AUDIO_STATUS_UPDATE", patch }).catch(() => {});
}

function sourcePatch(source) {
    const prefix = source.name;
    const patch = {};
    patch[prefix + "WsStatus"] = source.wsStatus;
    patch[prefix + "AudioStatus"] = source.audioStatus;
    patch[prefix + "Level"] = Math.round(source.level * 1000) / 1000;
    patch[prefix + "Rms"] = Math.round(source.rms * 1000) / 1000;
    patch[prefix + "Seq"] = source.seq;
    patch[prefix + "Chunks"] = source.chunksSent;
    patch[prefix + "Bytes"] = source.bytesSent;
    patch[prefix + "Dropped"] = source.droppedChunks;
    patch[prefix + "SampleRate"] = source.sampleRate;
    patch[prefix + "ReconnectAttempts"] = source.reconnectAttempts;
    return patch;
}

function publishSourceStatus(source) {
    sendStatus(sourcePatch(source));
}

function publishAllStatus() {
    if (!captureSession) return;
    const patch = {
        ...sourcePatch(captureSession.tab),
        ...sourcePatch(captureSession.mic),
        micEnabled: !captureSession.stopping && captureSession.includeMic && !captureSession.mic.ended,
        tabEnabled: !captureSession.stopping
    };
    sendStatus(patch);
}

function wsUrlFor(session, sourceName) {
    return session.wsBaseUrl + "/ws/extension/audio/" + encodeURIComponent(session.sessionId) +
        "?token=" + encodeURIComponent(session.token) +
        "&source=" + encodeURIComponent(sourceName);
}

function connectSourceWebSocket(session, source) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(wsUrlFor(session, source.name));
        ws.binaryType = "arraybuffer";
        source.ws = ws;
        source.wsStatus = "connecting";
        publishSourceStatus(source);
        let settled = false;
        const timeout = setTimeout(() => {
            if (!settled) {
                settled = true;
                try { ws.close(); } catch {}
                reject(new Error(source.name + " WebSocket connection timed out."));
            }
        }, 8000);
        ws.onopen = () => {
            clearTimeout(timeout);
            source.wsStatus = "connected";
            source.reconnectAttempts = 0;
            publishSourceStatus(source);
            if (!settled) {
                settled = true;
                resolve(ws);
            }
        };
        ws.onerror = () => {
            if (!settled) {
                settled = true;
                clearTimeout(timeout);
                reject(new Error("Failed to connect " + source.name + " WebSocket to FastAPI."));
            }
        };
        ws.onclose = (event) => {
            clearTimeout(timeout);
            if (source.ws === ws) {
                source.ws = null;
            }
            if (!settled) {
                settled = true;
                reject(new Error("Failed to connect " + source.name + " WebSocket to FastAPI (close code " + event.code + ")."));
                return;
            }
            handleSourceSocketClosed(session, source, event.code);
        };
    });
}

function handleSourceSocketClosed(session, source, closeCode) {
    if (!captureSession || captureSession !== session || session.stopping) {
        source.wsStatus = "disconnected";
        return;
    }
    if (FATAL_CLOSE_CODES.includes(closeCode)) {
        source.fatalError = source.name + " WebSocket rejected by backend (close code " + closeCode + "). Sign in again and restart recording.";
        source.wsStatus = "error";
        source.audioStatus = "Error";
        const patch = sourcePatch(source);
        patch.lastError = source.fatalError;
        if (source.name === "mic") patch.micError = source.fatalError;
        sendStatus(patch);
        return;
    }
    source.wsStatus = "reconnecting";
    publishSourceStatus(source);
    scheduleReconnect(session, source);
}

function scheduleReconnect(session, source) {
    if (source.reconnectTimer || source.fatalError) return;
    source.reconnectAttempts += 1;
    const delay = Math.min(1000 * 2 ** (source.reconnectAttempts - 1), 15000);
    publishSourceStatus(source);
    source.reconnectTimer = setTimeout(async () => {
        source.reconnectTimer = null;
        if (!captureSession || captureSession !== session || session.stopping || source.ended) return;
        try {
            await connectSourceWebSocket(session, source);
        } catch {
            if (captureSession === session && !session.stopping && !source.ended) {
                source.wsStatus = "reconnecting";
                scheduleReconnect(session, source);
            }
        }
    }, delay);
}

function sendPcmFrame(session, source, floatFrame) {
    const pcmBuffer = pcm.floatTo16BitPCM(floatFrame);
    source.seq += 1;
    if (!source.ws || source.ws.readyState !== WebSocket.OPEN) {
        source.droppedChunks += 1;
        return;
    }
    if (source.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        source.droppedChunks += 1;
        return;
    }
    source.ws.send(pcmBuffer);
    source.chunksSent += 1;
    source.bytesSent += pcmBuffer.byteLength;
}

function handleSamples(session, source, samples) {
    if (!captureSession || captureSession !== session) return;
    const resampled = source.resampler.push(samples);
    if (resampled.length === 0) return;
    const level = pcm.computeLevel(resampled);
    source.level = level.peak;
    source.rms = level.rms;
    if (level.peak >= 0.001) {
        source.lastAudioAt = Date.now();
        if (source.audioStatus !== "Active") {
            source.audioStatus = "Active";
            publishSourceStatus(source);
        }
    }
    const frames = source.chunker.push(resampled);
    for (const frame of frames) {
        sendPcmFrame(session, source, frame);
    }
}

async function buildSourceGraph(session, source, stream, audible) {
    source.stream = stream;
    source.context = new AudioContext({ latencyHint: "interactive" });
    source.sampleRate = source.context.sampleRate;
    if (source.context.state === "suspended") {
        await source.context.resume();
    }
    await source.context.audioWorklet.addModule(chrome.runtime.getURL("pcm-worklet.js"));
    source.resampler = pcm.createResampler(source.sampleRate, pcm.TARGET_SAMPLE_RATE);
    source.chunker = pcm.createPcmChunker(4096);
    source.sourceNode = source.context.createMediaStreamSource(stream);
    source.workletNode = new AudioWorkletNode(source.context, "meetinsight-pcm", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1]
    });
    source.workletNode.port.onmessage = (event) => {
        if (event.data && event.data.type === "samples") {
            handleSamples(session, source, event.data.samples);
        }
    };
    source.muteGain = source.context.createGain();
    source.muteGain.gain.value = 0;
    source.sourceNode.connect(source.workletNode);
    source.workletNode.connect(source.muteGain);
    source.muteGain.connect(source.context.destination);
    if (audible) {
        source.sourceNode.connect(source.context.destination);
    }
    publishSourceStatus(source);
}

function watchTrackEnded(session, source) {
    const track = source.stream && source.stream.getAudioTracks()[0];
    if (!track) return;
    track.onended = () => {
        if (!captureSession || captureSession !== session || session.stopping) return;
        source.ended = true;
        source.audioStatus = "Ended";
        if (source.name === "tab") {
            const patch = sourcePatch(source);
            patch.lastError = "Meeting tab audio ended. Recording stopped.";
            sendStatus(patch);
            chrome.runtime.sendMessage({ type: "CAPTURE_ENDED", source: "tab" }).catch(() => {});
        } else {
            const patch = sourcePatch(source);
            patch.micEnabled = false;
            patch.micError = "Microphone track ended (device disconnected or permission revoked). Tab recording continues.";
            patch.lastError = patch.micError;
            sendStatus(patch);
            teardownSource(source).catch(() => {});
        }
    };
}

async function startTabSource(session, streamId) {
    const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
            mandatory: {
                chromeMediaSource: "tab",
                chromeMediaSourceId: streamId
            }
        },
        video: false
    });
    await connectSourceWebSocket(session, session.tab);
    await buildSourceGraph(session, session.tab, stream, true);
    watchTrackEnded(session, session.tab);
}

async function startMicSource(session) {
    const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1
        },
        video: false
    });
    await connectSourceWebSocket(session, session.mic);
    await buildSourceGraph(session, session.mic, stream, false);
    watchTrackEnded(session, session.mic);
}

async function startCapture(message) {
    const includeMic = message.includeMic !== false;
    if (captureSession && !captureSession.stopping) {
        if (captureSession.sessionId === message.sessionId) {
            return {
                success: true,
                alreadyRunning: true,
                micStarted: captureSession.includeMic && !captureSession.mic.ended,
                tabSampleRate: captureSession.tab.sampleRate,
                micSampleRate: captureSession.mic.sampleRate
            };
        }
        throw new Error("Another recording is already running. Stop it before starting a new one.");
    }
    if (!message.streamId || !message.sessionId || !message.token) {
        throw new Error("Missing stream, session, or token for audio capture.");
    }
    const session = {
        sessionId: message.sessionId,
        token: message.token,
        wsBaseUrl: message.wsBaseUrl || "ws://127.0.0.1:8000",
        includeMic,
        stopping: false,
        statusTimer: null,
        tab: makeSourceState("tab"),
        mic: makeSourceState("mic")
    };
    captureSession = session;
    try {
        await startTabSource(session, message.streamId);
        if (includeMic) {
            try {
                await startMicSource(session);
            } catch (micError) {
                throw new Error("Microphone capture failed (" + micError.name + ": " + micError.message + "). Allow microphone access for MeetInsight AI, or uncheck \"Include my microphone\" to record tab audio only.");
            }
        }
    } catch (error) {
        await stopCapture();
        throw error;
    }
    session.statusTimer = setInterval(() => {
        for (const source of [session.tab, session.mic]) {
            if (source.audioStatus === "Active" && Date.now() - source.lastAudioAt > 3000) {
                source.audioStatus = "No Audio";
                source.level = 0;
                source.rms = 0;
            }
        }
        publishAllStatus();
    }, STATUS_INTERVAL_MS);
    publishAllStatus();
    return {
        success: true,
        micStarted: includeMic,
        tabSampleRate: session.tab.sampleRate,
        micSampleRate: includeMic ? session.mic.sampleRate : null
    };
}

async function teardownSource(source) {
    if (source.reconnectTimer) {
        clearTimeout(source.reconnectTimer);
        source.reconnectTimer = null;
    }
    if (source.workletNode) {
        try { source.workletNode.port.postMessage({ type: "flush" }); } catch {}
        await new Promise((resolve) => setTimeout(resolve, 60));
        source.workletNode.port.onmessage = null;
        source.workletNode.disconnect();
        source.workletNode = null;
    }
    if (source.muteGain) {
        source.muteGain.disconnect();
        source.muteGain = null;
    }
    if (source.sourceNode) {
        source.sourceNode.disconnect();
        source.sourceNode = null;
    }
    if (source.resampler && source.chunker && captureSession) {
        const tail = source.resampler.flush();
        const frames = source.chunker.push(tail).concat(source.chunker.flush());
        for (const frame of frames) {
            if (frame.length > 0) {
                sendPcmFrame(captureSession, source, frame);
            }
        }
    }
    if (source.context) {
        await source.context.close().catch(() => {});
        source.context = null;
    }
    if (source.stream) {
        source.stream.getTracks().forEach((track) => {
            track.onended = null;
            track.stop();
        });
        source.stream = null;
    }
    if (source.ws) {
        const ws = source.ws;
        source.ws = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(1000, "Recording stopped");
        }
    }
    source.wsStatus = "disconnected";
    source.level = 0;
    source.rms = 0;
}

async function stopCapture() {
    const session = captureSession;
    if (!session) return { success: true };
    session.stopping = true;
    if (session.statusTimer) {
        clearInterval(session.statusTimer);
        session.statusTimer = null;
    }
    await teardownSource(session.tab);
    await teardownSource(session.mic);
    publishAllStatus();
    if (captureSession === session) {
        captureSession = null;
    }
    return { success: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "START_CAPTURE") {
        startCapture(message)
            .then((result) => sendResponse(result))
            .catch((err) => sendResponse({ success: false, message: err.message }));
        return true;
    }
    if (message.type === "STOP_CAPTURE") {
        stopCapture()
            .then((result) => sendResponse(result))
            .catch((err) => sendResponse({ success: false, message: err.message }));
        return true;
    }
    if (message.type === "GET_CAPTURE_STATUS") {
        if (!captureSession) {
            sendResponse({ success: true, active: false });
        } else {
            sendResponse({
                success: true,
                active: true,
                sessionId: captureSession.sessionId,
                includeMic: captureSession.includeMic,
                tab: sourcePatch(captureSession.tab),
                mic: sourcePatch(captureSession.mic)
            });
        }
        return false;
    }
});
