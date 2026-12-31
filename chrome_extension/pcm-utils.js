const TARGET_SAMPLE_RATE = 16000;

function floatTo16BitPCM(float32Array) {
    const buffer = new ArrayBuffer(float32Array.length * 2);
    const view = new DataView(buffer);
    for (let i = 0; i < float32Array.length; i++) {
        const s = Math.max(-1, Math.min(1, float32Array[i]));
        view.setInt16(i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
    }
    return buffer;
}

function computeLevel(float32Array) {
    let peak = 0;
    let sumSquares = 0;
    for (let i = 0; i < float32Array.length; i++) {
        const a = Math.abs(float32Array[i]);
        if (a > peak) peak = a;
        sumSquares += float32Array[i] * float32Array[i];
    }
    const rms = float32Array.length ? Math.sqrt(sumSquares / float32Array.length) : 0;
    return { peak, rms };
}

function sinc(x) {
    if (x === 0) return 1;
    const px = Math.PI * x;
    return Math.sin(px) / px;
}

function createResampler(inputRate, outputRate) {
    const targetRate = outputRate || TARGET_SAMPLE_RATE;
    if (!inputRate || inputRate <= 0) {
        throw new Error("Invalid input sample rate: " + inputRate);
    }
    const ratio = inputRate / targetRate;
    const radius = Math.ceil(8 * Math.max(1, ratio));
    let history = new Float32Array(0);
    let historyStart = 0;
    let totalInput = 0;
    let nextOutputPos = 0;
    let flushed = false;

    function appendInput(input) {
        const merged = new Float32Array(history.length + input.length);
        merged.set(history, 0);
        merged.set(input, history.length);
        history = merged;
        totalInput += input.length;
    }

    function sampleAt(pos) {
        const from = Math.max(historyStart, Math.ceil(pos - radius));
        const to = Math.min(historyStart + history.length - 1, Math.floor(pos + radius));
        let weighted = 0;
        let weightSum = 0;
        for (let k = from; k <= to; k++) {
            const offset = (pos - k) / ratio;
            const windowArg = (pos - k) / radius;
            const window = 0.5 + 0.5 * Math.cos(Math.PI * Math.max(-1, Math.min(1, windowArg)));
            const weight = sinc(offset) * window;
            weighted += history[k - historyStart] * weight;
            weightSum += weight;
        }
        return weightSum === 0 ? 0 : weighted / weightSum;
    }

    function produce(limitPos) {
        const out = [];
        while (nextOutputPos <= limitPos) {
            out.push(sampleAt(nextOutputPos));
            nextOutputPos += ratio;
        }
        const trimTo = Math.max(historyStart, Math.floor(nextOutputPos - radius) - 1);
        if (trimTo > historyStart) {
            history = history.slice(trimTo - historyStart);
            historyStart = trimTo;
        }
        return Float32Array.from(out);
    }

    return {
        inputRate,
        outputRate: targetRate,
        ratio,
        push(input) {
            if (flushed) throw new Error("Resampler already flushed.");
            if (!input || input.length === 0) return new Float32Array(0);
            if (ratio === 1) {
                totalInput += input.length;
                nextOutputPos += input.length;
                return Float32Array.from(input);
            }
            appendInput(input);
            const lastUsablePos = historyStart + history.length - 1 - radius;
            if (lastUsablePos < nextOutputPos) return new Float32Array(0);
            return produce(lastUsablePos);
        },
        flush() {
            if (flushed) return new Float32Array(0);
            flushed = true;
            if (ratio === 1 || totalInput === 0) return new Float32Array(0);
            return produce(totalInput - 1);
        }
    };
}

function createPcmChunker(frameSamples) {
    const size = frameSamples || 4096;
    let pending = new Float32Array(0);
    return {
        frameSamples: size,
        push(input) {
            const merged = new Float32Array(pending.length + input.length);
            merged.set(pending, 0);
            merged.set(input, pending.length);
            const frames = [];
            let offset = 0;
            while (merged.length - offset >= size) {
                frames.push(merged.slice(offset, offset + size));
                offset += size;
            }
            pending = merged.slice(offset);
            return frames;
        },
        flush() {
            if (pending.length === 0) return [];
            const frame = pending;
            pending = new Float32Array(0);
            return [frame];
        },
        pendingSamples() {
            return pending.length;
        }
    };
}

const pcmUtilsApi = {
    TARGET_SAMPLE_RATE,
    floatTo16BitPCM,
    computeLevel,
    createResampler,
    createPcmChunker
};

if (typeof module !== "undefined" && module.exports) {
    module.exports = pcmUtilsApi;
}
if (typeof window !== "undefined") {
    window.MeetInsightPcm = pcmUtilsApi;
}
