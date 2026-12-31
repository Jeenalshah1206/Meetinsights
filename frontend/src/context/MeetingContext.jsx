import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { calendarService } from '../services/calendarService';
import { meetingService } from '../services/meetingService';
import { useAuth } from './AuthContext';

const MeetingContext = createContext(null);

function extractArray(payload, primaryKey) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload[primaryKey])) return payload[primaryKey];
  if (payload && Array.isArray(payload.meetings)) return payload.meetings;
  if (payload && Array.isArray(payload.events)) return payload.events;
  if (payload && Array.isArray(payload.conferences)) return payload.conferences;
  return [];
}

function normalizeEvent(evt, status) {
  const start = evt.start?.dateTime || evt.start?.date || evt.startTime || evt.start || null;
  const end = evt.end?.dateTime || evt.end?.date || evt.endTime || evt.end || null;
  let durationMinutes = evt.durationMinutes;
  if (!durationMinutes && start && end) {
    durationMinutes = Math.max(0, Math.round((new Date(end) - new Date(start)) / 60000));
  }
  const meetLink =
    evt.meet_link ||
    evt.hangoutLink ||
    evt.meetLink ||
    evt.conferenceData?.entryPoints?.find((ep) => ep?.uri?.includes('meet.google.com'))?.uri ||
    '';

  return {
    id: evt.event_id || evt.id || `evt-${Math.random().toString(36).slice(2, 9)}`,
    title: evt.title || evt.summary || 'Untitled Meeting',
    startTime: start,
    endTime: end,
    durationMinutes: durationMinutes ?? 30,
    status,
    source: 'calendar',
    conferenceId: evt.conferenceId || null,
    space: evt.space || null,
    organizer: evt.organizer?.email || (typeof evt.organizer === 'string' ? evt.organizer : '—'),
    meetLink,
    participants: (evt.attendees || evt.participants || []).map((p) => ({
      name: p.displayName || p.name || p.email?.split('@')[0] || 'Participant',
      email: p.email || '',
      joinTime: p.joinTime || null,
      leaveTime: p.leaveTime || null,
      status: p.responseStatus || p.status || (status === 'ongoing' ? 'active' : 'invited'),
    })),
    recordingStatus: evt.recordingStatus || 'waiting_audio_capture',
    transcriptionStatus: evt.transcriptionStatus || 'waiting_audio_capture',
    transcriptAvailable: Boolean(evt.transcriptAvailable),
    summaryAvailable: Boolean(evt.summaryAvailable),
    language: evt.language || 'English',
    speakerCount: evt.speakerCount || null,
  };
}

function normalizeConference(conf) {
  const fullName = conf.name || '';
  const conferenceId = fullName.includes('/') ? fullName.split('/').pop() : fullName || conf.id;
  const start = conf.startTime || null;
  const end = conf.endTime || null;
  const status = end ? 'completed' : 'ongoing';
  let durationMinutes = 0;
  if (start) {
    const endMs = end ? new Date(end).getTime() : Date.now();
    durationMinutes = Math.max(0, Math.round((endMs - new Date(start).getTime()) / 60000));
  }
  const spaceCode = conf.space ? conf.space.split('/').pop() : '';

  return {
    id: `conf-${conferenceId}`,
    conferenceId,
    space: conf.space || null,
    title: spaceCode ? `Google Meet (${spaceCode.slice(0, 8)})` : 'Google Meet Conference',
    startTime: start,
    endTime: end,
    durationMinutes,
    status,
    source: 'meet_api',
    organizer: 'Google Meet',
    meetLink: '',
    participants: [],
    recordingStatus: 'waiting_audio_capture',
    transcriptionStatus: 'waiting_audio_capture',
    transcriptAvailable: false,
    summaryAvailable: false,
    language: 'English',
    speakerCount: null,
  };
}

export function MeetingProvider({ children }) {
  const { isAuthenticated } = useAuth();
  const [meetings, setMeetings] = useState([]);
  const [conferences, setConferences] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);

  const refreshMeetings = useCallback(async () => {
    if (!isAuthenticated) {
      setMeetings([]);
      setConferences([]);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const [ongoingRes, upcomingRes, pastRes, confRes] = await Promise.allSettled([
        calendarService.getOngoing(),
        calendarService.getUpcoming(),
        calendarService.getPast(),
        meetingService.getConferences(),
      ]);

      const ongoing =
        ongoingRes.status === 'fulfilled'
          ? extractArray(ongoingRes.value, 'meetings').map((e) => normalizeEvent(e, 'ongoing'))
          : [];
      const upcoming =
        upcomingRes.status === 'fulfilled'
          ? extractArray(upcomingRes.value, 'meetings').map((e) => normalizeEvent(e, 'upcoming'))
          : [];
      const past =
        pastRes.status === 'fulfilled'
          ? extractArray(pastRes.value, 'meetings').map((e) => normalizeEvent(e, 'completed'))
          : [];
      const confItems =
        confRes.status === 'fulfilled'
          ? extractArray(confRes.value, 'conferences').map(normalizeConference)
          : [];

      const byId = new Map();
      for (const item of [...ongoing, ...upcoming, ...past]) {
        if (!byId.has(item.id)) byId.set(item.id, item);
      }

      const sortedConfs = [...confItems].sort(
        (a, b) => new Date(b.startTime || 0).getTime() - new Date(a.startTime || 0).getTime()
      );

      const calendarList = Array.from(byId.values());
      const matchedConfIds = new Set();
      for (const cal of calendarList) {
        if (!cal.startTime) continue;
        const calStart = new Date(cal.startTime).getTime();
        const match = sortedConfs.find((c) => {
          if (!c.startTime || matchedConfIds.has(c.conferenceId)) return false;
          const confStart = new Date(c.startTime).getTime();
          return Math.abs(confStart - calStart) <= 15 * 60 * 1000;
        });
        if (match) {
          cal.conferenceId = match.conferenceId;
          cal.space = match.space;
          matchedConfIds.add(match.conferenceId);
        }
      }

      for (const conf of sortedConfs) {
        if (!byId.has(conf.id)) byId.set(conf.id, conf);
      }

      const sortNewest = (a, b) =>
        new Date(b.startTime || 0).getTime() - new Date(a.startTime || 0).getTime();

      setConferences(sortedConfs);
      setMeetings(Array.from(byId.values()).sort(sortNewest));

      const failed = [ongoingRes, upcomingRes, pastRes, confRes].filter((r) => r.status === 'rejected');
      if (failed.length === 4) {
        setError(failed[0].reason?.message || 'Failed to load meetings from Google Calendar and Meet API.');
      }
    } catch (err) {
      setError(err.message || 'Failed to load meetings from Google Calendar');
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    refreshMeetings();
  }, [refreshMeetings]);

  const getMeetingById = useCallback(
    (id) => meetings.find((m) => m.id === id || m.conferenceId === id) || null,
    [meetings]
  );

  return (
    <MeetingContext.Provider
      value={{
        meetings,
        conferences,
        ongoingMeetings: meetings.filter((m) => m.status === 'ongoing'),
        upcomingMeetings: meetings.filter((m) => m.status === 'upcoming'),
        completedMeetings: meetings.filter((m) => m.status === 'completed'),
        isLoading,
        error,
        refreshMeetings,
        getMeetingById,
      }}
    >
      {children}
    </MeetingContext.Provider>
  );
}

export function useMeetings() {
  const ctx = useContext(MeetingContext);
  if (!ctx) throw new Error('useMeetings must be used within MeetingProvider');
  return ctx;
}
