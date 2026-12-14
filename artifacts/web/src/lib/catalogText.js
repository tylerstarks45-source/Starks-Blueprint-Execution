export function parseCatalogList(value) {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (typeof value !== 'string') return [];

  const trimmed = value.trim();
  if (!trimmed) return [];

  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parseCatalogList(parsed);
    if (typeof parsed === 'string') return parseCatalogList(parsed);
  } catch {
    // Plain text is expected for legacy blueprint rows.
  }

  return trimmed
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

const TOOL_CREDENTIAL_KEY_ALIASES = {
  'make.com': ['MAKE_API_KEY'],
  make: ['MAKE_API_KEY'],
};

export function credentialKeysForCatalogTool(tool) {
  const normalized = String(tool || '').toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const aliasName = String(tool || '').toLowerCase();
  const aliasKeys = Object.prototype.hasOwnProperty.call(TOOL_CREDENTIAL_KEY_ALIASES, aliasName)
    ? TOOL_CREDENTIAL_KEY_ALIASES[aliasName]
    : [];
  return [...new Set([`${normalized}_API_KEY`, `${normalized}_ACCESS_TOKEN`, ...aliasKeys])].filter(Boolean);
}

export function parseCatalogSteps(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];

  const trimmed = value.trim();
  if (!trimmed) return [];

  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // Plain text is expected for legacy blueprint rows.
  }

  return trimmed
    .split(/\n+/)
    .map((line) => line.replace(/^\s*\d+[.)]\s*/, '').trim())
    .filter(Boolean);
}
