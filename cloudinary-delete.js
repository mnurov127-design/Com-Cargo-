const { createHash } = require('crypto');
const { jwtVerify, createRemoteJWKSet } = require('jose');

const PROJECT_ID = 'com-cargo-91fa2';
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

function send(res, status, body) {
  res.status(status).json(body);
}

function cloudinarySignature(params, apiSecret) {
  const canonical = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');
  return createHash('sha1').update(canonical + apiSecret).digest('hex');
}

module.exports = async function handler(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return send(res, 405, { error: 'Метод не поддерживается.' });

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) {
    return send(res, 500, { error: 'На Vercel не настроены все три переменные Cloudinary.' });
  }

  const auth = req.headers.authorization || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return send(res, 401, { error: 'Не передан токен администратора Firebase.' });

  try {
    const { payload } = await jwtVerify(match[1], FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${PROJECT_ID}`,
      audience: PROJECT_ID,
    });
    if (!payload.sub || payload.admin !== true || payload.role !== 'admin') {
      return send(res, 403, { error: 'Firebase не подтвердил права администратора.' });
    }
  } catch (err) {
    return send(res, 401, { error: 'Токен Firebase недействителен или устарел. Выйдите и войдите в аккаунт администратора заново.' });
  }

  const ids = req.body && req.body.public_ids;
  if (!Array.isArray(ids) || ids.length > 50) {
    return send(res, 400, { error: 'Передан неправильный список фотографий (максимум 50 за один запрос).' });
  }
  const publicIds = [...new Set(ids)].filter((id) =>
    typeof id === 'string' && id.trim() && id.length <= 500 &&
    !id.startsWith('/') && !id.includes('..')
  );
  if (publicIds.length !== ids.length) {
    return send(res, 400, { error: 'Список public_id содержит пустые или недопустимые значения.' });
  }
  if (!publicIds.length) return send(res, 200, { deleted: true, imagesDeleted: 0 });

  let imagesDeleted = 0;
  const failures = [];
  for (const publicId of publicIds) {
    const timestamp = Math.floor(Date.now() / 1000);
    const params = { public_id: publicId, timestamp: String(timestamp) };
    const signature = cloudinarySignature(params, apiSecret);
    const form = new URLSearchParams({
      public_id: publicId,
      timestamp: String(timestamp),
      api_key: apiKey,
      signature,
    });

    try {
      const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/destroy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
      });
      const result = await response.json();
      if (!response.ok || !result || !['ok', 'not found'].includes(result.result)) {
        failures.push({ public_id: publicId, error: (result && result.error && result.error.message) || `Cloudinary HTTP ${response.status}` });
      } else if (result.result === 'ok') {
        imagesDeleted += 1;
      }
    } catch (err) {
      failures.push({ public_id: publicId, error: err.message || 'Ошибка связи с Cloudinary' });
    }
  }

  if (failures.length) {
    return send(res, 502, {
      deleted: false,
      imagesDeleted,
      error: 'Cloudinary не подтвердил удаление всех фотографий. Товар оставлен в базе. Повторите попытку.',
      failures,
    });
  }
  return send(res, 200, { deleted: true, imagesDeleted, publicIdsSent: publicIds.length });
};
