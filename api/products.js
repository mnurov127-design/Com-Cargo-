const admin = require('firebase-admin');

// Only these two Supabase Auth users may change the Com Cargo catalog.
const ALLOWED_ADMIN_UIDS = new Set([
  'f65d0f56-5fc8-4ca6-8400-6bd1afeb8cc6',
  'cc9a7599-d908-45ec-87bd-20a038767c3c'
]);

function firestoreDb() {
  if (!admin.apps.length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) throw new Error('Vercel environment variable FIREBASE_SERVICE_ACCOUNT_JSON is missing.');
    const credentials = JSON.parse(raw);
    admin.initializeApp({ credential: admin.credential.cert(credentials) });
  }
  return admin.firestore();
}

async function verifyAdmin(req) {
  const match = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  if (!match) {
    const error = new Error('Войдите в аккаунт администратора.');
    error.statusCode = 401;
    throw error;
  }

  const supabaseUrl = process.env.SUPABASE_URL || 'https://wcgrhpqyauflgjyhqikn.supabase.co';
  const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!supabaseKey) throw new Error('На Vercel не задана переменная SUPABASE_PUBLISHABLE_KEY.');

  const response = await fetch(supabaseUrl.replace(/\/$/, '') + '/auth/v1/user', {
    method: 'GET',
    headers: { apikey: supabaseKey, Authorization: 'Bearer ' + match[1] }
  });
  if (!response.ok) {
    const error = new Error('Сессия входа истекла. Войдите в аккаунт администратора снова.');
    error.statusCode = 401;
    throw error;
  }
  const user = await response.json();
  if (!user || !ALLOWED_ADMIN_UIDS.has(user.id)) {
    const error = new Error('У этого аккаунта нет прав администратора Com Cargo.');
    error.statusCode = 403;
    throw error;
  }
  return user;
}

function sendError(res, error) {
  console.error('[Com Cargo products API]', error);
  return res.status(error.statusCode || 500).json({ error: error.message || 'Ошибка сервера каталога.' });
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  try {
    const db = firestoreDb();
    const productsRef = db.collection('cc_products');

    if (req.method === 'GET') {
      const snapshot = await productsRef.get();
      const products = snapshot.docs.map(doc => {
        const value = doc.data() || {};
        return value.product_data && typeof value.product_data === 'object' ? value.product_data : null;
      }).filter(product => product && product.id !== undefined && product.id !== null);
      products.sort((a, b) => Number(a.id) - Number(b.id));
      return res.status(200).json({ products });
    }

    await verifyAdmin(req);

    if (req.method === 'PUT') {
      const products = req.body && req.body.products;
      // Never interpret a missing/empty payload as a request to wipe the catalog.
      if (!Array.isArray(products) || products.length === 0) {
        return res.status(400).json({ error: 'Пустой список товаров не принят: каталог не будет очищен случайно.' });
      }
      if (products.length > 400) return res.status(413).json({ error: 'Слишком много товаров в одной операции.' });

      const ids = new Set();
      for (const product of products) {
        const id = Number(product && product.id);
        if (!product || !Number.isSafeInteger(id) || typeof product.title !== 'string' || !product.title.trim()) {
          return res.status(400).json({ error: 'У товара должен быть корректный числовой ID и название.' });
        }
        if (ids.has(String(id))) return res.status(400).json({ error: 'Повторяется ID товара: ' + id });
        ids.add(String(id));
      }

      const current = await productsRef.get();
      const writes = [];
      current.docs.forEach(doc => {
        const data = doc.data() || {};
        // Keep _setup_ and any non-product documents untouched.
        if (data.product_data && data.legacy_product_id !== undefined && !ids.has(String(Number(data.legacy_product_id)))) {
          writes.push({ type: 'delete', ref: doc.ref });
        }
      });
      products.forEach(product => {
        const id = Number(product.id);
        writes.push({
          type: 'set',
          ref: productsRef.doc(String(id)),
          data: {
            legacy_product_id: id,
            product_data: product,
            updated_at: admin.firestore.FieldValue.serverTimestamp()
          }
        });
      });

      // Firestore batches have a 500-write limit; use smaller chunks.
      for (let offset = 0; offset < writes.length; offset += 400) {
        const batch = db.batch();
        writes.slice(offset, offset + 400).forEach(write => {
          if (write.type === 'delete') batch.delete(write.ref);
          else batch.set(write.ref, write.data);
        });
        await batch.commit();
      }
      return res.status(200).json({ saved: products.length });
    }

    if (req.method === 'DELETE') {
      const id = Number(req.query && req.query.id);
      if (!Number.isSafeInteger(id)) return res.status(400).json({ error: 'Некорректный ID товара.' });
      const ref = productsRef.doc(String(id));
      const snap = await ref.get();
      if (snap.exists && snap.data() && snap.data().product_data) await ref.delete();
      return res.status(200).json({ deleted: true, imagesDeleted: 0 });
    }

    res.setHeader('Allow', 'GET, PUT, DELETE');
    return res.status(405).json({ error: 'Метод не поддерживается.' });
  } catch (error) {
    return sendError(res, error);
  }
};
