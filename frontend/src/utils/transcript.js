export function formatOffset(seconds) {
  if (seconds == null || Number.isNaN(Number(seconds))) return null;
  const total = Math.max(0, Math.floor(Number(seconds)));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

export function normalizeSegment(seg) {
  if (!seg || typeof seg !== 'object') return null;
  const offsetStart = seg.offset_start != null ? Number(seg.offset_start) : null;
  const offsetEnd = seg.offset_end != null ? Number(seg.offset_end) : null;
  const speakerId = seg.speaker_id || seg.speaker || 'UNKNOWN';
  const text = seg.text || seg.original_text || '';
  const id =
    seg.segment_id ||
    seg.id ||
    `${seg.meeting_id || 'meeting'}|${seg.source || seg.audio_source || ''}|${offsetStart ?? ''}|${speakerId}|${text}`;
  const addressee = Array.isArray(seg.addressee)
    ? seg.addressee.filter(Boolean).join(', ')
    : seg.addressee || '';
  return {
    ...seg,
    id,
    segment_id: seg.segment_id || id,
    speaker_id: speakerId,
    speaker: seg.speaker || speakerId,
    participant_name: seg.participant_name || null,
    addressee,
    mentioned_persons: Array.isArray(seg.mentioned_persons) ? seg.mentioned_persons : [],
    text,
    original_text: seg.original_text || text,
    translated_text: seg.translated_text || null,
    language: seg.language || 'auto',
    source: seg.source || seg.audio_source || 'tab',
    offset_start: offsetStart,
    offset_end: offsetEnd,
    timestamp: seg.timestamp || formatOffset(offsetStart) || '',
    is_final: seg.is_final != null ? Boolean(seg.is_final) : seg.status !== 'partial',
    identity_status: seg.identity_status || 'UNKNOWN',
    addressee_status: seg.addressee_status || 'UNKNOWN',
  };
}

export function sortSegments(segments) {
  return [...segments].sort((a, b) => {
    const ao = a.offset_start ?? Number.POSITIVE_INFINITY;
    const bo = b.offset_start ?? Number.POSITIVE_INFINITY;
    if (ao !== bo) return ao - bo;
    const at = a.start_time || a.created_at || '';
    const bt = b.start_time || b.created_at || '';
    if (at !== bt) return at < bt ? -1 : 1;
    return String(a.id) < String(b.id) ? -1 : 1;
  });
}

export function mergeSegments(existing, incoming) {
  const byId = new Map();
  for (const seg of existing || []) {
    const normalized = normalizeSegment(seg);
    if (normalized) byId.set(normalized.id, normalized);
  }
  for (const seg of incoming || []) {
    const normalized = normalizeSegment(seg);
    if (!normalized) continue;
    const previous = byId.get(normalized.id);
    byId.set(normalized.id, {
      ...previous,
      ...normalized,
      participant_name: normalized.participant_name || previous?.participant_name || null,
      participant_id: normalized.participant_id || previous?.participant_id || null,
    });
  }
  return sortSegments(Array.from(byId.values()));
}

export function speakerDisplayName(seg, mappings = {}) {
  const mapped = mappings[seg.speaker_id];
  return seg.participant_name || mapped?.participant_name || seg.speaker || seg.speaker_id || 'UNKNOWN';
}

export function recipientDisplayName(seg) {
  return seg.addressee && seg.addressee !== 'UNKNOWN' ? seg.addressee : 'UNKNOWN';
}

export function sourceLabel(source) {
  if (source === 'mic') return 'Mic';
  if (source === 'tab') return 'Tab audio';
  return source || 'Unknown source';
}

export function segmentMatchesSearch(seg, mappings, query) {
  const q = (query || '').trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    seg.text,
    seg.translated_text,
    speakerDisplayName(seg, mappings),
    seg.speaker_id,
    recipientDisplayName(seg),
    seg.language,
    seg.source,
    ...(seg.mentioned_persons || []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}

export function mappingsToObject(mappings) {
  const result = {};
  for (const mapping of mappings || []) {
    if (mapping?.speaker_id) result[mapping.speaker_id] = mapping;
  }
  return result;
}
