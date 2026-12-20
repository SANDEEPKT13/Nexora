import { apiClient } from './client.js';

export async function updateAiPermissionRequest(roomId, decision) {
  const response = await apiClient.post(`/rooms/${roomId}/ai-permission`, { decision });
  return response.data;
}

export async function getLatestQuestionsRequest(roomId) {
  const response = await apiClient.get(`/rooms/${roomId}/questions`);
  return response.data;
}

export async function generateQuestionsRequest(roomId, { requestedCount, difficulty }) {
  const response = await apiClient.post(
    `/rooms/${roomId}/questions/generate`,
    { requestedCount, difficulty },
    { timeout: 65000 }
  );
  return response.data;
}

export async function updateQuestionRequest(roomId, questionId, updates) {
  const response = await apiClient.patch(
    `/rooms/${roomId}/questions/${questionId}`,
    updates
  );
  return response.data;
}

export async function deleteQuestionRequest(roomId, questionId) {
  const response = await apiClient.delete(`/rooms/${roomId}/questions/${questionId}`);
  return response.data;
}

export async function reorderQuestionsRequest(roomId, orderedIds) {
  const response = await apiClient.patch(`/rooms/${roomId}/questions/reorder`, {
    orderedIds,
  });
  return response.data;
}
