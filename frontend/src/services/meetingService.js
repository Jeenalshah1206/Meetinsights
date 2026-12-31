import { apiRequest } from './api';

export const meetingService = {
  async getConferences() {
    return apiRequest('/meet/conferences');
  },

  async getAttendance(conferenceId) {
    return apiRequest(`/meet/conferences/${encodeURIComponent(conferenceId)}/attendance`);
  },

  async getSpeakers(meetingId) {
    return apiRequest(`/meetings/${encodeURIComponent(meetingId)}/speakers`);
  },

  async getSpeakerMappings(meetingId) {
    return apiRequest(`/meetings/${encodeURIComponent(meetingId)}/speakers/mappings`);
  },

  async mapSpeaker(meetingId, payload) {
    return apiRequest(`/meetings/${encodeURIComponent(meetingId)}/speakers/map`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
