import { apiClient } from './client.js';

export async function listRoomFilesRequest(roomId) {
  const response = await apiClient.get(`/rooms/${roomId}/files`);
  return response.data;
}

export async function uploadSharedFileRequest(roomId, file, onProgress) {
  const formData = new FormData();
  formData.append('file', file);

  const response = await apiClient.post(`/rooms/${roomId}/files`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 60000,
    onUploadProgress(event) {
      if (onProgress && event.total) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    },
  });
  return response.data;
}

export async function uploadCandidateResumeRequest(roomId, file, onProgress) {
  const formData = new FormData();
  formData.append('file', file);

  const response = await apiClient.post(`/rooms/${roomId}/resume`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 60000,
    onUploadProgress(event) {
      if (onProgress && event.total) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    },
  });
  return response.data;
}

/**
 * Downloads an authorized file using Axios + Bearer JWT as a Blob so private
 * files are never exposed via unauthenticated public URLs.
 */
export async function downloadAuthorizedFile(roomId, fileId, fallbackName = 'download') {
  const response = await apiClient.get(`/rooms/${roomId}/files/${fileId}/download`, {
    responseType: 'blob',
    timeout: 60000,
  });

  const blobUrl = URL.createObjectURL(response.data);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = fallbackName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Release memory shortly after the browser starts reading the blob.
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}

export async function deleteRoomFileRequest(roomId, fileId) {
  const response = await apiClient.delete(`/rooms/${roomId}/files/${fileId}`);
  return response.data;
}

export async function updatePreparationRequest(roomId, payload) {
  const response = await apiClient.patch(`/rooms/${roomId}/preparation`, payload);
  return response.data;
}

export async function parseResumeRequest(roomId) {
  const response = await apiClient.post(`/rooms/${roomId}/resume/parse`, null, {
    timeout: 60000,
  });
  return response.data;
}

export async function getExtractedResumeRequest(roomId) {
  const response = await apiClient.get(`/rooms/${roomId}/resume/extracted`);
  return response.data;
}
