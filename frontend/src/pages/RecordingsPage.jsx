import { useState, useMemo } from 'react';
import { Search, Play, Download, Mic } from 'lucide-react';
import { useMeetings } from '../context/MeetingContext';
import { StatusBadge } from '../components/StatusBadge';
import { formatDate, formatDuration } from '../utils/formatters';

export function RecordingsPage() {
  const { meetings } = useMeetings();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const recordings = useMemo(() => {
    return meetings.filter((m) => {
      const matchSearch = m.title.toLowerCase().includes(search.toLowerCase());
      const matchStatus = statusFilter === 'all' || m.recordingStatus === statusFilter;
      return matchSearch && matchStatus;
    });
  }, [meetings, search, statusFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Recordings</h1>
          <p className="text-sm text-slate-500">Audio recordings associated with your meetings</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search recordings..."
              className="pl-9 pr-3 py-1.5 text-sm bg-white border border-slate-200 rounded-xl focus:outline-none"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-1.5 text-sm bg-white border border-slate-200 rounded-xl"
          >
            <option value="all">All Statuses</option>
            <option value="completed">Completed</option>
            <option value="waiting_audio_capture">Waiting Audio</option>
          </select>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden">
        {recordings.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">No recordings found.</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {recordings.map((rec) => (
              <div
                key={rec.id}
                className="p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2.5">
                    <Mic className="w-4 h-4 text-slate-400" />
                    <h3 className="text-sm font-semibold text-slate-900">{rec.title}</h3>
                    <StatusBadge status={rec.recordingStatus} />
                  </div>
                  <p className="text-xs text-slate-500 pl-6">
                    {formatDate(rec.startTime)} • {formatDuration(rec.durationMinutes)}
                  </p>
                </div>

                <div className="flex items-center gap-2 pl-6 sm:pl-0">
                  <button
                    disabled={rec.recordingStatus !== 'completed'}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-slate-700 rounded-lg cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Play</span>
                  </button>
                  <button
                    disabled={rec.recordingStatus !== 'completed'}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white rounded-lg cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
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
