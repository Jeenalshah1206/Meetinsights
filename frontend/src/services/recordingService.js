import { apiRequest, API_BASE_URL } from './api';

export const recordingService = {
  async listRecordings() {
    return apiRequest('/recordings');
  },

  getPlaybackUrl(recordingId) {
    return `${API_BASE_URL}/recordings/${encodeURIComponent(recordingId)}/stream`;
  },

  getDownloadUrl(recordingId) {
    return `${API_BASE_URL}/recordings/${encodeURIComponent(recordingId)}/download`;
  },
};
