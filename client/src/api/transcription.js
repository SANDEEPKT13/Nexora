import { apiClient } from './client.js';

export async function getConsentRequest(roomId) {
  const response = await apiClient.get(`/rooms/${roomId}/consent`);
  return response.data;
}

export async function updateConsentRequest(roomId, decision) {
  const response = await apiClient.post(`/rooms/${roomId}/consent`, { decision });
  return response.data;
}

export async function uploadAudioChunkRequest(
  roomId,
  { blob, filename, chunkId, sessionId, sequence, startMs, endMs, durationMs },
  signal
) {
  const formData = new FormData();
  formData.append('audio', blob, filename);
  formData.append('chunkId', chunkId);
  formData.append('sessionId', sessionId);
  formData.append('sequence', String(sequence));
  formData.append('startMs', String(Math.round(startMs)));
  formData.append('endMs', String(Math.round(endMs)));
  formData.append('durationMs', String(Math.round(durationMs)));

  const response = await apiClient.post(`/rooms/${roomId}/transcript/chunks`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 35000,
    signal,
  });
  return response.data;
}

export async function getTranscriptRequest(roomId) {
  const response = await apiClient.get(`/rooms/${roomId}/transcript`);
  return response.data;
}

export async function deleteTranscriptRequest(roomId) {
  const response = await apiClient.delete(`/rooms/${roomId}/transcript`);
  return response.data;
}
