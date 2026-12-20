import { apiClient } from './client.js';

export async function getReportsRequest(roomId) {
  const { data } = await apiClient.get(`/api/rooms/${roomId}/reports`);
  return data;
}

export async function generateReportRequest(roomId) {
  const { data } = await apiClient.post(`/api/rooms/${roomId}/reports/generate`);
  return data;
}

export async function editReportRequest(roomId, reportId, payload) {
  const { data } = await apiClient.patch(`/api/rooms/${roomId}/reports/${reportId}`, payload);
  return data;
}

export async function approveReportRequest(roomId, reportId) {
  const { data } = await apiClient.post(`/api/rooms/${roomId}/reports/${reportId}/approve`);
  return data;
}

export async function publishReportRequest(roomId, reportId) {
  const { data } = await apiClient.post(`/api/rooms/${roomId}/reports/${reportId}/publish`);
  return data;
}

async function triggerBlobDownload(url, fallbackName) {
  const response = await apiClient.get(url, { responseType: 'blob' });
  const disposition = response.headers?.['content-disposition'] || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || fallbackName;

  const blobUrl = URL.createObjectURL(response.data);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}

export async function downloadReportPdf(roomId, reportId, version = 1) {
  await triggerBlobDownload(
    `/api/rooms/${roomId}/reports/${reportId}/export/pdf`,
    `nexora-report-v${version}.pdf`
  );
}

export async function downloadTranscriptExport(roomId, format = 'txt') {
  await triggerBlobDownload(
    `/api/rooms/${roomId}/reports/export/transcript?format=${format}`,
    `nexora-transcript.${format}`
  );
}
