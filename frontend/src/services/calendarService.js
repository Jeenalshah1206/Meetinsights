import { apiRequest } from './api';

export const calendarService = {
  async getUpcoming() {
    return apiRequest('/calendar/upcoming');
  },

  async getPast() {
    return apiRequest('/calendar/past');
  },

  async getOngoing() {
    return apiRequest('/calendar/ongoing');
  },
};
