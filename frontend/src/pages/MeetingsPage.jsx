import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Video, ExternalLink } from 'lucide-react';
import { useMeetings } from '../context/MeetingContext';
import { StatusBadge } from '../components/StatusBadge';
import { formatDate, formatTime, formatDuration } from '../utils/formatters';

export function MeetingsPage() {
  const { meetings, isLoading } = useMeetings();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const filtered = useMemo(() => {
    return meetings.filter((m) => {
      const matchSearch = m.title.toLowerCase().includes(search.toLowerCase());
      const matchStatus = statusFilter === 'all' || m.status === statusFilter;
      return matchSearch && matchStatus;
    });
  }, [meetings, search, statusFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Meetings</h1>
          <p className="text-sm text-slate-500">All ongoing, upcoming, and completed meetings</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-1.5 text-sm bg-white border border-slate-200 rounded-xl"
          >
            <option value="all">All Statuses</option>
            <option value="ongoing">Ongoing</option>
            <option value="upcoming">Upcoming</option>
            <option value="completed">Completed</option>
          </select>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden">
        {isLoading ? (
          <div className="p-10 text-center text-sm text-slate-500">Loading meetings...</div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">No meetings found.</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filtered.map((m) => (
              <div
                key={m.id}
                className="p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2.5">
                    <Video className="w-4 h-4 text-slate-400 shrink-0" />
                    <h3 className="text-sm font-semibold text-slate-900">{m.title}</h3>
                    <StatusBadge status={m.status} pulse={m.status === 'ongoing'} />
                  </div>
                  <p className="text-xs text-slate-500 pl-6">
                    {formatDate(m.startTime)} • {formatTime(m.startTime)} ({formatDuration(m.durationMinutes)})
                  </p>
                </div>

                <div className="flex items-center gap-2 pl-6 sm:pl-0">
                  {m.meetLink && (
                    <a
                      href={m.meetLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-2 text-slate-500 hover:text-blue-600 rounded-lg hover:bg-slate-100"
                      title="Open Google Meet"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  )}
                  <button
                    onClick={() =>
                      navigate(
                        m.status === 'ongoing'
                          ? `/meetings/${encodeURIComponent(m.id)}/live`
                          : `/meetings/${encodeURIComponent(m.id)}`
                      )
                    }
                    className="px-3.5 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer"
                  >
                    {m.status === 'ongoing' ? 'Open Live' : 'View Details'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
