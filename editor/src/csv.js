// lines_picto.csv: `;`-separated, 7 columns. Rows that are not edited keep their
// original text, so a pull request only shows the lines that really changed.

export const HEADER = ['agency_id', 'line_id', 'lineName', 'logoPath', 'type', 'isPriority', 'darkMode'];

function splitFields(line) {
  const fields = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"' && cur === '') quoted = true;
    else if (c === ';') { fields.push(cur); cur = ''; }
    else cur += c;
  }
  fields.push(cur);
  return fields;
}

function joinFields(fields) {
  return fields.map((f) => (/[;"\r\n]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f)).join(';');
}

/** @returns {{rows: {fields: string[], raw: string|null}[], eol: string, trailingNewline: boolean}} */
export function parseCsv(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const trailingNewline = /\r?\n$/.test(text);
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  const rows = [];
  for (let i = 1; i < lines.length; i++) { // lines[0] is the header
    const fields = splitFields(lines[i]);
    while (fields.length < HEADER.length) fields.push('');
    rows.push({ fields, raw: lines[i] });
  }
  return { rows, eol, trailingNewline };
}

export function emptyCsv() {
  return { rows: [], eol: '\n', trailingNewline: true };
}

export function newRow(networkId) {
  return { fields: [networkId, '', '', '', 'BUS', '0', '0'], raw: null };
}

export function serializeCsv({ rows, eol, trailingNewline }) {
  const lines = [HEADER.join(';')];
  for (const r of rows) lines.push(r.raw ?? joinFields(r.fields));
  return lines.join(eol) + (trailingNewline ? eol : '');
}

export function touch(row) {
  row.raw = null;
}

/** Points every row at another network (the agency_id column), keeping the text of the rows otherwise. */
export function retargetRows(csv, networkId) {
  for (const row of csv.rows) {
    row.fields[0] = networkId;
    if (row.raw !== null) {
      const i = row.raw.indexOf(';');
      row.raw = i < 0 ? networkId : networkId + row.raw.slice(i);
    }
  }
}
