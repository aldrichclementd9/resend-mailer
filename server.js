require('dotenv').config();

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const multer = require('multer');
const { Resend } = require('resend');

const { extractRawValues, cleanEmailList, buildCsvBuffer, EMAIL_REGEX } = require('./lib/emails');
const storage = require('./lib/storage');

const PORT = process.env.PORT || 3000;
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const DEFAULT_FROM = process.env.DEFAULT_FROM || '';

if (!RESEND_API_KEY) {
  console.error('ERREUR: la variable d\'environnement RESEND_API_KEY est requise.');
  process.exit(1);
}
if (!ADMIN_PASSWORD) {
  console.error('ERREUR: la variable d\'environnement ADMIN_PASSWORD est requise.');
  process.exit(1);
}

const resend = new Resend(RESEND_API_KEY);

const uploadsDir = path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadsDir),
    filename: (req, file, cb) => {
      const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
      cb(null, `${Date.now()}-${safeName}`);
    },
  }),
});

const app = express();
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(
  session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 1000 * 60 * 60 * 12 }, // 12h
  })
);

// Pipeline partagé : stocke l'original dans MinIO, nettoie, importe dans Resend,
// stocke le CSV nettoyé. Retourne les stats.
async function processContactFile(buffer, originalname, { segmentName, existingSegmentId }) {
  const stamp = Date.now();
  const safeName = originalname.replace(/[^a-zA-Z0-9._-]/g, '_');

  try {
    await storage.putBuffer(`imports/${stamp}-${safeName}`, buffer);
  } catch (err) {
    console.error('MinIO (original) indisponible:', err.message);
    throw new Error(`MinIO inaccessible : ${err.message}`);
  }

  const { clean, total, invalidCount, duplicateCount } = cleanEmailList(
    extractRawValues(buffer, originalname)
  );
  if (clean.length === 0) throw new Error('Aucune adresse email valide trouvée dans le fichier.');

  let segmentId = existingSegmentId;
  if (!segmentId) {
    const name = (segmentName || '').trim() || originalname.replace(/\.[^.]+$/, '');
    const created = await resend.segments.create({ name: name.slice(0, 70) });
    if (created?.error) throw new Error(created.error.message || 'Erreur création segment');
    segmentId = created?.data?.id || created?.id;
  }

  const csvBuffer = buildCsvBuffer(clean);
  await storage.putBuffer(`processed/${stamp}-${safeName.replace(/\.[^.]+$/, '')}.csv`, csvBuffer);

  const importResp = await resend.contacts.imports.create({
    file: new Blob([csvBuffer], { type: 'text/csv' }),
    columnMap: { email: 'EMAIL' },
    onConflict: 'upsert',
    segments: [{ id: segmentId }],
  });
  if (importResp?.error) throw new Error(importResp.error.message || 'Erreur import Resend');

  return { segmentId, valid: clean.length, invalid: invalidCount, duplicates: duplicateCount, total };
}

function requireAuth(req, res, next) {
  if (req.session.loggedIn) return next();
  return res.redirect('/login');
}

function setFlash(req, type, text) {
  req.session.flash = { type, text };
}
function popFlash(req) {
  const f = req.session.flash;
  delete req.session.flash;
  return f;
}

// ---------- Auth ----------

app.get('/login', (req, res) => {
  if (req.session.loggedIn) return res.redirect('/');
  res.render('login', { error: null });
});

app.post('/login', (req, res) => {
  const { username, password } = req.body;
  if (username === ADMIN_USER && password === ADMIN_PASSWORD) {
    req.session.loggedIn = true;
    return res.redirect('/');
  }
  res.render('login', { error: 'Identifiants incorrects.' });
});

app.post('/logout', requireAuth, (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// ---------- Dashboard ----------

app.get('/', requireAuth, async (req, res) => {
  const flash = popFlash(req);
  let segments = [];
  let broadcasts = [];

  try {
    const segResp = await resend.segments.list();
    segments = segResp?.data?.data || segResp?.data || [];
  } catch (err) {
    console.error('Erreur liste segments:', err);
  }

  try {
    const bResp = await resend.broadcasts.list();
    broadcasts = (bResp?.data?.data || bResp?.data || []).slice(0, 15);
  } catch (err) {
    console.error('Erreur liste broadcasts:', err);
  }

  res.render('dashboard', {
    flash,
    segments,
    broadcasts,
    defaultFrom: DEFAULT_FROM,
    lastSend,
  });
});

// ---------- Import de contacts ----------

app.post('/import', requireAuth, upload.single('file'), async (req, res) => {
  const { segmentName, existingSegmentId } = req.body;
  const file = req.file;

  try {
    if (!file) {
      setFlash(req, 'error', "Aucun fichier n'a été envoyé.");
      return res.redirect('/');
    }

    const r = await processContactFile(fs.readFileSync(file.path), file.originalname, {
      segmentName,
      existingSegmentId,
    });
    setFlash(
      req,
      'success',
      `Import lancé : ${r.valid} adresse(s) valide(s) envoyée(s) vers Resend ` +
        `(${r.invalid} invalide(s) et ${r.duplicates} doublon(s) ignoré(s) sur ${r.total} lignes). ` +
        `Segment ID : ${r.segmentId}.`
    );
    res.redirect('/');
  } catch (err) {
    console.error('Erreur import:', err);
    setFlash(req, 'error', `Échec de l'import : ${err.message || err}`);
    res.redirect('/');
  } finally {
    if (file) fs.unlink(file.path, () => {});
  }
});

// ---------- Upload rapide (MinIO) ----------

const memUpload = multer({ storage: multer.memoryStorage() });

app.get('/files', requireAuth, async (req, res) => {
  let segments = [];
  let files = [];
  let storageError = null;
  try {
    const segResp = await resend.segments.list();
    segments = segResp?.data?.data || segResp?.data || [];
  } catch (err) {
    console.error('Erreur liste segments:', err);
  }
  try {
    files = [...(await storage.listFiles('imports/')), ...(await storage.listFiles('processed/'))]
      .sort((a, b) => b.lastModified - a.lastModified)
      .slice(0, 20);
  } catch (err) {
    storageError = err.message;
  }
  res.render('files', { segments, files, storageError });
});

app.post('/api/upload', requireAuth, memUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: 'Aucun fichier.' });
  try {
    const r = await processContactFile(req.file.buffer, req.file.originalname, req.body);
    res.json({ ok: true, ...r });
  } catch (err) {
    console.error('Erreur upload:', err);
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

// ---------- Composition et envoi direct (comme mbay-diaay : un e-mail par destinataire via Resend) ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastSend = null; // état du dernier envoi (en mémoire), affiché sur le dashboard

function htmlToText(html) {
  return html
    .replace(/<img[^>]*>/g, '')
    .replace(/<br\s*\/?>/g, '\n')
    .replace(/<\/p>/g, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .trim();
}

// Envoie par lots de 100 (une requête Resend = 100 e-mails, chacun avec un seul destinataire).
async function sendInBackground(recipients, { from, subject, html, text, headers }) {
  lastSend = { total: recipients.length, sent: 0, failed: 0, done: false, startedAt: new Date(), lastError: null };
  const BATCH = 100;
  for (let i = 0; i < recipients.length; i += BATCH) {
    const chunk = recipients.slice(i, i + BATCH);
    try {
      const resp = await resend.batch.send(
        chunk.map((to) => ({ from, to: [to], subject, html, text, headers }))
      );
      if (resp?.error) throw new Error(resp.error.message || 'Refus Resend');
      lastSend.sent += chunk.length;
    } catch (err) {
      lastSend.failed += chunk.length;
      lastSend.lastError = err.message || String(err);
      console.error('Erreur lot d\'envoi:', lastSend.lastError);
    }
    await sleep(700); // reste sous la limite de débit de Resend
  }
  lastSend.done = true;
  console.log(`Envoi terminé : ${lastSend.sent} envoyé(s), ${lastSend.failed} échec(s).`);
}

app.post(
  '/send',
  requireAuth,
  upload.fields([{ name: 'image', maxCount: 1 }, { name: 'contacts', maxCount: 1 }]),
  async (req, res) => {
    const { from, subject, body, imagePosition, sendMode, testEmail } = req.body;
    const image = req.files?.image?.[0];
    const contacts = req.files?.contacts?.[0];

    try {
      if (!from || !subject || !body) {
        setFlash(req, 'error', 'Expéditeur, objet et message sont obligatoires.');
        return res.redirect('/');
      }

      // Destinataires : un seul pour le test, sinon tout le fichier nettoyé.
      let recipients;
      let ignored = '';
      if (sendMode === 'now') {
        if (!contacts) {
          setFlash(req, 'error', 'Ajoute le fichier de contacts (.csv ou .xlsx) pour envoyer à la liste.');
          return res.redirect('/');
        }
        const buf = fs.readFileSync(contacts.path);
        const { clean, invalidCount, duplicateCount } = cleanEmailList(
          extractRawValues(buf, contacts.originalname)
        );
        recipients = clean;
        ignored = ` (${invalidCount} invalide(s) et ${duplicateCount} doublon(s) ignoré(s))`;
        storage
          .putBuffer(`imports/${Date.now()}-${contacts.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`, buf)
          .catch((e) => console.error('MinIO (non bloquant):', e.message));
      } else {
        if (!testEmail || !EMAIL_REGEX.test(testEmail.trim())) {
          setFlash(req, 'error', 'Indique une adresse de test valide.');
          return res.redirect('/');
        }
        recipients = [testEmail.trim()];
      }
      if (!recipients.length) {
        setFlash(req, 'error', 'Aucune adresse email valide.');
        return res.redirect('/');
      }

      const escapedBody = String(body)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .split(/\r?\n\r?\n/)
        .map((p) => `<p style="margin:0 0 16px 0;">${p.trim().replace(/\r?\n/g, '<br>')}</p>`)
        .join('\n');

      const imagePath = image ? `/uploads/${image.filename}` : '/img/digipay-banniere.jpeg';
      // PUBLIC_URL : adresse publique du site (les clients mail ne peuvent pas charger une image sur localhost).
      const baseUrl = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
      const publicUrl = `${baseUrl}${imagePath}`;
      const imgTag = `<p style="margin:0 0 20px 0;"><img src="${publicUrl}" alt="Digipay" width="600" style="width:100%;max-width:600px;height:auto;display:block;margin:0 auto;border-radius:8px;" /></p>`;
      const bodyWithImage =
        imagePosition === 'after' ? `${escapedBody}\n${imgTag}` : `${imgTag}\n${escapedBody}`;

      const fromAddress = (from.match(/<([^>]+)>/) || [null, from])[1].trim();
      const html = `
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#222;max-width:600px;margin:0 auto;padding:16px;">
        ${bodyWithImage}
        <hr style="margin-top:32px;border:none;border-top:1px solid #ddd;" />
        <p style="font-size:12px;color:#888;">
          Pour ne plus recevoir nos messages, répondez simplement « STOP » à cet email.
        </p>
      </div>`;

      const mail = {
        from,
        subject,
        html,
        text: htmlToText(html),
        headers: { 'List-Unsubscribe': `<mailto:${fromAddress}?subject=STOP>` },
      };

      if (sendMode === 'now') {
        // Liste complète : en arrière-plan, l'avancement s'affiche sur le dashboard.
        sendInBackground(recipients, mail).catch((e) => console.error('Erreur envoi:', e));
        setFlash(
          req,
          'success',
          `Envoi lancé vers ${recipients.length} destinataire(s)${ignored}. Suis l'avancement ci-dessous.`
        );
      } else {
        // Test : on attend la réponse de Resend pour afficher le vrai résultat.
        await sendInBackground(recipients, mail);
        if (lastSend.failed) {
          setFlash(req, 'error', `Échec de l'envoi du test : ${lastSend.lastError}`);
        } else {
          setFlash(req, 'success', `E-mail de test envoyé à ${recipients[0]}. Vérifie ta boîte (et les spams).`);
        }
      }
      res.redirect('/');
    } catch (err) {
      console.error('Erreur envoi:', err);
      setFlash(req, 'error', `Échec de l'envoi : ${err.message || err}`);
      res.redirect('/');
    } finally {
      if (contacts) fs.unlink(contacts.path, () => {});
    }
  }
);

app.listen(PORT, () => {
  console.log(`resend-mailer démarré sur le port ${PORT}`);
});
