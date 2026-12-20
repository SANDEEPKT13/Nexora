import { apiClient } from './client.js';

export async function listEvaluationsRequest(roomId) {
  const { data } = await apiClient.get(`/api/rooms/${roomId}/evaluations`);
  return data;
}

export async function evaluateAnswerRequest(roomId, payload) {
  const { data } = await apiClient.post(`/api/rooms/${roomId}/evaluations`, payload);
  return data;
}

export async function overrideEvaluationRequest(roomId, evaluationId, payload) {
  const { data } = await apiClient.patch(
    `/api/rooms/${roomId}/evaluations/${evaluationId}/override`,
    payload
  );
  return data;
}

export async function updateFollowUpStatusRequest(roomId, evaluationId, followUpId, status) {
  const { data } = await apiClient.patch(
    `/api/rooms/${roomId}/evaluations/${evaluationId}/follow-ups/${followUpId}`,
    { status }
  );
  return data;
}
