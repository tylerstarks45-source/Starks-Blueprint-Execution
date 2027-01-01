import { getAuthHeaders } from './apiHeaders.js';

const API_SERVER_URL = '/api';

const apiServerClient = {
    fetch: async (url, options = {}) => {
        const headers = new Headers(getAuthHeaders());
        new Headers(options.headers ?? {}).forEach((value, key) => headers.set(key, value));
        return await window.fetch(API_SERVER_URL + url, { ...options, headers });
    }
};

export default apiServerClient;

export { apiServerClient };
