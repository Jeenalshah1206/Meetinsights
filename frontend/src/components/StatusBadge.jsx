const STATUS_STYLES = {
  ongoing: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  upcoming: 'bg-blue-50 text-blue-700 border-blue-200',
  completed: 'bg-slate-100 text-slate-700 border-slate-200',
  processing: 'bg-amber-50 text-amber-700 border-amber-200',
  waiting: 'bg-slate-100 text-slate-600 border-slate-200',
  waiting_audio_capture: 'bg-amber-50 text-amber-700 border-amber-200',
  not_started: 'bg-slate-100 text-slate-500 border-slate-200',
  failed: 'bg-red-50 text-red-700 border-red-200',
  disconnected: 'bg-red-50 text-red-700 border-red-200',
  reconnecting: 'bg-amber-50 text-amber-700 border-amber-200',
};

const STATUS_LABELS = {
  ongoing: 'Ongoing',
  active: 'Active',
  upcoming: 'Upcoming',
  completed: 'Completed',
  processing: 'Processing',
  waiting: 'Waiting',
  waiting_audio_capture: 'Waiting for Audio Capture',
  not_started: 'Not Started',
  failed: 'Failed',
  disconnected: 'Disconnected',
  reconnecting: 'Reconnecting',
};

export function StatusBadge({ status, label, pulse = false }) {
  const style = STATUS_STYLES[status] || STATUS_STYLES.waiting;
  const text = label || STATUS_LABELS[status] || status;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${style}`}
    >
      {pulse && (
        <span className="relative flex h-2 w-2">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
        </span>
      )}
      {text}
    </span>
  );
}
