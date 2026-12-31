import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Video,
  Calendar,
  Clock,
  FileText,
  ExternalLink,
  Search,
  CheckCircle2,
  RefreshCw,
  Users,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useMeetings } from '../context/MeetingContext';
import { StatusBadge } from '../components/StatusBadge';
import { getGreeting, formatDate, formatTime, formatDuration } from '../utils/formatters';

const PAGE_SIZE = 5;

export function DashboardPage() {
  const { user, calendarSyncStatus } = useAuth();
  const {
    meetings,
    conferences,
    ongoingMeetings,
    upcomingMeetings,
    completedMeetings,
    isLoading,
    error,
    refreshMeetings,
  } = useMeetings();
  const navigate = useNavigate();

  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('all');
  const [page, setPage] = useState(1);

  const totalDurationMins = useMemo(
    () => completedMeetings.reduce((acc, m) => acc + (m.durationMinutes || 0), 0),
    [completedMeetings]
  );

  const transcriptsCount = useMemo(
    () => meetings.filter((m) => m.transcriptAvailable).length,
    [meetings]
  );

  const filteredRecent = useMemo(() => {
    return completedMeetings.filter((m) => {
      const matchesSearch = m.title.toLowerCase().includes(search.toLowerCase());
      const matchesFilter =
        filterStatus === 'all' ||
        (filterStatus === 'with_transcript' && m.transcriptAvailable) ||
        (filterStatus === 'with_summary' && m.summaryAvailable);
      return matchesSearch && matchesFilter;
    });
  }, [completedMeetings, search, filterStatus]);

  const totalPages = Math.max(1, Math.ceil(filteredRecent.length / PAGE_SIZE));
  const paginatedRecent = filteredRecent.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const stats = [
    { label: 'Total Meetings', value: meetings.length, icon: Video },
    { label: 'Upcoming Meetings', value: upcomingMeetings.length, icon: Calendar },
    { label: 'Ongoing Meetings', value: ongoingMeetings.length, icon: Clock },
    { label: 'Completed Meetings', value: completedMeetings.length, icon: CheckCircle2 },
    { label: 'Total Recording Duration', value: formatDuration(totalDurationMins), icon: Clock },
    { label: 'Transcripts Available', value: transcriptsCount, icon: FileText },
  ];

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            {getGreeting()}, {user?.name?.split(' ')[0] || 'there'}
          </h1>
          <div className="flex flex-wrap items-center gap-2 mt-1 text-sm text-slate-500">
            <span>{user?.email || 'No Google account connected'}</span>
            <span>•</span>
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 px-2.5 py-0.5 rounded-full">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  calendarSyncStatus === 'synced' || calendarSyncStatus === 'connected'
                    ? 'bg-emerald-500'
                    : 'bg-amber-500'
                }`}
              />
              Calendar: {calendarSyncStatus}
            </span>
          </div>
        </div>

        <button
          onClick={refreshMeetings}
          disabled={isLoading}
          className="inline-flex items-center gap-2 px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-sm font-medium rounded-xl shadow-2xs transition-colors self-start cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Sync Calendar</span>
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Statistics */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs"
            >
              <div className="flex items-center justify-between text-slate-400 mb-2">
                <Icon className="w-4 h-4" />
              </div>
              <p className="text-2xl font-bold text-slate-900">{stat.value}</p>
              <p className="text-xs text-slate-500 mt-0.5">{stat.label}</p>
            </div>
          );
        })}
      </div>

      {/* A. Ongoing Meetings */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <span>Ongoing Meetings</span>
            {ongoingMeetings.length > 0 && (
              <StatusBadge status="ongoing" label={`${ongoingMeetings.length} Live`} pulse />
            )}
          </h2>
        </div>

        {ongoingMeetings.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200/80 p-6 text-center text-sm text-slate-500">
            No meetings are currently in progress.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {ongoingMeetings.map((m) => (
              <div
                key={m.id}
                className="bg-white rounded-2xl border-2 border-blue-200 p-5 shadow-sm flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="text-base font-semibold text-slate-900">{m.title}</h3>
                    <StatusBadge status="ongoing" pulse />
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" />
                      Started {formatTime(m.startTime)} ({formatDuration(m.durationMinutes)})
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Users className="w-3.5 h-3.5" />
                      {m.participants.length} participants
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
                  <div className="flex flex-wrap gap-2">
                    <StatusBadge
                      status={m.recordingStatus}
                      label={`Rec: ${m.recordingStatus === 'active' ? 'Active' : 'Waiting Audio'}`}
                    />
                    <StatusBadge
                      status={m.transcriptionStatus}
                      label={`Live STT: ${m.transcriptionStatus === 'active' ? 'Active' : 'Waiting Audio'}`}
                    />
                  </div>
                  <button
                    onClick={() => navigate(`/meetings/${encodeURIComponent(m.id)}/live`)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-xl transition-colors cursor-pointer"
                  >
                    <span>Open Meeting</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* B. Upcoming Meetings */}
      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Upcoming Meetings</h2>
        {upcomingMeetings.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200/80 p-6 text-center text-sm text-slate-500">
            No upcoming Google Meet sessions found on your calendar.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {upcomingMeetings.map((m) => (
              <div
                key={m.id}
                className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-2xs flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h3
                      onClick={() => navigate(`/meetings/${encodeURIComponent(m.id)}`)}
                      className="text-sm font-semibold text-slate-900 hover:text-blue-600 cursor-pointer"
                    >
                      {m.title}
                    </h3>
                    <StatusBadge status="upcoming" />
                  </div>
                  <div className="text-xs text-slate-500 space-y-1">
                    <p>
                      {formatDate(m.startTime)} • {formatTime(m.startTime)} (
                      {formatDuration(m.durationMinutes)})
                    </p>
                    <p className="truncate">Organizer: {m.organizer}</p>
                    <p>{m.participants.length} participants</p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100">
                  {m.meetLink ? (
                    <a
                      href={m.meetLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700"
                    >
                      <span>Google Meet</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  ) : (
                    <span className="text-xs text-slate-400">No Meet link</span>
                  )}
                  <button
                    onClick={() => {
                      if (m.meetLink) window.open(m.meetLink, '_blank', 'noopener,noreferrer');
                      navigate(`/meetings/${encodeURIComponent(m.id)}/live`);
                    }}
                    className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer"
                  >
                    Join Meeting
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* C. Recent Meetings */}
      <section className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">
            Recent Meetings ({completedMeetings.length})
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search recent meetings..."
                className="pl-9 pr-3 py-1.5 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
            </div>
            <select
              value={filterStatus}
              onChange={(e) => {
                setFilterStatus(e.target.value);
                setPage(1);
              }}
              className="px-3 py-1.5 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none"
            >
              <option value="all">All Completed</option>
              <option value="with_transcript">Transcript Available</option>
              <option value="with_summary">Summary Available</option>
            </select>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden">
          {paginatedRecent.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No completed meetings match your filter.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {paginatedRecent.map((m) => (
                <div
                  key={m.id}
                  className="p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">{m.title}</h3>
                      {m.conferenceId && (
                        <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                          Meet Attendance
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                      <span>{formatDate(m.startTime)}</span>
                      <span>•</span>
                      <span>{formatTime(m.startTime)}</span>
                      <span>•</span>
                      <span>{formatDuration(m.durationMinutes)}</span>
                      <span>•</span>
                      <span className={m.transcriptAvailable ? 'text-emerald-700 font-medium' : 'text-slate-400'}>
                        {m.transcriptAvailable ? 'Transcript Ready' : 'No Transcript'}
                      </span>
                      <span>•</span>
                      <span className={m.summaryAvailable ? 'text-blue-700 font-medium' : 'text-slate-400'}>
                        {m.summaryAvailable ? 'Summary Ready' : 'No Summary'}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 self-start sm:self-center">
                    {m.conferenceId && (
                      <button
                        onClick={() => navigate(`/meetings/${encodeURIComponent(m.id)}?tab=Attendance`)}
                        className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors cursor-pointer"
                      >
                        Attendance
                      </button>
                    )}
                    <button
                      onClick={() => navigate(`/meetings/${encodeURIComponent(m.id)}`)}
                      className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                    >
                      View Details
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {totalPages > 1 && (
            <div className="px-6 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
              <span>
                Page {page} of {totalPages}
              </span>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1}
                  className="p-1.5 rounded-lg hover:bg-slate-200 disabled:opacity-40"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page === totalPages}
                  className="p-1.5 rounded-lg hover:bg-slate-200 disabled:opacity-40"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* D. Google Meet REST API Conferences (Attendance & Sessions) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">
            Google Meet Conferences ({conferences.length})
          </h2>
          <span className="text-xs text-slate-500">From Meet REST API</span>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden">
          {conferences.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              No Google Meet conference records returned by the Meet REST API.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {conferences.slice(0, 10).map((c) => (
                <div
                  key={c.id}
                  className="p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">{c.title}</h3>
                      <StatusBadge status={c.status} pulse={c.status === 'ongoing'} />
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                      <span>{formatDate(c.startTime)}</span>
                      <span>•</span>
                      <span>
                        {formatTime(c.startTime)} – {c.endTime ? formatTime(c.endTime) : 'Ongoing'}
                      </span>
                      <span>•</span>
                      <span>{formatDuration(c.durationMinutes)}</span>
                      <span>•</span>
                      <span className="font-mono text-[11px] text-slate-400">{c.conferenceId}</span>
                    </div>
                  </div>
                  <button
                    onClick={() => navigate(`/meetings/${encodeURIComponent(c.id)}?tab=Attendance`)}
                    className="px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors self-start sm:self-center cursor-pointer"
                  >
                    View Attendance & Sessions
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
