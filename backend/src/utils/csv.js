// Small CSV writer used by the admin report exports.

// Spreadsheet apps run cells that start with these characters as formulas.
const FORMULA_START = /^[=+\-@\t\r]/;

export function escapeCsvValue(value) {
  if (value === null || value === undefined) {
    return "";
  }

  let text = String(value);

  // Neutralise text such as a user name of "=HYPERLINK(...)".
  if (typeof value === "string" && FORMULA_START.test(text)) {
    text = `'${text}`;
  }

  if (/[",\r\n]/.test(text)) {
    text = `"${text.replace(/"/g, '""')}"`;
  }

  return text;
}

// columns: [{ header: "Name", value: (row) => row.name }]
export function toCsv(columns, rows) {
  const lines = [columns.map((column) => escapeCsvValue(column.header)).join(",")];

  for (const row of rows) {
    lines.push(columns.map((column) => escapeCsvValue(column.value(row))).join(","));
  }

  return `${lines.join("\r\n")}\r\n`;
}
