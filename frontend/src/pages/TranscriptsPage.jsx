import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, FileText, Download, ExternalLink } from 'lucide-react';
import { useMeetings } from '../context/MeetingContext';
import { StatusBadge } from '../components/StatusBadge';
import { TranscriptSegments } from '../components/TranscriptSegments';
import { transcriptService } from '../services/transcriptService';
import { segmentMatchesSearch } from '../utils/transcript';
import { formatDate } from '../utils/formatters';

export function TranscriptsPage() {
  const { meetings, isLoading, error } = useMeetings();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [loaded, setLoaded] = useState({});
  const [loadingId, setLoadingId] = useState(null);
  const [loadErrors, setLoadErrors] = useState({});
  const [segmentSearch, setSegmentSearch] = useState('');

  const visibleMeetings = useMemo(
    () => meetings.filter((m) => m.title.toLowerCase().includes(search.toLowerCase())),
    [meetings, search]
  );

  const loadTranscript = async (meeting) => {
    if (selectedId === meeting.id) {
      setSelectedId(null);
      return;
    }
    setSelectedId(meeting.id);
    setSegmentSearch('');
    if (loaded[meeting.id]) return;
    setLoadingId(meeting.id);
    setLoadErrors((prev) => ({ ...prev, [meeting.id]: '' }));
    try {
      const result = await transcriptService.fetchFullTranscript([
        meeting.id,
        meeting.conferenceId,
      ]);
      setLoaded((prev) => ({ ...prev, [meeting.id]: result }));
    } catch (err) {
      setLoadErrors((prev) => ({
        ...prev,
        [meeting.id]: err.message || 'Could not load the saved transcript.',
      }));
    } finally {
      setLoadingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Transcripts</h1>
          <p className="text-sm text-slate-500">
            Select a meeting to load its full saved transcript
          </p>
        </div>
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search meetings..."
            className="pl-9 pr-3 py-1.5 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none"
          />
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden">
        {isLoading ? (
          <div className="p-10 text-center text-sm text-slate-500">Loading meetings...</div>
        ) : visibleMeetings.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No meetings found. Transcripts appear here once meetings sync from Google Calendar
            or Meet.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {visibleMeetings.map((t) => {
              const result = loaded[t.id];
              const isSelected = selectedId === t.id;
              const visibleSegments = result
                ? result.segments.filter((seg) => segmentMatchesSearch(seg, {}, segmentSearch))
                : [];
              return (
                <div key={t.id} className="p-4 sm:px-6 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2.5">
                        <FileText className="w-4 h-4 text-slate-400" />
                        <h3 className="text-sm font-semibold text-slate-900">{t.title}</h3>
                        <StatusBadge status={t.status} />
                        {result && (
                          <span className="text-[11px] text-slate-500">
                            {result.segments.length} saved segment
                            {result.segments.length === 1 ? '' : 's'}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 pl-6">{formatDate(t.startTime)}</p>
                    </div>
                    <div className="flex items-center gap-2 self-start sm:self-center">
                      <button
                        onClick={() => loadTranscript(t)}
                        className="px-3.5 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer"
                      >
                        {loadingId === t.id
                          ? 'Loading...'
                          : isSelected
                            ? 'Hide Transcript'
                            : 'Load Full Transcript'}
                      </button>
                      <button
                        onClick={() =>
                          navigate(`/meetings/${encodeURIComponent(t.id)}?tab=Transcript`)
                        }
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg cursor-pointer"
                      >
                        <span>Open</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {isSelected && (
                    <div className="space-y-3 pl-0 sm:pl-6">
                      {loadingId === t.id ? (
                        <p className="text-xs text-slate-500">Loading saved transcript...</p>
                      ) : loadErrors[t.id] ? (
                        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                          {loadErrors[t.id]}
                        </div>
                      ) : result ? (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-[11px] text-slate-500">
                              Showing {visibleSegments.length} of {result.segments.length}{' '}
                              segments for meeting ID{' '}
                              <span className="font-mono">{result.meetingId}</span>
                              {result.possiblyTruncated &&
                                ' — backend returned its 2000-segment limit, older segments may be missing.'}
                            </p>
                            <div className="flex items-center gap-2">
                              <div className="relative">
                                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                                <input
                                  type="text"
                                  value={segmentSearch}
                                  onChange={(e) => setSegmentSearch(e.target.value)}
                                  placeholder="Search segments..."
                                  className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                                />
                              </div>
                              <button
                                onClick={() =>
                                  transcriptService.downloadTranscriptText(t.title, result.segments)
                                }
                                disabled={result.segments.length === 0}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg disabled:opacity-40 cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>TXT</span>
                              </button>
                              <button
                                onClick={() =>
                                  transcriptService.downloadTranscriptJson(
                                    t.title,
                                    result.meetingId,
                                    result.segments
                                  )
                                }
                                disabled={result.segments.length === 0}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 text-slate-700 rounded-lg disabled:opacity-40 cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>JSON</span>
                              </button>
                            </div>
                          </div>
                          <TranscriptSegments
                            segments={visibleSegments}
                            emptyText={
                              result.segments.length === 0
                                ? `No saved transcript segments found for meeting ID ${result.triedIds.join(' or ')}. If the meeting was recorded, the recording session may have been started under a different meeting ID.`
                                : 'No segments match your search.'
                            }
                          />
                        </>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
