import { apiRequest } from './api';

export const summaryService = {
  async getSummary(meetingId) {
    return apiRequest(`/meetings/${encodeURIComponent(meetingId)}/summary`);
  },

  async generateSummary(meetingId) {
    return apiRequest(`/meetings/${encodeURIComponent(meetingId)}/summary/generate`, {
      method: 'POST',
    });
  },

  async regenerateSummary(meetingId) {
    return apiRequest(`/meetings/${encodeURIComponent(meetingId)}/summary/regenerate`, {
      method: 'POST',
    });
  },
};
