import { useEffect, useMemo, useState } from 'react';
import { meetingService } from '../services/meetingService';
import { mappingsToObject } from '../utils/transcript';
import { StatusBadge } from './StatusBadge';

export function SpeakerMappingPanel({
  meetingId,
  segments = [],
  participants = [],
  mappings,
  onMappingsChange,
  onMappingApplied,
}) {
  const [knownSpeakers, setKnownSpeakers] = useState([]);
  const [selected, setSelected] = useState({});
  const [freeText, setFreeText] = useState({});
  const [busy, setBusy] = useState({});
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    if (!meetingId) return;
    let cancelled = false;
    Promise.allSettled([
      meetingService.getSpeakerMappings(meetingId),
      meetingService.getSpeakers(meetingId),
    ]).then(([mappingsRes, speakersRes]) => {
      if (cancelled) return;
      if (mappingsRes.status === 'fulfilled') {
        onMappingsChange?.((prev) => ({
          ...mappingsToObject(mappingsRes.value?.mappings),
          ...prev,
        }));
      } else {
        setLoadError(mappingsRes.reason?.message || 'Could not load speaker mappings.');
      }
      if (speakersRes.status === 'fulfilled') {
        setKnownSpeakers(
          (speakersRes.value?.speakers || []).map((s) => s.speaker_id).filter(Boolean)
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [meetingId]);

  const detectedSpeakers = useMemo(() => {
    const set = new Set(knownSpeakers);
    segments.forEach((s) => {
      if (s.speaker_id) set.add(s.speaker_id);
    });
    Object.keys(mappings || {}).forEach((id) => set.add(id));
    return Array.from(set).sort();
  }, [knownSpeakers, segments, mappings]);

  const participantOptions = useMemo(() => {
    const seen = new Map();
    for (const p of participants || []) {
      const name = p.name || p.display_name || p.email;
      if (!name) continue;
      const value = p.email || name;
      if (!seen.has(value)) seen.set(value, { value, name });
    }
    return Array.from(seen.values());
  }, [participants]);

  const applyResult = (speakerId, res, fallbackName) => {
    const normalized = {
      speaker_id: speakerId,
      participant_id: res?.participant_id ?? null,
      participant_name: res?.participant_name ?? fallbackName ?? null,
      identity_status: res?.identity_status || (fallbackName ? 'CONFIRMED' : 'UNKNOWN'),
      identity_confidence: res?.identity_confidence ?? (fallbackName ? 1 : 0),
    };
    onMappingsChange?.((prev) => ({ ...prev, [speakerId]: normalized }));
    onMappingApplied?.(speakerId, normalized);
  };

  const handleConfirm = async (speakerId) => {
    const typed = (freeText[speakerId] || '').trim();
    const chosen = participantOptions.find((p) => p.value === selected[speakerId]);
    const participantName = typed || chosen?.name || '';
    if (!participantName) return;
    setBusy((p) => ({ ...p, [speakerId]: true }));
    setError('');
    try {
      const res = await meetingService.mapSpeaker(meetingId, {
        speaker_id: speakerId,
        participant_id: typed ? typed : chosen.value,
        participant_name: participantName,
        action: 'confirm',
      });
      applyResult(speakerId, res, participantName);
    } catch (err) {
      setError(err.message || 'Could not save the speaker mapping.');
    } finally {
      setBusy((p) => ({ ...p, [speakerId]: false }));
    }
  };

  const handleUnmap = async (speakerId) => {
    setBusy((p) => ({ ...p, [speakerId]: true }));
    setError('');
    try {
      const res = await meetingService.mapSpeaker(meetingId, {
        speaker_id: speakerId,
        action: 'unmap',
      });
      applyResult(speakerId, { ...res, participant_id: null, participant_name: null }, null);
    } catch (err) {
      setError(err.message || 'Could not remove the speaker mapping.');
    } finally {
      setBusy((p) => ({ ...p, [speakerId]: false }));
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-2xs space-y-3">
      <h2 className="text-sm font-semibold text-slate-900">Speaker Identity Mapping</h2>
      {(error || loadError) && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {error || loadError}
        </div>
      )}
      {detectedSpeakers.length === 0 ? (
        <p className="text-xs text-slate-500">
          No speaker labels yet. They appear here once transcript segments are saved.
        </p>
      ) : (
        <div className="space-y-2.5">
          {detectedSpeakers.map((spk) => {
            const mapped = mappings?.[spk];
            const status =
              mapped?.identity_status || (spk === 'LOCAL_USER' ? 'CONFIRMED' : 'UNKNOWN');
            const canConfirm = Boolean((freeText[spk] || '').trim() || selected[spk]);
            return (
              <div
                key={spk}
                className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 space-y-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-slate-800">{spk}</span>
                  <StatusBadge
                    status={status === 'CONFIRMED' ? 'active' : status === 'CANDIDATE' ? 'processing' : 'waiting'}
                    label={mapped?.participant_name ? `${mapped.participant_name} (${status})` : status}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {participantOptions.length > 0 && (
                    <select
                      value={selected[spk] || ''}
                      onChange={(e) => setSelected((p) => ({ ...p, [spk]: e.target.value }))}
                      className="flex-1 min-w-36 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs"
                    >
                      <option value="">Select participant...</option>
                      {participantOptions.map((p) => (
                        <option key={p.value} value={p.value}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    type="text"
                    value={freeText[spk] || ''}
                    onChange={(e) => setFreeText((p) => ({ ...p, [spk]: e.target.value }))}
                    placeholder="Or type participant name"
                    className="flex-1 min-w-36 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs"
                  />
                  <button
                    onClick={() => handleConfirm(spk)}
                    disabled={!canConfirm || busy[spk]}
                    className="px-2.5 py-1.5 bg-slate-900 text-white rounded-lg disabled:opacity-40 cursor-pointer"
                  >
                    {busy[spk] ? 'Saving...' : 'Confirm'}
                  </button>
                  {mapped?.participant_name && (
                    <button
                      onClick={() => handleUnmap(spk)}
                      disabled={busy[spk]}
                      className="px-2.5 py-1.5 bg-white border border-slate-200 text-slate-700 rounded-lg disabled:opacity-40 cursor-pointer"
                    >
                      Unmap
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
