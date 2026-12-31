import { useState } from 'react';
import { RefreshCw, Shield, Sparkles, Sliders } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function SettingsPage() {
  const { user, calendarSyncStatus, loginWithGoogle } = useAuth();
  const [preferredLanguage, setPreferredLanguage] = useState('auto');
  const [autoScroll, setAutoScroll] = useState(true);
  const [notifications, setNotifications] = useState(true);

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Settings</h1>
        <p className="text-sm text-slate-500">
          Manage your Google account, AI transcription preferences, and workspace settings
        </p>
      </div>

      {/* Profile */}
      <section className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-2xs space-y-4">
        <h2 className="text-sm font-semibold text-slate-900">Profile</h2>
        <div className="flex items-center gap-4">
          {user?.picture ? (
            <img src={user.picture} alt={user.name} className="w-12 h-12 rounded-full object-cover" />
          ) : (
            <div className="w-12 h-12 rounded-full bg-blue-100 text-blue-700 font-semibold flex items-center justify-center">
              {(user?.name || 'U').charAt(0).toUpperCase()}
            </div>
          )}
          <div>
            <p className="text-sm font-semibold text-slate-900">{user?.name || 'User'}</p>
            <p className="text-xs text-slate-500">{user?.email || 'Not connected'}</p>
          </div>
        </div>
      </section>

      {/* Google Integration */}
      <section className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-2xs space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Shield className="w-4 h-4 text-blue-600" />
            <span>Google Integration</span>
          </h2>
          <button
            onClick={loginWithGoogle}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Reconnect Google Account</span>
          </button>
        </div>
        <div className="text-xs text-slate-600 space-y-1">
          <p>Connected Account: {user?.email || 'None'}</p>
          <p>Calendar Sync Status: {calendarSyncStatus}</p>
        </div>
      </section>

      {/* AI Settings */}
      <section className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-2xs space-y-4">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-blue-600" />
          <span>AI & Transcription Settings</span>
        </h2>
        <div className="space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-600">Preferred Spoken Language</span>
            <select
              value={preferredLanguage}
              onChange={(e) => setPreferredLanguage(e.target.value)}
              className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg"
            >
              <option value="auto">Auto-detect (English / Hindi / Hinglish)</option>
              <option value="en">English</option>
              <option value="hi">Hindi</option>
              <option value="hinglish">Hinglish</option>
            </select>
          </div>
          <p className="text-[11px] text-slate-400">
            Gemini API keys are managed securely on the backend and are never exposed in the frontend.
          </p>
        </div>
      </section>

      {/* Preferences */}
      <section className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-2xs space-y-4">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          <Sliders className="w-4 h-4 text-blue-600" />
          <span>Preferences</span>
        </h2>
        <div className="space-y-3 text-xs">
          <label className="flex items-center justify-between cursor-pointer">
            <span className="text-slate-700">Auto-scroll live transcript</span>
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="rounded border-slate-300"
            />
          </label>
          <label className="flex items-center justify-between cursor-pointer">
            <span className="text-slate-700">Meeting summary notifications</span>
            <input
              type="checkbox"
              checked={notifications}
              onChange={(e) => setNotifications(e.target.checked)}
              className="rounded border-slate-300"
            />
          </label>
        </div>
      </section>
    </div>
  );
}
