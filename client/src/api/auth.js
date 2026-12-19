import { apiClient, refreshSessionOnce } from './client.js';

export async function registerRequest({ name, email, password }) {
  const response = await apiClient.post('/auth/register', { name, email, password });
  return response.data;
}

export async function loginRequest({ email, password }) {
  const response = await apiClient.post('/auth/login', { email, password });
  return response.data;
}

export async function logoutRequest() {
  const response = await apiClient.post('/auth/logout');
  return response.data;
}

export async function refreshRequest() {
  return refreshSessionOnce();
}

export async function fetchMeRequest() {
  const response = await apiClient.get('/auth/me');
  return response.data;
}
