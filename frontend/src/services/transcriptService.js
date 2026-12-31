import { apiRequest } from './api';
import {
  formatOffset,
  mergeSegments,
  recipientDisplayName,
  sourceLabel,
  speakerDisplayName,
} from '../utils/transcript';

export const BACKEND_TRANSCRIPT_LIMIT = 2000;

function triggerDownload(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function safeFilename(title) {
  return (title || 'transcript').replace(/[^a-z0-9-_]+/gi, '_').replace(/^_+|_+$/g, '') || 'transcript';
}

export const transcriptService = {
  async getTranscript(meetingId) {
    return apiRequest(`/meetings/${encodeURIComponent(meetingId)}/transcript`);
  },

  async fetchFullTranscript(candidateIds) {
    const ids = [...new Set((candidateIds || []).filter(Boolean).map(String))];
    let lastError = null;
    for (const meetingId of ids) {
      try {
        const res = await this.getTranscript(meetingId);
        const raw = Array.isArray(res?.segments) ? res.segments : [];
        const segments = mergeSegments([], raw);
        if (segments.length > 0 || meetingId === ids[ids.length - 1]) {
          return {
            meetingId,
            segments,
            rawCount: raw.length,
            possiblyTruncated: raw.length >= BACKEND_TRANSCRIPT_LIMIT,
            triedIds: ids,
          };
        }
      } catch (err) {
        lastError = err;
      }
    }
    if (lastError) throw lastError;
    return { meetingId: ids[0] || '', segments: [], rawCount: 0, possiblyTruncated: false, triedIds: ids };
  },

  downloadTranscriptText(meetingTitle, segments = [], mappings = {}) {
    const sorted = mergeSegments([], segments);
    const lines = sorted.map((seg) => {
      const time = seg.timestamp || formatOffset(seg.offset_start) || '00:00:00';
      const speaker = speakerDisplayName(seg, mappings);
      const recipient = recipientDisplayName(seg);
      const head = `[${time}] ${speaker} (${seg.speaker_id}) -> ${recipient} [${seg.language} / ${sourceLabel(seg.source)}]: ${seg.text}`;
      return seg.translated_text && seg.translated_text !== seg.text
        ? `${head}\n    Translated: ${seg.translated_text}`
        : head;
    });
    const body = `${meetingTitle || 'Transcript'}\n${'='.repeat(40)}\nSegments: ${sorted.length}\n\n${lines.join('\n')}\n`;
    triggerDownload(`${safeFilename(meetingTitle)}.txt`, body, 'text/plain;charset=utf-8');
  },

  downloadTranscriptJson(meetingTitle, meetingId, segments = [], mappings = {}) {
    const sorted = mergeSegments([], segments);
    const payload = {
      meeting_id: meetingId || null,
      title: meetingTitle || null,
      exported_at: new Date().toISOString(),
      segment_count: sorted.length,
      segments: sorted.map((seg) => ({
        segment_id: seg.segment_id,
        speaker_id: seg.speaker_id,
        speaker_name: speakerDisplayName(seg, mappings),
        participant_id: seg.participant_id || mappings[seg.speaker_id]?.participant_id || null,
        identity_status: seg.identity_status,
        recipient: recipientDisplayName(seg),
        addressee_status: seg.addressee_status,
        mentioned_persons: seg.mentioned_persons,
        language: seg.language,
        source: seg.source,
        timestamp: seg.timestamp,
        start_time: seg.start_time || null,
        end_time: seg.end_time || null,
        offset_start: seg.offset_start,
        offset_end: seg.offset_end,
        is_final: seg.is_final,
        text: seg.text,
        original_text: seg.original_text,
        translated_text: seg.translated_text,
      })),
    };
    triggerDownload(
      `${safeFilename(meetingTitle)}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8'
    );
  },
};
