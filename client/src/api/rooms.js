import { apiClient } from './client.js';

export async function createRoomRequest({ title, jobRole }) {
  const response = await apiClient.post('/rooms', { title, jobRole });
  return response.data;
}

export async function listRoomsRequest() {
  const response = await apiClient.get('/rooms');
  return response.data;
}

export async function joinRoomRequest(inviteCode) {
  const response = await apiClient.post('/rooms/join', { inviteCode });
  return response.data;
}

export async function getRoomRequest(roomId) {
  const response = await apiClient.get(`/rooms/${roomId}`);
  return response.data;
}

export async function getRoomMessagesRequest(roomId, limit = 100) {
  const response = await apiClient.get(`/rooms/${roomId}/messages`, {
    params: { limit },
  });
  return response.data;
}

export async function endInterviewRequest(roomId) {
  const response = await apiClient.post(`/rooms/${roomId}/end`);
  return response.data;
}

export async function getIceServersRequest(roomId) {
  const response = await apiClient.get(`/rooms/${roomId}/ice-servers`);
  return response.data;
}
