import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, Video, ExternalLink, CheckCircle2, Loader2, AlertCircle, Radio } from 'lucide-react';
import { isValidMeetUrl, extractMeetCode } from '../utils/formatters';

const JOIN_STATES = [
  { id: 'validating', label: 'Validating meeting URL' },
  { id: 'opening', label: 'Opening Google Meet' },
  { id: 'waiting_audio', label: 'Waiting for authorized audio capture' },
  { id: 'connecting_stream', label: 'Connecting audio stream' },
  { id: 'initializing_gemini', label: 'Initializing Gemini Live transcription' },
  { id: 'recording_active', label: 'Recording active' },
  { id: 'transcription_active', label: 'Live transcription active' },
  { id: 'interrupted', label: 'Connection interrupted' },
  { id: 'reconnecting', label: 'Reconnecting' },
];

export function JoinMeetingModal({ isOpen, onClose, initialUrl = '', meetingId = null }) {
  const navigate = useNavigate();
  const [url, setUrl] = useState(initialUrl);
  const [currentState, setCurrentState] = useState(null);
  const [error, setError] = useState('');

  if (!isOpen) return null;

  const handleJoin = () => {
    setError('');
    setCurrentState('validating');

    if (!isValidMeetUrl(url)) {
      setError('Please enter a valid Google Meet URL (e.g., https://meet.google.com/abc-defg-hij).');
      setCurrentState(null);
      return;
    }

    setCurrentState('opening');
    window.open(url.trim(), '_blank', 'noopener,noreferrer');

    // Honest state: Google Meet opened; audio capture requires an authorized capture source
    setTimeout(() => {
      setCurrentState('waiting_audio');
    }, 600);
  };

  const handleOpenWorkspace = () => {
    const code = extractMeetCode(url) || 'custom';
    const targetId = meetingId || `live-${code}`;
    onClose();
    navigate(`/meetings/${encodeURIComponent(targetId)}/live`, {
      state: { meetUrl: url.trim() },
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-lg overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-slate-900 text-white flex items-center justify-center">
              <Video className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">Join Google Meet</h2>
              <p className="text-xs text-slate-500">Associate a meeting with your MeetInsight account</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div>
            <label htmlFor="meet-url" className="block text-sm font-medium text-slate-700 mb-1.5">
              Google Meet URL
            </label>
            <div className="flex gap-2">
              <input
                id="meet-url"
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://meet.google.com/abc-defg-hij"
                className="flex-1 px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
              <button
                onClick={handleJoin}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-xl transition-colors cursor-pointer"
              >
                <span>Join Meeting</span>
                <ExternalLink className="w-4 h-4" />
              </button>
            </div>
            {error && (
              <p className="mt-2 text-xs text-red-600 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                {error}
              </p>
            )}
          </div>

          <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Session Connection States
              </span>
              {currentState === 'waiting_audio' && (
                <span className="text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                  Audio Source Required
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-1.5">
              {JOIN_STATES.slice(0, 7).map((st, idx) => {
                const currentIdx = JOIN_STATES.findIndex((s) => s.id === currentState);
                const isDone = currentIdx > idx;
                const isCurrent = currentState === st.id;

                return (
                  <div
                    key={st.id}
                    className={`flex items-center gap-2.5 text-xs py-1 px-2 rounded-lg ${
                      isCurrent
                        ? 'bg-white border border-slate-200 text-slate-900 font-medium shadow-2xs'
                        : isDone
                        ? 'text-emerald-700'
                        : 'text-slate-400'
                    }`}
                  >
                    {isDone ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    ) : isCurrent ? (
                      <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" />
                    ) : (
                      <Radio className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                    )}
                    <span>{st.label}</span>
                  </div>
                );
              })}
            </div>

            <p className="text-[11px] text-slate-500 pt-1 leading-relaxed">
              Note: Opening Google Meet does not automatically capture raw audio. Recording and Gemini Live
              transcription activate only when an authorized audio capture source is connected.
            </p>
          </div>
        </div>

        <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-3">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 rounded-xl hover:bg-slate-200/60 transition-colors"
          >
            Close
          </button>
          <button
            onClick={handleOpenWorkspace}
            disabled={!isValidMeetUrl(url)}
            className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-xl transition-colors cursor-pointer"
          >
            Open Live Workspace
          </button>
        </div>
      </div>
    </div>
  );
}
