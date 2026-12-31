import { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Download,
  Sparkles,
  Search,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import { useMeetings } from '../context/MeetingContext';
import { StatusBadge } from '../components/StatusBadge';
import { meetingService } from '../services/meetingService';
import { transcriptService } from '../services/transcriptService';
import { summaryService } from '../services/summaryService';
import { TranscriptSegments } from '../components/TranscriptSegments';
import { SpeakerMappingPanel } from '../components/SpeakerMappingPanel';
import { segmentMatchesSearch } from '../utils/transcript';
import { formatDate, formatTime, formatDuration } from '../utils/formatters';

const TABS = [
  'Overview',
  'Participants',
  'Recording',
  'Transcript',
  'AI Summary',
  'Attendance',
];

function formatDurationDetailed(seconds) {
  if (seconds == null || Number.isNaN(seconds)) return '—';
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function MeetingDetailsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { getMeetingById, isLoading: meetingsLoading } = useMeetings();
  const knownMeeting = getMeetingById(id);
  const meeting = knownMeeting || {
    id,
    title: `Meeting ${id}`,
    status: 'completed',
    startTime: null,
    durationMinutes: null,
    organizer: '—',
    language: '—',
    participants: [],
    recordingStatus: 'not_started',
    transcriptionStatus: 'waiting_audio_capture',
    transcriptAvailable: false,
    meetLink: '',
    conferenceId: null,
  };

  const { search: urlSearch } = window.location;
  const initialTab = new URLSearchParams(urlSearch).get('tab') || 'Overview';
  const [activeTab, setActiveTab] = useState(TABS.includes(initialTab) ? initialTab : 'Overview');
  const [search, setSearch] = useState('');
  const [segments, setSegments] = useState([]);
  const [transcriptMeetingId, setTranscriptMeetingId] = useState(id);
  const [transcriptTriedIds, setTranscriptTriedIds] = useState([]);
  const [transcriptTruncated, setTranscriptTruncated] = useState(false);
  const [transcriptLoading, setTranscriptLoading] = useState(true);
  const [transcriptError, setTranscriptError] = useState('');
  const [speakerMappings, setSpeakerMappings] = useState({});
  const [summary, setSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState('');
  const [attendanceData, setAttendanceData] = useState(null);
  const [attendanceLoading, setAttendanceLoading] = useState(false);
  const [attendanceError, setAttendanceError] = useState('');

  useEffect(() => {
    if (!meeting?.conferenceId) {
      setAttendanceData(null);
      return;
    }
    let cancelled = false;
    setAttendanceLoading(true);
    setAttendanceError('');
    meetingService
      .getAttendance(meeting.conferenceId)
      .then((res) => {
        if (!cancelled) setAttendanceData(res);
      })
      .catch((err) => {
        if (!cancelled) setAttendanceError(err.message || 'Could not load attendance.');
      })
      .finally(() => {
        if (!cancelled) setAttendanceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [meeting?.conferenceId]);

  const loadTranscript = useCallback(async () => {
    setTranscriptLoading(true);
    setTranscriptError('');
    try {
      const result = await transcriptService.fetchFullTranscript([
        knownMeeting?.id,
        knownMeeting?.conferenceId,
        id,
      ]);
      setSegments(result.segments);
      setTranscriptMeetingId(result.meetingId || id);
      setTranscriptTriedIds(result.triedIds);
      setTranscriptTruncated(result.possiblyTruncated);
    } catch (err) {
      setTranscriptError(err.message || 'Could not load the saved transcript.');
    } finally {
      setTranscriptLoading(false);
    }
  }, [knownMeeting?.id, knownMeeting?.conferenceId, id]);

  useEffect(() => {
    loadTranscript();
  }, [loadTranscript]);

  useEffect(() => {
    let cancelled = false;
    summaryService
      .getSummary(transcriptMeetingId)
      .then((res) => {
        if (!cancelled && res) setSummary(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [transcriptMeetingId]);

  const visibleSegments = useMemo(
    () => segments.filter((seg) => segmentMatchesSearch(seg, speakerMappings, search)),
    [segments, speakerMappings, search]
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

  if (meetingsLoading && !knownMeeting) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500">
        Loading meeting...
      </div>
    );
  }

  const handleGenerateSummary = async (regenerate = false) => {
    setSummaryLoading(true);
    setSummaryError('');
    try {
      const res = regenerate
        ? await summaryService.regenerateSummary(transcriptMeetingId)
        : await summaryService.generateSummary(transcriptMeetingId);
      setSummary(res);
    } catch (err) {
      setSummaryError(err.message || 'Summary generation requires backend Gemini API integration.');
    } finally {
      setSummaryLoading(false);
    }
  };

  return (
    <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate(-1)}
            className="p-2 rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-xl font-bold text-slate-900">{meeting.title}</h1>
              <StatusBadge status={meeting.status} pulse={meeting.status === 'ongoing'} />
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {formatDate(meeting.startTime)} • {formatTime(meeting.startTime)} (
              {formatDuration(meeting.durationMinutes)})
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {meeting.status === 'ongoing' && (
            <button
              onClick={() => navigate(`/meetings/${encodeURIComponent(meeting.id)}/live`)}
              className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-xl cursor-pointer"
            >
              Open Live Workspace
            </button>
          )}
          {meeting.meetLink && (
            <a
              href={meeting.meetLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl"
            >
              <span>Google Meet</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>

            <div className="flex gap-1 overflow-x-auto border-b border-slate-200">
        {TABS.map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
              activeTab === tab
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

            <div className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-2xs">
        {activeTab === 'Overview' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
            <div className="space-y-3">
              <h2 className="font-semibold text-slate-900">Meeting Information</h2>
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between py-1.5 border-b border-slate-100">
                  <dt className="text-slate-500">Organizer</dt>
                  <dd className="font-medium text-slate-900">{meeting.organizer}</dd>
                </div>
                <div className="flex justify-between py-1.5 border-b border-slate-100">
                  <dt className="text-slate-500">Language</dt>
                  <dd className="font-medium text-slate-900">{meeting.language}</dd>
                </div>
                <div className="flex justify-between py-1.5 border-b border-slate-100">
                  <dt className="text-slate-500">Transcript Status</dt>
                  <dd>
                    <StatusBadge
                      status={segments.length > 0 ? 'completed' : meeting.transcriptionStatus}
                      label={
                        transcriptLoading
                          ? 'Loading...'
                          : segments.length > 0
                            ? `${segments.length} segments saved`
                            : 'No saved segments'
                      }
                    />
                  </dd>
                </div>
                <div className="flex justify-between py-1.5 border-b border-slate-100">
                  <dt className="text-slate-500">Recording Status</dt>
                  <dd>
                    <StatusBadge status={meeting.recordingStatus} />
                  </dd>
                </div>
                {meeting.source === 'meet_api' && (
                  <div className="flex justify-between py-1.5 border-b border-slate-100">
                    <dt className="text-slate-500">Source</dt>
                    <dd className="font-medium text-blue-700">Google Meet REST API</dd>
                  </div>
                )}
                {meeting.conferenceId && (
                  <div className="flex justify-between py-1.5 border-b border-slate-100">
                    <dt className="text-slate-500">Conference ID</dt>
                    <dd className="font-mono text-slate-800">{meeting.conferenceId}</dd>
                  </div>
                )}
                {attendanceData && (
                  <>
                    <div className="flex justify-between py-1.5 border-b border-slate-100">
                      <dt className="text-slate-500">Whole Meeting Duration</dt>
                      <dd className="font-semibold text-slate-900">
                        {formatDurationDetailed(attendanceData.meeting_duration_seconds)}
                      </dd>
                    </div>
                    <div className="flex justify-between py-1.5 border-b border-slate-100">
                      <dt className="text-slate-500">Actual Start</dt>
                      <dd className="font-medium text-slate-900">
                        {attendanceData.meeting_start ? `${formatDate(attendanceData.meeting_start)} • ${formatTime(attendanceData.meeting_start)}` : '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between py-1.5 border-b border-slate-100">
                      <dt className="text-slate-500">Actual End</dt>
                      <dd className="font-medium text-slate-900">
                        {attendanceData.meeting_end ? `${formatDate(attendanceData.meeting_end)} • ${formatTime(attendanceData.meeting_end)}` : 'Ongoing'}
                      </dd>
                    </div>
                    <div className="flex justify-between py-1.5 border-b border-slate-100">
                      <dt className="text-slate-500">Total Participants</dt>
                      <dd className="font-semibold text-slate-900">{attendanceData.total_participants ?? 0}</dd>
                    </div>
                  </>
                )}
              </dl>
            </div>
          </div>
        )}

        {(activeTab === 'Participants' || activeTab === 'Attendance') && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                {activeTab === 'Attendance' ? 'Attendance & Session Records' : 'Participants'}
              </h2>
              {attendanceData && (
                <span className="text-xs text-slate-500">
                  Meeting Status: <strong className="text-slate-800">{attendanceData.meeting_status}</strong>
                </span>
              )}
            </div>

            {attendanceData && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                  <p className="text-[11px] text-slate-500">Whole Meeting Duration</p>
                  <p className="text-base font-bold text-slate-900 mt-0.5">
                    {formatDurationDetailed(attendanceData.meeting_duration_seconds)}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                  <p className="text-[11px] text-slate-500">Total Participants</p>
                  <p className="text-base font-bold text-slate-900 mt-0.5">
                    {attendanceData.total_participants ?? 0}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                  <p className="text-[11px] text-slate-500">Meeting Start</p>
                  <p className="text-sm font-semibold text-slate-900 mt-0.5">
                    {formatTime(attendanceData.meeting_start)}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                  <p className="text-[11px] text-slate-500">Meeting End</p>
                  <p className="text-sm font-semibold text-slate-900 mt-0.5">
                    {attendanceData.meeting_end ? formatTime(attendanceData.meeting_end) : 'Ongoing'}
                  </p>
                </div>
              </div>
            )}

            {attendanceLoading ? (
              <p className="text-xs text-slate-500">Loading attendance from Google Meet API...</p>
            ) : attendanceError ? (
              <p className="text-xs text-red-600">{attendanceError}</p>
            ) : attendanceData?.participants?.length > 0 ? (
              <div className="space-y-4">
                {attendanceData.participants.map((p, idx) => (
                  <div
                    key={p.participant_id || idx}
                    className="rounded-xl border border-slate-200/80 overflow-hidden"
                  >
                    <div className="p-4 bg-slate-50/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-semibold text-slate-900">
                            {p.display_name || 'Participant'}
                          </p>
                          <StatusBadge status={p.ongoing_sessions > 0 ? 'ongoing' : 'completed'} />
                        </div>
                        <p className="text-xs text-slate-500">
                          {p.participant_type} • Joined{' '}
                          <strong className="text-slate-800">{p.total_join_count ?? 0}</strong>{' '}
                          {(p.total_join_count ?? 0) === 1 ? 'time' : 'times'}
                        </p>
                      </div>

                      <div className="text-left sm:text-right text-xs space-y-0.5">
                        <p className="font-semibold text-slate-900">
                          Total Time: {formatDurationDetailed(p.total_duration_seconds)}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          First join: {formatTime(p.first_join_time)} • Last leave:{' '}
                          {p.last_leave_time ? formatTime(p.last_leave_time) : 'Present'}
                        </p>
                      </div>
                    </div>

                    {Array.isArray(p.sessions) && p.sessions.length > 0 && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-white border-y border-slate-100 text-[11px] text-slate-500 uppercase tracking-wider">
                            <tr>
                              <th className="py-2 px-4 font-medium">Session #</th>
                              <th className="py-2 px-4 font-medium">Joined At</th>
                              <th className="py-2 px-4 font-medium">Left At</th>
                              <th className="py-2 px-4 font-medium">Duration</th>
                              <th className="py-2 px-4 font-medium">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 bg-white">
                            {p.sessions.map((s, sIdx) => (
                              <tr key={s.session_id || sIdx}>
                                <td className="py-2 px-4 text-slate-500">#{sIdx + 1}</td>
                                <td className="py-2 px-4 font-mono text-slate-800">
                                  {s.join_time ? `${formatDate(s.join_time)} ${formatTime(s.join_time)}` : '—'}
                                </td>
                                <td className="py-2 px-4 font-mono text-slate-800">
                                  {s.leave_time ? `${formatDate(s.leave_time)} ${formatTime(s.leave_time)}` : 'Present'}
                                </td>
                                <td className="py-2 px-4 font-medium text-slate-900">
                                  {formatDurationDetailed(s.duration_seconds)}
                                </td>
                                <td className="py-2 px-4">
                                  <StatusBadge
                                    status={s.status === 'Ongoing' ? 'ongoing' : 'completed'}
                                    label={s.status}
                                  />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : meeting.participants.length === 0 ? (
              <p className="text-xs text-slate-500">No participant records available.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {meeting.participants.map((p, idx) => (
                  <div key={idx} className="py-3 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-medium text-slate-900">{p.name}</p>
                      <p className="text-slate-500">{p.email}</p>
                    </div>
                    <div className="text-right space-y-1">
                      <StatusBadge status={p.status || 'invited'} />
                      {p.joinTime && (
                        <p className="text-[11px] text-slate-400">
                          {formatTime(p.joinTime)} {p.leaveTime ? `– ${formatTime(p.leaveTime)}` : '– Present'}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'Recording' && (
          <div className="space-y-3 text-center py-8">
            <p className="text-sm font-medium text-slate-700">
              {meeting.recordingStatus === 'completed'
                ? 'Recording file is ready for playback when connected to backend storage.'
                : 'No recording available yet.'}
            </p>
            <p className="text-xs text-slate-500">
              Recording playback and download are served from your FastAPI backend.
            </p>
          </div>
        )}

        {activeTab === 'Transcript' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-500">
                <span className="font-medium text-slate-700">Full saved transcript</span>
                {' — '}
                {transcriptLoading
                  ? 'loading...'
                  : `showing ${visibleSegments.length} of ${segments.length} segments`}
                {!transcriptLoading && (
                  <>
                    {' for meeting ID '}
                    <span className="font-mono">{transcriptMeetingId}</span>
                  </>
                )}
                {transcriptTruncated &&
                  ' — backend returned its 2000-segment limit, older segments may be missing.'}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search transcript..."
                    className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                  />
                </div>
                <button
                  onClick={loadTranscript}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 text-slate-700 rounded-lg cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${transcriptLoading ? 'animate-spin' : ''}`} />
                  <span>Reload</span>
                </button>
                <button
                  onClick={() =>
                    transcriptService.downloadTranscriptText(meeting.title, segments, speakerMappings)
                  }
                  disabled={segments.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg disabled:opacity-40 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>TXT</span>
                </button>
                <button
                  onClick={() =>
                    transcriptService.downloadTranscriptJson(
                      meeting.title,
                      transcriptMeetingId,
                      segments,
                      speakerMappings
                    )
                  }
                  disabled={segments.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 text-slate-700 rounded-lg disabled:opacity-40 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>JSON</span>
                </button>
              </div>
            </div>

            {!knownMeeting && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
                Meeting metadata is not loaded, so this page shows the saved transcript for the
                meeting ID in the URL.
              </div>
            )}

            {transcriptLoading ? (
              <p className="text-xs text-slate-500">Loading saved transcript...</p>
            ) : transcriptError ? (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 space-y-2">
                <p>{transcriptError}</p>
                <button
                  onClick={loadTranscript}
                  className="px-3 py-1.5 bg-white border border-red-200 rounded-lg cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : (
              <TranscriptSegments
                segments={visibleSegments}
                mappings={speakerMappings}
                emptyText={
                  segments.length === 0
                    ? `No saved transcript segments found for meeting ID ${transcriptTriedIds.join(' or ') || id}. If this meeting was recorded, the recording session may have been started under a different meeting ID, or no audio was captured.`
                    : 'No segments match your search.'
                }
              />
            )}

            <SpeakerMappingPanel
              meetingId={transcriptMeetingId}
              segments={segments}
              participants={meeting.participants}
              mappings={speakerMappings}
              onMappingsChange={setSpeakerMappings}
              onMappingApplied={handleMappingApplied}
            />
          </div>
        )}

        {activeTab === 'AI Summary' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-600" />
                <span>Gemini AI Meeting Summary</span>
              </h2>
              {summary ? (
                <button
                  onClick={() => handleGenerateSummary(true)}
                  disabled={summaryLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${summaryLoading ? 'animate-spin' : ''}`} />
                  <span>Regenerate Summary</span>
                </button>
              ) : (
                <button
                  onClick={() => handleGenerateSummary(false)}
                  disabled={summaryLoading}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-xl cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{summaryLoading ? 'Summarizing...' : 'Summarize Meeting'}</span>
                </button>
              )}
            </div>

            {summaryError && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
                {summaryError}
              </div>
            )}

            {summary ? (
              <div className="space-y-4 text-xs">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                  <div className="flex items-center justify-between mb-1">
                    <p className="font-semibold text-slate-900">Overview</p>
                    {summary.model_used && (
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-500">
                        {summary.model_used}
                      </span>
                    )}
                  </div>
                  <p className="text-slate-600">{summary.overview || summary.summary}</p>
                  {summary.detailed_summary && (
                    <p className="text-slate-600 mt-2 leading-relaxed">{summary.detailed_summary}</p>
                  )}
                </div>

                {(summary.topics || summary.key_discussion_points)?.length > 0 && (
                  <div>
                    <p className="font-semibold text-slate-900 mb-1">Topics Discussed</p>
                    <ul className="list-disc pl-5 space-y-1 text-slate-600">
                      {(summary.topics || summary.key_discussion_points).map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {summary.decisions?.length > 0 && (
                  <div>
                    <p className="font-semibold text-slate-900 mb-1">Decisions Made</p>
                    <ul className="list-disc pl-5 space-y-1 text-slate-600">
                      {summary.decisions.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {summary.action_items?.length > 0 && (
                  <div>
                    <p className="font-semibold text-slate-900 mb-1">Action Items</p>
                    <div className="space-y-1.5">
                      {summary.action_items.map((ai, i) =>
                        typeof ai === 'string' ? (
                          <div key={i} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 text-slate-700">
                            {ai}
                          </div>
                        ) : (
                          <div key={i} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-slate-800 font-medium">{ai.item}</span>
                            <span className="text-[11px] text-slate-500">
                              Owner: <strong>{ai.owner || 'Not specified'}</strong> • Deadline: <strong>{ai.deadline || 'Not specified'}</strong>
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  </div>
                )}

                {(summary.unresolved_questions || summary.important_questions)?.length > 0 && (
                  <div>
                    <p className="font-semibold text-slate-900 mb-1">Unresolved Questions</p>
                    <ul className="list-disc pl-5 space-y-1 text-slate-600">
                      {(summary.unresolved_questions || summary.important_questions).map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {summary.speaker_contributions?.length > 0 && (
                  <div>
                    <p className="font-semibold text-slate-900 mb-1">Speaker-wise Contributions</p>
                    <div className="space-y-1.5">
                      {summary.speaker_contributions.map((sc, idx) => (
                        <div key={sc.speaker_id || sc.speaker || idx} className="p-2.5 rounded-lg bg-blue-50/60 border border-blue-100 text-slate-700">
                          <strong className="text-blue-800">{sc.speaker || sc.speaker_id}:</strong>{' '}
                          {sc.summary || `${sc.segment_count} segment(s)`}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : !summaryError ? (
              <p className="text-xs text-slate-500">
                Click Summarize Meeting to generate a structured summary directly from the
                finalized meeting transcript.
              </p>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
