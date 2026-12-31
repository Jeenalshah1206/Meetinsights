import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { authService } from '../services/authService';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [calendarSyncStatus, setCalendarSyncStatus] = useState('unknown');
  const [isLoading, setIsLoading] = useState(true);

  const refreshAuth = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await authService.getStatus();
      if (data && (data.authenticated || data.connected)) {
        setUser({
          name: data.name || data.email?.split('@')[0] || 'Google User',
          email: data.email || '',
          picture: data.picture || null,
        });
        setIsAuthenticated(true);
        setCalendarSyncStatus(data.calendar_synced ? 'synced' : 'connected');
      } else {
        setUser(null);
        setIsAuthenticated(false);
        setCalendarSyncStatus('disconnected');
      }
    } catch {
      setUser(null);
      setIsAuthenticated(false);
      setCalendarSyncStatus('offline');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshAuth();
  }, [refreshAuth]);

  const loginWithGoogle = () => {
    window.location.href = authService.getGoogleLoginUrl();
  };

  const logout = () => {
    setUser(null);
    setIsAuthenticated(false);
    setCalendarSyncStatus('disconnected');
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated,
        calendarSyncStatus,
        isLoading,
        loginWithGoogle,
        logout,
        refreshAuth,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
