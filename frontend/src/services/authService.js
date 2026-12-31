import { API_BASE_URL, apiRequest } from './api';

export const authService = {
  getGoogleLoginUrl() {
    return `${API_BASE_URL}/auth/google/login`;
  },

  async getStatus() {
    return apiRequest('/auth/google/status');
  },

  async checkHealth() {
    return apiRequest('/health');
  },

  async getExtensionToken() {
    return apiRequest('/extension/token', { method: 'POST' });
  },
};
