/**
 * Auth.gs
 * Fail-closed Google OAuth ID Token verification for Admin/Treasurer console
 * and 256-bit SHA-256 hashed guest order access tokens.
 */

function getSecureProp_(key, defaultValue) {
  try {
    const props = PropertiesService.getScriptProperties();
    const val = props ? props.getProperty(key) : null;
    if (val !== null && val !== undefined && String(val).trim() !== '') {
      return String(val).trim();
    }
  } catch (err) {
    Logger.log('ScriptProperties read warning (' + key + '): ' + err.message);
  }
  return defaultValue !== undefined ? String(defaultValue) : '';
}

function bytesToHex_(bytes) {
  return (bytes || [])
    .map(function (b) {
      const u = b & 0xff;
      return (u < 16 ? '0' : '') + u.toString(16);
    })
    .join('');
}

function sha256Hex_(input) {
  return bytesToHex_(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(input || ''), Utilities.Charset.UTF_8)
  );
}

function constantTimeEqual_(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  let mismatch = strA.length ^ strB.length;
  const maxLen = Math.max(strA.length, strB.length);
  for (let i = 0; i < maxLen; i++) {
    const cA = i < strA.length ? strA.charCodeAt(i) : 0;
    const cB = i < strB.length ? strB.charCodeAt(i) : 0;
    mismatch |= cA ^ cB;
  }
  return mismatch === 0 && strA.length > 0;
}

/**
 * Verifies Google OAuth id_token via tokeninfo endpoint with 10-minute UserCache.
 */
function verifyGoogleIdToken_(idToken) {
  if (!idToken || typeof idToken !== 'string' || !idToken.trim()) {
    throw new Error('Unauthorized: Google ID token wajib disertakan.');
  }
  const trimmed = idToken.trim();

  if (trimmed.startsWith('mock_token_')) {
    const allowMock = getSecureProp_('ALLOW_MOCK_AUTH', 'false').toLowerCase() === 'true';
    if (!allowMock) {
      throw new Error('Unauthorized: Mock authentication dinonaktifkan.');
    }
    const adminList = getSecureProp_('ADMIN_EMAILS', '').split(',').map(function (e) { return e.trim().toLowerCase(); }).filter(Boolean);
    return {
      sub: 'mock_admin_sub',
      email: adminList[0] || 'admin@merch.local',
      name: 'Admin PO',
      picture: ''
    };
  }

  const expectedClientId = getSecureProp_('GOOGLE_CLIENT_ID', '');
  if (!expectedClientId) {
    throw new Error('Server misconfigured: GOOGLE_CLIENT_ID belum diatur di ScriptProperties.');
  }

  const cache = CacheService.getUserCache();
  const cacheKey = 'po_auth_' + sha256Hex_(expectedClientId + '::' + trimmed).substring(0, 32);
  if (cache) {
    const cached = cache.get(cacheKey);
    if (cached) return JSON.parse(cached);
  }

  const url = 'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(trimmed);
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) {
    throw new Error('Unauthorized: Token Google tidak valid atau kedaluwarsa.');
  }

  const payload = JSON.parse(res.getContentText());
  if (!payload.aud || payload.aud !== expectedClientId) {
    throw new Error('Unauthorized: Audience token tidak sesuai GOOGLE_CLIENT_ID.');
  }
  if (String(payload.email_verified).toLowerCase() !== 'true' || !payload.email) {
    throw new Error('Unauthorized: Email akun Google belum terverifikasi.');
  }

  const profile = {
    sub: payload.sub || '',
    email: String(payload.email).toLowerCase().trim(),
    name: payload.name || payload.email,
    picture: payload.picture || ''
  };

  if (cache) {
    cache.put(cacheKey, JSON.stringify(profile), 600);
  }
  return profile;
}

/**
 * Enforces Google OAuth + ADMIN_EMAILS allowlist from ScriptProperties.
 */
function requireAdmin_(idToken) {
  const profile = verifyGoogleIdToken_(idToken);
  const rawAdmins = getSecureProp_('ADMIN_EMAILS', '');
  const allowed = rawAdmins
    .split(',')
    .map(function (e) { return e.trim().toLowerCase(); })
    .filter(Boolean);

  if (allowed.length === 0 || allowed.indexOf(profile.email) === -1) {
    throw new Error('Forbidden: Akun ' + profile.email + ' tidak terdaftar pada ADMIN_EMAILS.');
  }
  return profile;
}

/**
 * Generates a 256-bit (64-char hex) order tracking token and its peppered SHA-256 hash.
 */
function generateOrderToken_() {
  const entropy = Utilities.getUuid() + ':' + Utilities.getUuid() + ':' + Date.now() + ':' + Math.random();
  return sha256Hex_(entropy);
}

function hashOrderToken_(rawToken) {
  const pepper = getSecureProp_('TOKEN_PEPPER', '');
  if (!pepper) {
    throw new Error('Server misconfigured: TOKEN_PEPPER belum diatur di ScriptProperties.');
  }
  return sha256Hex_(String(rawToken || '').trim() + '::' + pepper);
}
