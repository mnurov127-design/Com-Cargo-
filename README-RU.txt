Com Cargo — удаление фотографий Cloudinary через Vercel API

В папке находятся:
- index.html — исправленный магазин (Firebase Auth + Firestore сохранены)
- api/cloudinary-delete.js — защищённый серверный API
- package.json — зависимость для проверки Firebase ID token

ВАЖНО: это не одиночный HTML. Для работы удаления на Vercel нужно развернуть ВЕСЬ проект вместе с папкой api и package.json.

В Vercel → Project → Settings → Environment Variables должны быть заданы для Production:
CLOUDINARY_CLOUD_NAME
CLOUDINARY_API_KEY
CLOUDINARY_API_SECRET

В HTML секретов Cloudinary нет. Сервер проверяет Firebase ID token и требует claims admin=true и role=admin, затем удаляет фото через Cloudinary API. Firestore документ удаляется HTML-кодом только после успешного ответа API.

Не загружайте только index.html — тогда /api/cloudinary-delete не появится.
