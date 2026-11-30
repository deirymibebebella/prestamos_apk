/**
 * MIS PRÉSTAMOS — Script de respaldo para Google Sheets
 *
 * INSTALACIÓN:
 *  1. Abra su hoja de Google Sheets (nueva o la que ya usa la app).
 *  2. Menú Extensiones → Apps Script. Borre todo y pegue este código. Guarde (💾).
 *  3. (Opcional) Escriba una clave en CLAVE más abajo; la misma clave se pone en la app.
 *  4. Implementar → Nueva implementación → ⚙ Tipo: Aplicación web
 *       - Ejecutar como: Yo
 *       - Quién tiene acceso: Cualquier persona
 *     Pulse Implementar, autorice los permisos y copie la "URL de la aplicación web".
 *  5. Pegue esa URL (termina en /exec) en la app al iniciarla por primera vez.
 *
 * Si modifica este código después, use Implementar → Gestionar implementaciones →
 * ✏️ Editar → Versión: Nueva versión, para que la misma URL use el código nuevo.
 */

var CLAVE = ''; // Opcional. Ej: 'MiClave2026'. Debe coincidir con la "Clave de seguridad" de la app.

var HOJAS = {
  Clientes:  ['id', 'nombre', 'cedula', 'telefono', 'direccion', 'notas', 'creado', 'actualizado'],
  Prestamos: ['id', 'cliente_id', 'monto', 'tasa', 'frecuencia', 'modalidad', 'cuotas', 'fecha_inicio', 'estado', 'notas', 'creado', 'actualizado'],
  Pagos:     ['id', 'prestamo_id', 'cliente_id', 'fecha', 'monto', 'interes', 'capital', 'mora', 'nota', 'anulado', 'creado', 'actualizado']
};
var NUMERICAS = { monto: 1, tasa: 1, cuotas: 1, interes: 1, capital: 1, mora: 1, anulado: 1 };

function responder(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function verificarClave(c) {
  if (CLAVE && String(c || '') !== CLAVE) throw new Error('Clave de seguridad incorrecta');
}

/** Obtiene (o crea) una pestaña con sus encabezados; columnas de texto en formato texto plano. */
function hoja(nombre) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(nombre);
  var cols = HOJAS[nombre];
  if (!sh) sh = ss.insertSheet(nombre);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold').setBackground('#E8F3EE');
    sh.setFrozenRows(1);
    for (var i = 0; i < cols.length; i++) {
      if (!NUMERICAS[cols[i]]) sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1).setNumberFormat('@');
    }
  }
  return sh;
}

function filaDe(cols, obj) {
  return cols.map(function (c) {
    var v = obj[c];
    if (v === null || v === undefined) return NUMERICAS[c] ? 0 : '';
    if (NUMERICAS[c]) { var n = Number(v); return isNaN(n) ? 0 : n; }
    return String(v);
  });
}

function leerHoja(nombre) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(nombre);
  if (!sh || sh.getLastRow() < 2) return [];
  var tz = ss.getSpreadsheetTimeZone();
  var vals = sh.getDataRange().getValues();
  var enc = vals[0].map(String);
  var out = [];
  for (var r = 1; r < vals.length; r++) {
    var o = {}, vacia = true;
    for (var c = 0; c < enc.length; c++) {
      var v = vals[r][c];
      if (v instanceof Date) {
        var col = enc[c];
        v = (col === 'fecha' || col === 'fecha_inicio') ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : Utilities.formatDate(v, tz, "yyyy-MM-dd'T'HH:mm:ss");
      }
      if (v !== '' && v !== null) vacia = false;
      o[enc[c]] = v;
    }
    if (!vacia && o.id) out.push(o);
  }
  return out;
}

/** Inserta o actualiza filas por "id". */
function upsert(nombre, filas) {
  if (!filas.length) return;
  var sh = hoja(nombre), cols = HOJAS[nombre];
  var last = sh.getLastRow();
  var ids = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
  var pos = {};
  ids.forEach(function (id, i) { pos[id] = i + 2; });
  var nuevas = [], nuevasIdx = {};
  filas.forEach(function (obj) {
    var id = String(obj.id || '');
    if (!id) return;
    var fila = filaDe(cols, obj);
    if (pos[id]) sh.getRange(pos[id], 1, 1, cols.length).setValues([fila]);
    else if (nuevasIdx[id] !== undefined) nuevas[nuevasIdx[id]] = fila;
    else { nuevasIdx[id] = nuevas.length; nuevas.push(fila); }
  });
  if (nuevas.length) sh.getRange(sh.getLastRow() + 1, 1, nuevas.length, cols.length).setValues(nuevas);
}

/** Pestaña "Resumen" legible para el dueño: se reescribe en cada respaldo. */
function escribirResumen(filas) {
  if (!filas) return;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Resumen') || ss.insertSheet('Resumen', 0);
  sh.clearContents();
  if (!filas.length) { sh.getRange(1, 1).setValue('Sin préstamos'); return; }
  var enc = Object.keys(filas[0]);
  var datos = [enc].concat(filas.map(function (f) { return enc.map(function (k) { return f[k] === null || f[k] === undefined ? '' : f[k]; }); }));
  sh.getRange(1, 1, datos.length, enc.length).setValues(datos);
  sh.getRange(1, 1, 1, enc.length).setFontWeight('bold').setBackground('#0F5132').setFontColor('#FFFFFF');
  sh.setFrozenRows(1);
}

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    verificarClave(p.token);
    if (p.action === 'export') {
      var data = {};
      Object.keys(HOJAS).forEach(function (n) { data[n] = leerHoja(n); });
      return responder({ ok: true, data: data });
    }
    return responder({ ok: true, hoja: SpreadsheetApp.getActiveSpreadsheet().getName() });
  } catch (err) {
    return responder({ ok: false, error: String(err.message || err) });
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
    var body = JSON.parse(e.postData.contents);
    verificarClave(body.token);

    if (body.action === 'sync') {
      var porHoja = {};
      (body.ops || []).forEach(function (op) {
        if (!HOJAS[op.sheet]) return;
        (porHoja[op.sheet] = porHoja[op.sheet] || []).push(op.row);
      });
      // Orden: clientes → préstamos → pagos
      ['Clientes', 'Prestamos', 'Pagos'].forEach(function (n) { if (porHoja[n]) upsert(n, porHoja[n]); });
      escribirResumen(body.resumen);
      return responder({ ok: true, recibidos: (body.ops || []).length });
    }

    if (body.action === 'replaceAll') {
      Object.keys(HOJAS).forEach(function (n) {
        var sh = hoja(n), cols = HOJAS[n];
        if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
        var filas = ((body.data || {})[n] || []).map(function (o) { return filaDe(cols, o); });
        if (filas.length) sh.getRange(2, 1, filas.length, cols.length).setValues(filas);
      });
      escribirResumen(body.resumen);
      return responder({ ok: true });
    }

    return responder({ ok: false, error: 'Acción desconocida' });
  } catch (err) {
    return responder({ ok: false, error: String(err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}
