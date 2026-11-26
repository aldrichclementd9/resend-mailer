const Minio = require('minio');

const BUCKET = process.env.MINIO_BUCKET || 'mailer-files';

const client = new Minio.Client({
  endPoint: process.env.MINIO_ENDPOINT || 'localhost',
  port: parseInt(process.env.MINIO_PORT || '9000', 10),
  useSSL: process.env.MINIO_USE_SSL === 'true',
  accessKey: process.env.MINIO_ACCESS_KEY || 'minioadmin',
  secretKey: process.env.MINIO_SECRET_KEY || 'minioadmin',
});

let ready = null;
function ensureBucket() {
  if (!ready) {
    ready = client
      .bucketExists(BUCKET)
      .then((exists) => (exists ? null : client.makeBucket(BUCKET)))
      .catch((err) => {
        ready = null; // retenter au prochain appel
        throw err;
      });
  }
  return ready;
}

async function putBuffer(key, buffer, meta = {}) {
  await ensureBucket();
  await client.putObject(BUCKET, key, buffer, buffer.length, meta);
}

async function listFiles(prefix, limit = 20) {
  await ensureBucket();
  return new Promise((resolve, reject) => {
    const items = [];
    const stream = client.listObjectsV2(BUCKET, prefix, true);
    stream.on('data', (o) => items.push({ key: o.name, size: o.size, lastModified: o.lastModified }));
    stream.on('error', reject);
    stream.on('end', () => {
      items.sort((a, b) => b.lastModified - a.lastModified);
      resolve(items.slice(0, limit));
    });
  });
}

module.exports = { putBuffer, listFiles, ensureBucket, BUCKET };
