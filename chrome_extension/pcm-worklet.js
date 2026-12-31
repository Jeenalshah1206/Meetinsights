class MeetInsightPcmProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.blockSize = 4096;
        this.buffer = new Float32Array(this.blockSize);
        this.filled = 0;
        this.port.onmessage = (event) => {
            if (event.data && event.data.type === "flush") {
                this.flush();
            }
        };
    }

    flush() {
        if (this.filled === 0) return;
        const block = this.buffer.slice(0, this.filled);
        this.filled = 0;
        this.port.postMessage({ type: "samples", samples: block }, [block.buffer]);
    }

    process(inputs) {
        const input = inputs[0];
        if (!input || input.length === 0 || !input[0]) {
            return true;
        }
        const frames = input[0].length;
        const channels = input.length;
        for (let i = 0; i < frames; i++) {
            let sum = 0;
            for (let ch = 0; ch < channels; ch++) {
                sum += input[ch][i];
            }
            this.buffer[this.filled] = sum / channels;
            this.filled += 1;
            if (this.filled >= this.blockSize) {
                this.flush();
            }
        }
        return true;
    }
}

registerProcessor("meetinsight-pcm", MeetInsightPcmProcessor);
