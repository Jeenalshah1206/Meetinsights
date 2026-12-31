import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sparkles, Calendar, FileText, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function LoginPage() {
  const { isAuthenticated, loginWithGoogle } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (isAuthenticated) {
      navigate('/dashboard', { replace: true });
    }
  }, [isAuthenticated, navigate]);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-5xl w-full mx-auto grid grid-cols-1 lg:grid-cols-2 gap-10 items-center">
                <div className="space-y-6">
          <div className="inline-flex items-center gap-2.5 px-3 py-1.5 rounded-full bg-white border border-slate-200 shadow-2xs">
            <div className="w-6 h-6 rounded-lg bg-slate-900 text-white flex items-center justify-center">
              <Sparkles className="w-3.5 h-3.5" />
            </div>
            <span className="text-xs font-semibold text-slate-800 tracking-tight">
              MeetInsight AI
            </span>
          </div>

          <h1 className="text-3xl sm:text-4xl font-bold text-slate-900 tracking-tight leading-tight">
            Meeting intelligence connected directly to your Google Workspace.
          </h1>

          <p className="text-base text-slate-600 leading-relaxed">
            Discover your scheduled Google Meet sessions, join from anywhere, and access
            account-associated transcripts, attendance records, and Gemini AI summaries in one
            calm workspace.
          </p>

          <div className="space-y-3 pt-2">
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mt-0.5">
                <Calendar className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Google Calendar Sync</h3>
                <p className="text-xs text-slate-500">
                  Automatically surfaces upcoming, ongoing, and past Google Meet meetings.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mt-0.5">
                <FileText className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Live & Finalized Transcripts</h3>
                <p className="text-xs text-slate-500">
                  Supports English, Hindi, and Hinglish when an authorized audio capture source is connected.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mt-0.5">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Account-Scoped Intelligence</h3>
                <p className="text-xs text-slate-500">
                  Every meeting, transcript, and summary remains tied to your authenticated Gmail account.
                </p>
              </div>
            </div>
          </div>
        </div>

                <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-8 space-y-6">
          <div className="space-y-1.5">
            <h2 className="text-xl font-semibold text-slate-900">Sign in to MeetInsight AI</h2>
            <p className="text-sm text-slate-500">
              Connect your Google account to sync your calendar and meetings.
            </p>
          </div>

          <button
            onClick={loginWithGoogle}
            className="w-full flex items-center justify-center gap-3 px-4 py-3 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-xl shadow-2xs transition-colors cursor-pointer"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27c3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10c5.35 0 9.25-3.67 9.25-9.09c0-1.15-.15-1.81-.15-1.81Z"
              />
            </svg>
            <span>Continue with Google</span>
          </button>

          <p className="text-[11px] text-slate-400 text-center leading-relaxed">
            Google OAuth is handled securely by your FastAPI backend. No credentials or API keys
            are stored in the browser.
          </p>
        </div>
      </div>
    </div>
  );
}
