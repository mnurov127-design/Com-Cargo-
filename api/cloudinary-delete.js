const admin = require('firebase-admin');
const crypto = require('crypto');

const ALLOWED_ADMIN_UIDS = new Set([
  'QQ1bHWxUBxVmDA71VCGb7UyH5Q13',
  'ehDydy1fDcXpfmmSS7bleF3IUUH2'
]);

function getFirebaseAdmin() {
  if (!admin.apps.length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) {
      const err = new Error('На Vercel отсутствует FIREBASE_SERVICE_ACCOUNT_JSON.');
      err.statusCode = 500;
      throw err;
    }

    let credentials;
    try {
      credentials = JSON.parse(raw);
    } catch (_) {
      const err = new Error('FIREBASE_SERVICE_ACCOUNT_JSON содержит некорректный JSON.');
      err.statusCode = 500;
      throw err;
    }

    admin.initializeApp({
      credential: admin.credential.cert(credentials)
    });
  }
  return admin;
}

async function verifyAdmin(req) {
  const match = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  if (!match) {
    const err = new Error('Войдите в аккаунт администратора.');
    err.statusCode = 401;
    throw err;
  }

  let decoded;
  try {
    decoded = await getFirebaseAdmin().auth().verifyIdToken(match[1]);
  } catch (_) {
    const err = new Error('Токен Firebase недействителен или истёк. Войдите снова.');
    err.statusCode = 401;
    throw err;
  }

  if (!ALLOWED_ADMIN_UIDS.has(decoded.uid) || decoded.admin !== true) {
    const err = new Error('У этого аккаунта нет разрешения администратора Com Cargo.');
    err.statusCode = 403;
    throw err;
  }
  return decoded;
}

function cloudinarySignature(params, apiSecret) {
  const canonical = Object.keys(params)
    .sort()
    .map(key => `${key}=${params[key]}`)
    .join('&');
  return crypto.createHash('sha1').update(canonical + apiSecret).digest('hex');
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Метод не поддерживается.' });
  }

  try {
    await verifyAdmin(req);

    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;

    if (!cloudName || !apiKey || !apiSecret) {
      const err = new Error('На Vercel не настроены секреты Cloudinary.');
      err.statusCode = 500;
      throw err;
    }

    const incoming = req.body && req.body.public_ids;
    if (!Array.isArray(incoming) || incoming.length < 1 || incoming.length > 20) {
      return res.status(400).json({
        error: 'Ожидается список от 1 до 20 public_id фотографий.'
      });
    }

    const publicIds = [...new Set(incoming)]
      .filter(value =>
        typeof value === 'string' &&
        value.trim().length > 0 &&
        value.trim().length <= 500 &&
        !value.trim().startsWith('/') &&
        !value.trim().includes('..')
      )
      .map(value => value.trim());

    if (publicIds.length !== incoming.length && publicIds.length === 0) {
      return res.status(400).json({ error: 'Список public_id некорректен.' });
    }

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
        signature
      });

      let cloudResponse;
      try {
        cloudResponse = await fetch(
          `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/destroy`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: form.toString()
          }
        );
      } catch (_) {
        failures.push(publicId);
        continue;
      }

      let result;
      try {
        result = await cloudResponse.json();
      } catch (_) {
        failures.push(publicId);
        continue;
      }

      if (!cloudResponse.ok || !result || !['ok', 'not found'].includes(result.result)) {
        failures.push(publicId);
        continue;
      }

      if (result.result === 'ok') imagesDeleted += 1;
    }

    if (failures.length) {
      return res.status(502).json({
        deleted: false,
        imagesDeleted,
        error: 'Cloudinary не подтвердил удаление всех фотографий. Товар в Firestore не удаляйте.',
        failedCount: failures.length
      });
    }

    return res.status(200).json({
      deleted: true,
      imagesDeleted,
      publicIdsProcessed: publicIds.length
    });
  } catch (error) {
    console.error('[Com Cargo Cloudinary delete API]', error);
    return res.status(error.statusCode || 500).json({
      error: error.message || 'Ошибка сервера удаления фотографий.'
    });
  }
};
