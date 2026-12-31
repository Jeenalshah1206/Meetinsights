import {
  formatOffset,
  recipientDisplayName,
  sourceLabel,
  speakerDisplayName,
} from '../utils/transcript';

export function TranscriptSegments({ segments, mappings = {}, emptyText }) {
  if (!segments.length) {
    return (
      <div className="p-8 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-slate-100">
        {emptyText}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {segments.map((seg) => {
        const speaker = speakerDisplayName(seg, mappings);
        const recipient = recipientDisplayName(seg);
        const offset = formatOffset(seg.offset_start);
        return (
          <div
            key={seg.id}
            className={`p-3 rounded-xl border ${
              seg.is_final === false
                ? 'bg-slate-50/70 border-dashed border-slate-200 text-slate-500 italic'
                : 'bg-white border-slate-100 text-slate-900'
            }`}
          >
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mb-1.5">
              <span className="font-semibold text-slate-800">
                {speaker}
                {speaker !== seg.speaker_id && (
                  <span className="font-mono font-normal text-slate-400"> ({seg.speaker_id})</span>
                )}
                {' -> '}
                {recipient}
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                {seg.identity_status || 'UNKNOWN'}
              </span>
              {seg.addressee_status && seg.addressee_status !== 'UNKNOWN' && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                  Recipient: {seg.addressee_status}
                </span>
              )}
              {seg.mentioned_persons?.length > 0 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                  Mentioned: {seg.mentioned_persons.join(', ')}
                </span>
              )}
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-600">
                {seg.language} / {sourceLabel(seg.source)}
              </span>
              <span className="font-mono">{seg.timestamp || offset || ''}</span>
              {offset && seg.timestamp && offset !== seg.timestamp && (
                <span className="font-mono text-slate-400">+{offset}</span>
              )}
              {seg.is_final === false && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200/70 text-slate-600">
                  Partial
                </span>
              )}
            </div>
            <p className="text-sm leading-relaxed whitespace-pre-wrap">{seg.text}</p>
            {seg.translated_text && seg.translated_text !== seg.text && (
              <p className="text-xs text-slate-500 mt-1">Translated: {seg.translated_text}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}
