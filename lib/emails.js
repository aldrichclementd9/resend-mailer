const XLSX = require('xlsx');

const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/**
 * Extrait la première colonne de chaque ligne d'un fichier .csv ou .xlsx
 * (peu importe le nom de l'en-tête), en ignorant une éventuelle ligne d'en-tête.
 */
function extractRawValues(buffer, filename) {
  const lower = (filename || '').toLowerCase();
  let rows = [];

  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    rows = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false });
    rows = rows.map((r) => (r && r[0] !== undefined ? String(r[0]) : ''));
  } else {
    // CSV (ou .txt) : une valeur par ligne, on prend la première colonne
    const text = buffer.toString('utf-8');
    rows = text
      .split(/\r?\n/)
      .map((line) => line.split(',')[0] || '')
      .filter((v) => v.length > 0);
  }

  // Si la première ligne ne ressemble pas à un email, c'est un en-tête : on l'ignore
  if (rows.length && !EMAIL_REGEX.test(String(rows[0]).trim())) {
    rows = rows.slice(1);
  }

  return rows.map((v) => String(v).trim()).filter(Boolean);
}

/**
 * Valide et déduplique (insensible à la casse) une liste brute d'adresses email.
 * Retourne { clean: string[], total, invalidCount, duplicateCount }
 */
function cleanEmailList(rawValues) {
  const seen = new Set();
  const clean = [];
  let invalidCount = 0;

  for (const raw of rawValues) {
    if (!EMAIL_REGEX.test(raw)) {
      invalidCount += 1;
      continue;
    }
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(raw);
  }

  const duplicateCount = rawValues.length - invalidCount - clean.length;

  return {
    clean,
    total: rawValues.length,
    invalidCount,
    duplicateCount,
  };
}

function buildCsvBuffer(emails) {
  const lines = ['EMAIL', ...emails];
  return Buffer.from(lines.join('\n'), 'utf-8');
}

module.exports = { extractRawValues, cleanEmailList, buildCsvBuffer, EMAIL_REGEX };
