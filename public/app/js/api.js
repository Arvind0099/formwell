// Thin client for the JSON API. Every response uses { ok, data, error }.

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  const init = { method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
  if (method !== 'GET') {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body ?? {});
  }
  let response;
  try {
    response = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError(0, 'network', 'Network error — check your connection and try again.');
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(response.status, 'bad_response', `Unexpected response from the server (${response.status}).`);
  }
  if (!response.ok || !payload.ok) {
    const error = new ApiError(response.status, payload?.error?.code ?? 'error', payload?.error?.message ?? 'Request failed.');
    if (response.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new CustomEvent('fw:unauthorized'));
    throw error;
  }
  return payload.data;
}
