const admin = require('firebase-admin');

// Разрешены только два администратора Firebase.
const ALLOWED_ADMIN_UIDS = new Set([
  'QQ1bHWxUBxVmDA71VCGb7UyH5Q13',
  'ehDydy1fDcXpfmmSS7bleF3IUUH2'
]);

function getFirestore() {
  if (!admin.apps.length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

    if (!raw) {
      const error = new Error(
        'На Vercel отсутствует FIREBASE_SERVICE_ACCOUNT_JSON.'
      );
      error.statusCode = 500;
      throw error;
    }

    let credentials;

    try {
      credentials = JSON.parse(raw);
    } catch (err) {
      const error = new Error(
        'FIREBASE_SERVICE_ACCOUNT_JSON содержит некорректный JSON.'
      );
      error.statusCode = 500;
      throw error;
    }

    admin.initializeApp({
      credential: admin.credential.cert(credentials)
    });
  }

  return admin.firestore();
}

async function verifyAdmin(req) {
  const match = String(req.headers.authorization || '')
    .match(/^Bearer\s+(.+)$/i);

  if (!match) {
    const error = new Error('Войдите в аккаунт администратора.');
    error.statusCode = 401;
    throw error;
  }

  let decodedToken;

  try {
    decodedToken = await admin.auth().verifyIdToken(match[1]);
  } catch (err) {
    const error = new Error(
      'Токен Firebase недействителен или истёк. Войдите снова.'
    );
    error.statusCode = 401;
    throw error;
  }

  if (!ALLOWED_ADMIN_UIDS.has(decodedToken.uid)) {
    const error = new Error(
      'У этого аккаунта нет разрешения администратора Com Cargo.'
    );
    error.statusCode = 403;
    throw error;
  }

  if (decodedToken.admin !== true) {
    const error = new Error(
      'Для этого аккаунта ещё не назначено право Firebase admin: true.'
    );
    error.statusCode = 403;
    throw error;
  }

  return decodedToken;
}

function sendError(res, error) {
  console.error('[Com Cargo products API]', error);

  return res.status(error.statusCode || 500).json({
    error: error.message || 'Ошибка сервера каталога.'
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  try {
    const db = getFirestore();
    const productsRef = db.collection('cc_products');

    // Публичное чтение каталога — без входа администратора.
    if (req.method === 'GET') {
      const snapshot = await productsRef.get();

      const products = snapshot.docs
        .map(doc => {
          const value = doc.data() || {};

          return value.product_data &&
            typeof value.product_data === 'object'
            ? value.product_data
            : null;
        })
        .filter(product =>
          product &&
          product.id !== undefined &&
          product.id !== null
        );

      products.sort((a, b) => Number(a.id) - Number(b.id));

      // Сохраняем прежний формат ответа: JSON-массив товаров.
      return res.status(200).json(products);
    }

    // Все операции записи требуют Firebase ID Token и admin: true.
    await verifyAdmin(req);

    if (req.method === 'PUT') {
      const products = req.body && req.body.products;

      if (!Array.isArray(products) || products.length === 0) {
        return res.status(400).json({
          error: 'Пустой список товаров не принят. Каталог не изменён.'
        });
      }

      if (products.length > 400) {
        return res.status(413).json({
          error: 'Слишком много товаров в одной операции.'
        });
      }

      const ids = new Set();

      for (const product of products) {
        const id = Number(product && product.id);

        if (
          !product ||
          !Number.isSafeInteger(id) ||
          typeof product.title !== 'string' ||
          !product.title.trim()
        ) {
          return res.status(400).json({
            error: 'У товара должен быть корректный числовой ID и название.'
          });
        }

        if (ids.has(String(id))) {
          return res.status(400).json({
            error: 'Повторяется ID товара: ' + id
          });
        }

        ids.add(String(id));
      }

      // Только добавляем/обновляем переданные товары.
      // Отсутствующие товары и служебные документы не удаляем.
      for (let offset = 0; offset < products.length; offset += 400) {
        const batch = db.batch();

        products.slice(offset, offset + 400).forEach(product => {
          const id = Number(product.id);

          batch.set(productsRef.doc(String(id)), {
            legacy_product_id: id,
            product_data: product,
            updated_at: admin.firestore.FieldValue.serverTimestamp()
          });
        });

        await batch.commit();
      }

      return res.status(200).json({
        saved: products.length
      });
    }

    if (req.method === 'DELETE') {
      const id = Number(req.query && req.query.id);

      if (!Number.isSafeInteger(id)) {
        return res.status(400).json({
          error: 'Некорректный ID товара.'
        });
      }

      const ref = productsRef.doc(String(id));
      const snap = await ref.get();

      if (snap.exists) {
        const data = snap.data() || {};

        // Не удаляем служебный документ или документ другого типа.
        if (
          data.product_data &&
          typeof data.product_data === 'object'
        ) {
          await ref.delete();
        }
      }

      return res.status(200).json({
        deleted: true,
        imagesDeleted: 0
      });
    }

    res.setHeader('Allow', 'GET, PUT, DELETE');

    return res.status(405).json({
      error: 'Метод не поддерживается.'
    });
  } catch (error) {
    return sendError(res, error);
  }
};
