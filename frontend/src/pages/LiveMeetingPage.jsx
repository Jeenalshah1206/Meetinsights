import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Search,
  Users,
  Radio,
  Cpu,
  Clock,
  Globe,
  Wifi,
  WifiOff,
  Download,
  RefreshCw,
} from 'lucide-react';
import { useMeetings } from '../context/MeetingContext';
import { MeetingWebSocketClient } from '../services/websocketService';
import { transcriptService } from '../services/transcriptService';
import { StatusBadge } from '../components/StatusBadge';
import { TranscriptSegments } from '../components/TranscriptSegments';
import { SpeakerMappingPanel } from '../components/SpeakerMappingPanel';
import { mergeSegments, segmentMatchesSearch } from '../utils/transcript';
import { formatTime, formatDuration } from '../utils/formatters';

const INITIAL_PROCESSES = [
  { key: 'audio_capture', label: 'Audio Capture', status: 'waiting' },
  { key: 'live_stt', label: 'Live Speech-to-Text', status: 'waiting' },
  { key: 'transcript_saving', label: 'Transcript Saving', status: 'waiting' },
  { key: 'participant_tracking', label: 'Participant Tracking', status: 'waiting' },
  { key: 'recording_storage', label: 'Recording Storage', status: 'waiting' },
  { key: 'speaker_diarization', label: 'Final Speaker Diarization', status: 'waiting' },
  { key: 'meeting_summary', label: 'Meeting Summary', status: 'waiting' },
];

export function LiveMeetingPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { getMeetingById } = useMeetings();
  const meeting = getMeetingById(id);

  const [wsStatus, setWsStatus] = useState('disconnected');
  const [segments, setSegments] = useState([]);
  const [processes, setProcesses] = useState(INITIAL_PROCESSES);
  const [autoScroll, setAutoScroll] = useState(true);
  const [search, setSearch] = useState('');
  const [speakerMappings, setSpeakerMappings] = useState({});
  const [savedMeetingId, setSavedMeetingId] = useState(id);
  const [backfillState, setBackfillState] = useState('loading');
  const [liveError, setLiveError] = useState('');

  const transcriptEndRef = useRef(null);
  const candidateIds = useMemo(
    () => [meeting?.id, meeting?.conferenceId, id].filter(Boolean),
    [meeting?.id, meeting?.conferenceId, id]
  );

  const loadSavedTranscript = useCallback(async () => {
    setBackfillState('loading');
    try {
      const result = await transcriptService.fetchFullTranscript(candidateIds);
      setSavedMeetingId(result.meetingId || id);
      setSegments((prev) => mergeSegments(result.segments, prev));
      setBackfillState('done');
    } catch (err) {
      setBackfillState('error');
      setLiveError(err.message || 'Could not load the saved transcript.');
    }
  }, [candidateIds, id]);

  useEffect(() => {
    loadSavedTranscript();
  }, [loadSavedTranscript]);

  useEffect(() => {
    const setProcess = (keys, status) =>
      setProcesses((prev) =>
        prev.map((p) => (keys.includes(p.key) ? { ...p, status } : p))
      );
    const client = new MeetingWebSocketClient(id, {
      onStatusChange: (status) => setWsStatus(status),
      onError: () => setLiveError('Live connection problem. Saved segments are still shown; reconnecting automatically.'),
      onMessage: (payload) => {
        if (
          (payload.type === 'transcript.partial' ||
            payload.type === 'transcript.final' ||
            payload.type === 'transcript_segment') &&
          payload.segment
        ) {
          setSegments((prev) => mergeSegments(prev, [payload.segment]));
          setProcess(['live_stt'], 'active');
          if (payload.type === 'transcript.final' || payload.segment.is_final) {
            setProcess(['transcript_saving'], 'active');
          }
        } else if (payload.type === 'recording.started') {
          setProcess(['audio_capture', 'recording_storage'], 'active');
        } else if (payload.type === 'recording.stopped') {
          setProcess(['audio_capture', 'recording_storage', 'transcript_saving'], 'completed');
          loadSavedTranscript();
        } else if (payload.type === 'transcription.status') {
          setProcess(['live_stt'], payload.status);
        } else if (payload.type === 'diarization.status') {
          setProcess(['speaker_diarization'], payload.status);
        } else if (payload.type === 'speaker.diarized' && Array.isArray(payload.reconciled)) {
          const updates = new Map(
            payload.reconciled.map((r) => [r.segment_id, r])
          );
          setSegments((prev) =>
            mergeSegments(
              prev.map((seg) => {
                const update = updates.get(seg.segment_id) || updates.get(seg.id);
                return update
                  ? {
                      ...seg,
                      speaker_id: update.speaker_id,
                      speaker: update.speaker_id,
                      diarization_confidence: update.diarization_confidence,
                    }
                  : seg;
              }),
              []
            )
          );
          setProcess(['speaker_diarization'], 'active');
        } else if (payload.type === 'speaker.mapped' && payload.speaker_id) {
          const mapping = {
            speaker_id: payload.speaker_id,
            participant_id: payload.participant_id ?? null,
            participant_name: payload.participant_name ?? null,
            identity_status: payload.identity_status || 'UNKNOWN',
            identity_confidence: payload.identity_confidence ?? 0,
          };
          setSpeakerMappings((prev) => ({ ...prev, [payload.speaker_id]: mapping }));
          setSegments((prev) =>
            prev.map((seg) =>
              seg.speaker_id === payload.speaker_id
                ? {
                    ...seg,
                    participant_id: mapping.participant_id,
                    participant_name: mapping.participant_name,
                    identity_status: mapping.identity_status,
                    identity_confidence: mapping.identity_confidence,
                  }
                : seg
            )
          );
        } else if (payload.type === 'error') {
          setLiveError(payload.message || 'The backend reported a live transcription error.');
        }
      },
    });
    client.connect();
    return () => client.disconnect();
  }, [id, loadSavedTranscript]);

  useEffect(() => {
    if (autoScroll && transcriptEndRef.current) {
      transcriptEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [segments, autoScroll]);

  const filteredSegments = useMemo(
    () => segments.filter((seg) => segmentMatchesSearch(seg, speakerMappings, search)),
    [segments, speakerMappings, search]
  );

  const languages = useMemo(
    () => [...new Set(segments.map((s) => s.language).filter(Boolean))],
    [segments]
  );

  const handleMappingApplied = useCallback((speakerId, mapping) => {
    setSegments((prev) =>
      prev.map((seg) =>
        seg.speaker_id === speakerId
          ? {
              ...seg,
              participant_id: mapping.participant_id,
              participant_name: mapping.participant_name,
              identity_status: mapping.identity_status,
              identity_confidence: mapping.identity_confidence,
            }
          : seg
      )
    );
  }, []);

  const isLiveActive =
    wsStatus === 'connected' &&
    processes.some((p) => p.key === 'live_stt' && p.status === 'active');

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate(-1)}
            className="p-2 rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-lg font-bold text-slate-900">
                {meeting?.title || 'Live Meeting Workspace'}
              </h1>
              {isLiveActive ? (
                <StatusBadge status="active" label="LIVE" pulse />
              ) : (
                <StatusBadge status="waiting_audio_capture" label="Waiting Audio Source" />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 mt-0.5">
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" />
                {meeting ? formatDuration(meeting.durationMinutes) : 'Session active'}
              </span>
              <span className="inline-flex items-center gap-1">
                <Globe className="w-3.5 h-3.5" />
                {languages.length ? languages.join(' / ') : 'Language not detected yet'}
              </span>
              <span className="inline-flex items-center gap-1">
                {wsStatus === 'connected' ? (
                  <Wifi className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <WifiOff className="w-3.5 h-3.5 text-slate-400" />
                )}
                WebSocket: {wsStatus}
              </span>
              <span>
                {segments.length} segment{segments.length === 1 ? '' : 's'} (saved + live)
              </span>
            </div>
          </div>
        </div>

        <button
          onClick={() => navigate(`/meetings/${encodeURIComponent(id)}?tab=Transcript`)}
          className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl self-start sm:self-center cursor-pointer"
        >
          View Saved Transcript
        </button>
      </div>

      {liveError && (
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
          {liveError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200/80 shadow-2xs flex flex-col h-[70vh]">
          <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs font-medium text-slate-700">
              Full transcript — saved segments load first, live segments stream in
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search transcript..."
                  className="pl-8 pr-3 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none"
                />
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoScroll}
                  onChange={(e) => setAutoScroll(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Auto-scroll
              </label>
              <button
                onClick={loadSavedTranscript}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-slate-200 text-slate-700 rounded-lg cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${backfillState === 'loading' ? 'animate-spin' : ''}`} />
                <span>Reload Saved</span>
              </button>
              <button
                onClick={() =>
                  transcriptService.downloadTranscriptText(
                    meeting?.title || 'Live Meeting',
                    segments,
                    speakerMappings
                  )
                }
                disabled={segments.length === 0}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-slate-900 text-white rounded-lg disabled:opacity-40 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>TXT</span>
              </button>
              <button
                onClick={() =>
                  transcriptService.downloadTranscriptJson(
                    meeting?.title || 'Live Meeting',
                    savedMeetingId,
                    segments,
                    speakerMappings
                  )
                }
                disabled={segments.length === 0}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-slate-200 text-slate-700 rounded-lg disabled:opacity-40 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>JSON</span>
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {filteredSegments.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center max-w-sm mx-auto space-y-2">
                <Radio className="w-8 h-8 text-slate-300" />
                <p className="text-sm font-medium text-slate-700">
                  {segments.length > 0
                    ? 'No segments match your search'
                    : backfillState === 'loading'
                      ? 'Loading saved transcript...'
                      : 'No saved or live segments yet'}
                </p>
                <p className="text-xs text-slate-500 leading-relaxed">
                  {segments.length > 0
                    ? 'Clear the search to see the full transcript.'
                    : 'Segments appear here once an authorized mic/tab audio stream is connected to the backend. If this meeting was already recorded, check that the recording was started with this meeting ID.'}
                </p>
                <p className="text-[11px] font-mono text-slate-400">Meeting ID: {id}</p>
              </div>
            ) : (
              <TranscriptSegments segments={filteredSegments} mappings={speakerMappings} emptyText="" />
            )}
            <div ref={transcriptEndRef} />
          </div>
        </div>

        <div className="lg:col-span-5 space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-2xs space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Cpu className="w-4 h-4 text-blue-600" />
                <span>Parallel Processing Pipeline</span>
              </h2>
              <span className="text-[11px] text-slate-400">Independent tasks</span>
            </div>
            <div className="space-y-2">
              {processes.map((proc) => (
                <div
                  key={proc.key}
                  className="flex items-center justify-between py-1.5 px-3 rounded-xl bg-slate-50 border border-slate-100"
                >
                  <span className="text-xs font-medium text-slate-700">{proc.label}</span>
                  <StatusBadge status={proc.status} />
                </div>
              ))}
            </div>
          </div>

          <SpeakerMappingPanel
            meetingId={savedMeetingId}
            segments={segments}
            participants={meeting?.participants || []}
            mappings={speakerMappings}
            onMappingsChange={setSpeakerMappings}
            onMappingApplied={handleMappingApplied}
          />

          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-2xs space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-blue-600" />
              <span>Participants ({meeting?.participants?.length || 0})</span>
            </h2>
            {!meeting?.participants?.length ? (
              <p className="text-xs text-slate-500">
                Participant attendance will appear when synced with Google Meet. Speaker mapping
                above still works by typing a name.
              </p>
            ) : (
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {meeting.participants.map((p, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs"
                  >
                    <div>
                      <p className="font-medium text-slate-900">{p.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {p.joinTime ? `Joined ${formatTime(p.joinTime)}` : 'Invited'}
                        {p.leaveTime ? ` • Left ${formatTime(p.leaveTime)}` : ''}
                      </p>
                    </div>
                    <StatusBadge status={p.status || 'active'} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
