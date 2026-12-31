import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search, ExternalLink, Users } from 'lucide-react';
import { useMeetings } from '../context/MeetingContext';
import { StatusBadge } from '../components/StatusBadge';
import { formatTime } from '../utils/formatters';

export function CalendarPage() {
  const { meetings, isLoading, error } = useMeetings();
  const navigate = useNavigate();

  const [view, setView] = useState('month'); // 'month' | 'week' | 'day'
  const [currentDate, setCurrentDate] = useState(new Date());
  const [search, setSearch] = useState('');

  const filteredMeetings = useMemo(() => {
    if (!search.trim()) return meetings;
    const q = search.toLowerCase();
    return meetings.filter((m) => m.title.toLowerCase().includes(q));
  }, [meetings, search]);

  const navigatePeriod = (dir) => {
    const next = new Date(currentDate);
    if (view === 'month') next.setMonth(next.getMonth() + dir);
    else if (view === 'week') next.setDate(next.getDate() + dir * 7);
    else next.setDate(next.getDate() + dir);
    setCurrentDate(next);
  };

  const monthDays = useMemo(() => {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    const firstDay = new Date(year, month, 1);
    const startOffset = firstDay.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < startOffset; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(year, month, d));
    return cells;
  }, [currentDate]);

  const getEventsForDate = (dateObj) => {
    if (!dateObj) return [];
    const target = dateObj.toDateString();
    return filteredMeetings.filter((m) => {
      if (!m.startTime) return false;
      return new Date(m.startTime).toDateString() === target;
    });
  };

  const periodLabel =
    view === 'month'
      ? currentDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
      : view === 'week'
      ? `Week of ${currentDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
      : currentDate.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Google Calendar</h1>
          <p className="text-sm text-slate-500">
            Meetings synced from your authenticated Google account
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search meetings..."
              className="pl-9 pr-3 py-1.5 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            />
          </div>

          <div className="inline-flex rounded-xl bg-white border border-slate-200 p-0.5">
            {['month', 'week', 'day'].map((v) => (
              <button
                key={v}
                onClick={() => setView(v)}
                className={`px-3 py-1 text-xs font-medium rounded-lg capitalize transition-colors cursor-pointer ${
                  view === v ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {v}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Navigation Bar */}
      <div className="flex items-center justify-between bg-white rounded-2xl border border-slate-200/80 px-4 py-3 shadow-2xs">
        <div className="flex items-center gap-2">
          <button
            onClick={() => navigatePeriod(-1)}
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
            aria-label="Previous"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            onClick={() => setCurrentDate(new Date())}
            className="px-3 py-1 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg cursor-pointer"
          >
            Today
          </button>
          <button
            onClick={() => navigatePeriod(1)}
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
            aria-label="Next"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
        <h2 className="text-sm font-semibold text-slate-900">{periodLabel}</h2>
        <div className="w-16" />
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}

      {isLoading ? (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-12 text-center text-sm text-slate-500">
          Loading Google Calendar events...
        </div>
      ) : view === 'month' ? (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden">
          <div className="grid grid-cols-7 border-b border-slate-100 bg-slate-50 text-xs font-semibold text-slate-500 text-center py-2.5">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
              <div key={d}>{d}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 divide-x divide-y divide-slate-100">
            {monthDays.map((dateObj, idx) => {
              const events = getEventsForDate(dateObj);
              const isToday = dateObj && dateObj.toDateString() === new Date().toDateString();
              return (
                <div key={idx} className="min-h-[110px] p-2 bg-white">
                  {dateObj && (
                    <>
                      <span
                        className={`inline-flex items-center justify-center w-6 h-6 text-xs rounded-full ${
                          isToday ? 'bg-blue-600 text-white font-semibold' : 'text-slate-600'
                        }`}
                      >
                        {dateObj.getDate()}
                      </span>
                      <div className="mt-1 space-y-1">
                        {events.map((ev) => (
                          <button
                            key={ev.id}
                            onClick={() => navigate(`/meetings/${encodeURIComponent(ev.id)}`)}
                            className="w-full text-left px-2 py-1 rounded-lg bg-slate-50 hover:bg-blue-50 border border-slate-200/80 text-[11px] truncate block cursor-pointer"
                          >
                            <span className="font-medium text-slate-900">{formatTime(ev.startTime)}</span>{' '}
                            <span className="text-slate-600">{ev.title}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredMeetings.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-10 text-center text-sm text-slate-500">
              No meetings found for this period.
            </div>
          ) : (
            filteredMeetings.map((ev) => (
              <div
                key={ev.id}
                onClick={() => navigate(`/meetings/${encodeURIComponent(ev.id)}`)}
                className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs hover:border-blue-300 transition-colors cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-sm font-semibold text-slate-900">{ev.title}</h3>
                    <StatusBadge status={ev.status} pulse={ev.status === 'ongoing'} />
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                    <span>
                      {formatTime(ev.startTime)} – {formatTime(ev.endTime)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Users className="w-3.5 h-3.5" />
                      {ev.participants.length} participants
                    </span>
                  </div>
                </div>

                {ev.meetLink && (
                  <a
                    href={ev.meetLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700"
                  >
                    <span>Google Meet</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
